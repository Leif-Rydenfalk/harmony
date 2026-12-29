import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DEFAULT_WASM_URL, readyBloodDsp, wrapBloodDsp } from '../web/js/blood-dsp.js';
import {
  computeChamberEchoTaps, solveRoomAcoustics, synthesizePbrImpulseResponse,
  createPbrIrCache, createPbrConvolverRig, underwaterCutoffHz,
} from '../web/js/pbr-acoustics.js';
import { AMBIENCE_RECIPES, createBufferMaker } from '../web/js/game-ambience.js';
import { OfflineAudioContext } from './offline-audio.mjs';

const dsp = await readyBloodDsp();
const chamber = { dims: [9, 4, 17], material: 'glazed_tile' };
const close = (x, y, tolerance = 1e-6) => assert.ok(Math.abs(x - y) < tolerance, `${x} vs ${y}`);

test('additive Blood exports preserve the 0.7 ABI and agree with analytical underwater and pressure curves', () => {
  assert.equal(dsp.abiVersion(), 0x00070000);
  assert.equal(typeof dsp.raw.hb_chamber_echo_gain, 'function');
  assert.equal(typeof dsp.raw.hb_underwater_cutoff_hz, 'function');
  for (const n of [1, 2, 3, 4]) {
    const pressure = (0.9 * 0.75 * 0.8 * 0.7) ** (n / 2);
    close(dsp.chamberEchoGain(8, 0.1, 0.25, 0.2, 0.3, n), pressure / (1 + 16 * n * 0.18));
  }
  for (const air of [4200, 11800, 13200]) {
    for (const depth of [0, 0.25, 0.5, 0.75, 1]) {
      close(underwaterCutoffHz(depth, air), air * (360 / air) ** depth, 0.01);
    }
    close(underwaterCutoffHz(true, air), 360, 0.01);
    close(underwaterCutoffHz(NaN, air), air, 0.01);
  }
});

test('a cached 0.7 export table retains the original API and runs the new kernels in JS', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(DEFAULT_WASM_URL), {});
  const legacyExports = { ...instance.exports };
  delete legacyExports.hb_chamber_echo_gain;
  delete legacyExports.hb_underwater_cutoff_hz;
  const cached = wrapBloodDsp({ exports: legacyExports });
  assert.equal(cached.abiVersion(), dsp.abiVersion());
  close(cached.minnaertFrequency(2.5, 6), dsp.minnaertFrequency(2.5, 6));
  for (const n of [1, 2, 3, 4]) {
    const args = [7.6, 0.17, 0.35, 0.02, 0.09, n];
    close(cached.chamberEchoGain(...args), dsp.chamberEchoGain(...args));
    close(cached.underwaterCutoffHz(n / 4, 11800), dsp.underwaterCutoffHz(n / 4, 11800), 0.01);
  }
});

test('each axis produces a slap at 2L/c, followed by a quieter and darker flutter return', () => {
  const ac = solveRoomAcoustics(chamber);
  const taps = computeChamberEchoTaps(chamber, ac);
  const js = computeChamberEchoTaps(chamber, ac, 6, true);
  assert.equal(taps.length, 6);
  for (const [i, t] of taps.entries()) {
    close(t.gain, js[i].gain);
    assert.ok(!i || t.delaySec >= taps[i - 1].delaySec);
  }
  for (const [i, axis] of ['width', 'height', 'depth'].entries()) {
    const [slap, flutter] = taps.filter(t => t.axis === axis);
    assert.equal(slap.kind, 'slapback');
    assert.equal(flutter.kind, 'flutter');
    close(slap.delaySec, 2 * chamber.dims[i] / ac.speedOfSound);
    close(flutter.delaySec, 2 * slap.delaySec);
    assert.ok(flutter.gain < slap.gain && flutter.reflHigh < slap.reflHigh);
    assert.equal(flutter.pan + slap.pan, 0);
  }
  assert.ok(computeChamberEchoTaps({ ...chamber, temperatureC: 40 })[0].delaySec < taps[0].delaySec);
  assert.deepEqual(computeChamberEchoTaps({ ...chamber, open: 1 }), []);
});

test('probe echoes use only measured opposing faces, projected distances and material loss on both faces', () => {
  const walls = [[4, 0.03, -1, 0, 0, 2], [6.25, 0.04, 0.8, 0.6, 0, 2], [3, 0.03, 0, 0, 1, 2]];
  const spec = { ...chamber, probe: { walls } };
  const hard = computeChamberEchoTaps(spec);
  assert.equal(hard.length, 4);
  assert.ok(hard.every(t => t.axis === 'width'));
  close(hard[0].distM, 18);
  walls[1][5] = 39; // absorptive foam only at the opposite end
  const soft = computeChamberEchoTaps(spec);
  assert.ok(soft[0].gain < hard[0].gain * 0.4);
  assert.ok(soft.length < hard.length);
  assert.deepEqual(computeChamberEchoTaps({ walls: [walls[0]] }), []);
});

for (const forceJs of [true, false]) {
  test(`stereo IR contains audible round trips at the predicted sample offsets, forceJs=${forceJs}`, () => {
    const walls = [[2, 0.025, -1, 0, 0, 2], [3, 0.025, 1, 0, 0, 2]];
    const opts = { sampleRate: 48000, seed: 53, maxDurationSec: 0.35, forceJs };
    const ir = synthesizePbrImpulseResponse({ ...chamber, walls }, opts);
    assert.equal(Boolean(ir.bloodWasm), !forceJs);
    const echoes = ir.taps.filter(t => t.kind);
    assert.equal(echoes.length, 4);
    // Keep material, path lengths and diffuse seed identical but remove opposition.
    const control = synthesizePbrImpulseResponse({ ...chamber, walls: [walls[0], [3, 0.025, 0, 0, 1, 2]] }, opts);
    assert.ok(control.taps.every(t => !t.kind));
    for (const tap of echoes.slice(0, 2)) {
      const ch = tap.pan > 0 ? 1 : 0;
      const at = Math.floor((tap.delaySec + (ch ? 1 : -1) * tap.itdSec / 2) * ir.sampleRate);
      let energy = 0;
      for (let i = at - 12; i <= at + 12; i++) energy += (ir.channels[ch][i] - control.channels[ch][i]) ** 2;
      assert.ok(energy > 0.0001, `missing ${tap.kind} at sample ${at}`);
    }
  });
}

test('moving an absorber changes the IR even with identical mean absorption, while repeated rooms hit the LRU', () => {
  const cache = createPbrIrCache(null, { compact: true, maxEntries: 1 });
  const a = { dims: [10, 4, 10], material: 'tile', materials: { left: 'foam' } };
  const b = { ...a, materials: { front: 'foam' } };
  const first = cache.get(a);
  assert.equal(cache.get(a), first);
  const second = cache.get(b);
  assert.equal(first.acoustics.alphaMid, second.acoustics.alphaMid);
  assert.notEqual(first.key, second.key);
  assert.notDeepEqual(first.channels[0], second.channels[0]);
  assert.deepEqual(cache.stats(), { size: 1, maxEntries: 1, hits: 1, misses: 2 });
});

for (const sampleRate of [44100, 48000]) {
  for (const compact of [false, true]) {
    test(`strict convolver at ${sampleRate} Hz, compact=${compact} retains native rate through swaps, hits and overrides`, async () => {
      const ctx = new OfflineAudioContext({ sampleRate });
      const assigned = [];
      ctx.createConvolver = () => ({
        inputs: [],
        outputs: [],
        connect() {}, disconnect() {},
        set buffer(b) {
          assert.equal(b.sampleRate, ctx.sampleRate, 'ConvolverNode refuses mismatched sample rates');
          assert.equal(b.numberOfChannels, 2);
          if (compact) assert.ok(b.duration <= 2.4);
          assigned.push(b);
        },
      });
      const rig = createPbrConvolverRig(ctx, ctx.destination, { compact });
      const opts = { sampleRate: 24000, compact: false, maxDurationSec: 5 };
      rig.update(chamber, opts);
      rig.update({ ...chamber, dims: [18, 8, 21] }, opts);
      rig.update(chamber, opts);
      assert.equal(assigned.length, 3);
      assert.equal(assigned[0], assigned[2]);
      assert.equal(rig.cacheStats().hits, 1);
      const entry = createPbrIrCache(ctx, { compact, sampleRate: 22050 }).get(chamber, opts);
      assert.ok(entry.taps.length <= (compact ? 10 : 16));
      assert.ok(entry.taps.some(t => t.kind === 'flutter'));
      assert.equal(entry.sampleRate, sampleRate);
      assert.equal(entry.channels[0].length, entry.buffer.length);
      const make = createBufferMaker(ctx, { worker: false });
      for (const ir of [await make('pbr_ir', chamber, { compact, sampleRate: 24000 }), await make('ir', 0.5, 24000)]) {
        assert.equal(ir.sampleRate, sampleRate);
      }
      rig.dispose();
      assert.equal(rig.cacheStats().size, 0);
    });
  }
}

test('one ambience worker keeps concurrent 44.1/48 kHz IR requests separate, including stale replies and failure', async t => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'Worker', saved);
    else delete globalThis.Worker;
  });
  const jobs = [];
  let worker;
  globalThis.Worker = class {
    constructor() { worker = this; }
    postMessage(data) { jobs.push(data); }
    terminate() { this.stopped = true; }
  };
  const [a, b] = [44100, 48000].map(sampleRate => {
    const ctx = new OfflineAudioContext({ sampleRate });
    return createBufferMaker({ sampleRate, createBuffer: ctx.createBuffer.bind(ctx) });
  });
  const opts = { compact: true, sampleRate: 24000 };
  const first = a('pbr_ir', chamber, opts);
  const second = b('ir', 0.4, 24000);
  assert.equal(jobs[0][3].sampleRate, 44100);
  assert.equal(jobs[1][3], 48000);
  assert.equal(opts.sampleRate, 24000);
  worker.onmessage({ data: [jobs[1][0], ...AMBIENCE_RECIPES.ir(0.4, 48000)] });
  worker.onmessage({ data: [jobs[0][0], [new Float32Array(2)], 24000] });
  const ir = await first;
  assert.equal(ir.sampleRate, 44100);
  assert.equal(ir.numberOfChannels, 2);
  assert.ok(ir.length > 44100);
  assert.equal((await second).sampleRate, 48000);
  const interrupted = [a('ir', 0.4), b('pbr_ir', chamber, opts)];
  const firstWorker = worker;
  worker.onerror();
  assert.ok(worker.stopped);
  assert.deepEqual((await Promise.all(interrupted)).map(buffer => buffer.sampleRate), [44100, 48000]);
  const unreadable = b('ir', 0.4);
  assert.notEqual(worker, firstWorker);
  firstWorker.onerror();
  assert.ok(!worker.stopped);
  worker.onmessageerror();
  assert.equal((await unreadable).sampleRate, 48000);
});

test('legacy gallery ambience contains airflow without an oscillator chord', t => {
  // With the turbulence excitation nulled there must be no independent tone bed.
  t.mock.method(Math, 'random', () => 0.5);
  const [channels] = AMBIENCE_RECIPES.dream();
  assert.ok(channels.every(ch => ch.every(v => v === 0)));
});

test('rotating or stepping inside the same chamber hits the IR LRU cache while direct synthesis preserves near-ear wavefronts', () => {
  const walls = [[3, 0.04, 0, 0, 1, 2], [5, 0.04, 0, 0, -1, 2]];
  // Direct IR synthesis still honours listener orientation and per-ray wavefront offsets
  const firstDirect = synthesizePbrImpulseResponse({ walls, right: [0, 1] }, { compact: true });
  const turnedDirect = synthesizePbrImpulseResponse({ walls, right: new Float32Array([0, 0, -1]) }, { compact: true });
  assert.ok(firstDirect.taps[0].pan > 0.9);
  for (const [i, t] of firstDirect.taps.entries()) {
    close(t.pan, -turnedDirect.taps[i].pan);
    assert.ok(t.pan * t.itdSec < 0);
  }

  // LRU cache keys macroscopic room acoustics only: rotating head or stepping inside the
  // same chamber must HIT the cache (zero synchronous IR re-synthesis hitches).
  const cache = createPbrIrCache(null, { compact: true });
  const first = cache.get({ walls, right: [0, 1] });
  const turned = cache.get({ walls, right: new Float32Array([0, 0, -1]) });
  assert.equal(first.key, turned.key);
  assert.equal(first, turned);

  walls[0][0]++;
  walls[1][0]--;
  const movedDirect = synthesizePbrImpulseResponse({ walls, right: [0, -1] }, { compact: true });
  assert.notEqual(movedDirect.taps[0].delaySec, turnedDirect.taps[0].delaySec);

  const moved = cache.get({ walls, right: [0, -1] });
  assert.equal(moved.key, turned.key);
  assert.equal(moved, first);
  assert.equal(cache.stats().hits, 2);
  assert.equal(cache.stats().misses, 1);
});

test('one absorptive side leaves the orthogonal surfaces unchanged', () => {
  const hard = computeChamberEchoTaps({ dims: [8, 4, 8], materials: {} });
  const mixed = computeChamberEchoTaps({ dims: [8, 4, 8], materials: { left: 'foam' } });
  const first = (taps, axis) => taps.find(t => t.axis === axis).gain;
  assert.ok(first(mixed, 'width') < first(hard, 'width'));
  close(first(mixed, 'height'), first(hard, 'height'));
  close(first(mixed, 'depth'), first(hard, 'depth'));
});
