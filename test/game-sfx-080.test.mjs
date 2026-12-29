import test from 'node:test';
import assert from 'node:assert/strict';
import { OfflineAudioContext, analyzePcm } from './offline-audio.mjs';
import { createGameSfx, SFX_CATALOG } from '../web/js/game-sfx.js';
import { resolvePbrMaterial } from '../web/js/pbr-acoustics.js';

// Inspect the actual upstream graph of each destination, independently of routing counters.
function graph(root, seen = new Set()) {
  if (!seen.has(root)) {
    seen.add(root);
    for (const input of root.inputs) graph(input, seen);
  }
  return seen;
}

function rig(options = {}, sampleRate = 48000) {
  const ctx = new OfflineAudioContext({ sampleRate });
  const room = ctx.createGain();
  const direct = ctx.createGain();
  room.connect(ctx.destination);
  const sfx = createGameSfx(ctx, room, direct, { seed: 382, ...options });
  const tones = () => [...graph(room)].filter(n => n.t1 != null && n.frequency);
  return { ctx, sfx, room, direct, tones };
}

function energy(channel, start = 0) {
  let sum = 0;
  for (let i = start; i < channel.length; i++) sum += channel[i] ** 2;
  return sum;
}

const firstHz = osc => osc.frequency.ev[0].v;

test('new Foley routes every source to the room without a dry bypass, including on compact devices', () => {
  const cues = [
    'metal_gate', 'ladder_climb', 'shell_casing', 'crate_shatter', 'target_shatter', 'secret_cache',
    'waypoint_ping', 'ping_look', 'ping_loot', 'ping_danger', 'ping_rally', 'underwater_bubbles', 'breath_gasp',
  ];
  for (const compact of [false, true]) {
    const { ctx, sfx, room, direct } = rig({ compact }, compact ? 44100 : 48000);
    for (const cue of cues) {
      assert.ok(SFX_CATALOG.includes(cue), cue);
      assert.ok(sfx.play(cue, 1), cue);
      assert.ok([...graph(room)].some(n => n.t1 != null), cue);
      assert.ok(![...graph(direct)].some(n => n.t1 != null), cue);
      assert.equal(sfx.getRoutingStats().lastRoomSend, 1, cue);
      ctx.currentTime += 3;
      assert.equal(sfx.getActiveVoices(), 0, cue);
    }
    assert.equal(sfx.getRoutingStats().reverbRoutedCount, cues.length);
    sfx.dispose();
  }
});

test('hydraulics precede the gate slam and the room RT60 scales both sub-thud and plate decay', () => {
  function gate(material) {
    const { ctx, sfx, tones } = rig();
    sfx.setAcousticProfile({ dims: [20, 7, 28], material });
    assert.ok(sfx.play('metal_gate'));
    const thud = tones().find(o => firstHz(o) < 100);
    const clang = tones().find(o => firstHz(o) > 500);
    assert.ok(thud.t1 > 0.4 && thud.frequency.ev[1].v < 50);
    const thudDur = thud.t2 - thud.t1;
    const clangDur = clang.t2 - clang.t1;
    const [l, r] = ctx.render(1.7);
    const hiss = analyzePcm(l.subarray(0, 10000), r.subarray(0, 10000));
    assert.ok(hiss.peak > 0.02 && hiss.bands.presence > 0.001);
    const metrics = analyzePcm(l, r);
    assert.equal(metrics.nonFinite, 0);
    assert.ok(metrics.peak > 0.5 && metrics.peak < 1);
    const rt60 = sfx.getAcousticProfile().solved.rt60Mid;
    sfx.dispose();
    return { rt60, thud: thudDur, clang: clangDur, tail: energy(l, 48000) };
  }
  const hard = gate('tile');
  const soft = gate('foam');
  assert.ok(hard.rt60 > soft.rt60);
  assert.ok(hard.thud > soft.thud && hard.clang > soft.clang);
  assert.ok(hard.tail > 2 * soft.tail);
});

test('compact gate reflections follow opposing-wall time of flight with at most two taps', () => {
  const { sfx, room, tones } = rig({ compact: true });
  sfx.setAcousticProfile({ dims: [9, 4, 12], material: 'tile' });
  const { taps, solved } = sfx.getAcousticProfile();
  assert.equal(taps.length, 2);
  assert.ok(Math.abs(taps[0].dt - 8 / solved.speedOfSound) < 1e-6);
  assert.ok(sfx.play('metal_gate'));
  const strike = tones().find(o => firstHz(o) < 100).t1;
  const echoes = [...graph(room)].filter(n => n.buffer && n.t1 > strike);
  assert.equal(echoes.length, taps.length);
  for (const tap of taps) assert.ok(echoes.some(n => Math.abs(n.t1 - strike - tap.dt) < 1e-6));
  sfx.setAcousticProfile({ open: 1 });
  assert.equal(sfx.getAcousticProfile().taps.length, 0);
  sfx.dispose();
});

test('ladder strikes alternate hands with small, non-identical pitch offsets', () => {
  const { ctx, sfx, tones } = rig();
  const pitches = new Set();
  for (let i = 0; i < 6; i++) {
    assert.ok(sfx.play(i % 2 ? 'climb' : 'ladder_climb'));
    const pitch = tones().map(firstHz).find(hz => Math.abs(hz - 440) < 10);
    pitches.add(pitch);
    const [l, r] = ctx.render(0.4);
    assert.equal(pitch > 440, Boolean(i % 2));
    assert.equal(energy(r) > energy(l), Boolean(i % 2));
  }
  assert.equal(pitches.size, 6);
  sfx.dispose();
});

test('brass excites a material-specific floor mode and makes progressively shorter, quieter bounces', () => {
  const { ctx, sfx, tones } = rig();
  const rings = {};
  for (const floorMaterial of ['concrete', 'metal', 'tile', 'wood']) {
    assert.ok(sfx.play('shell_casing', 1, { floorMaterial }));
    const hit = resolvePbrMaterial(floorMaterial).impactTimbre;
    const mode = tones().find(o => firstHz(o) === hit.resonantHz);
    rings[floorMaterial] = mode.t2 - mode.t1;
    const bounce = tones().find(o => o.outputs[0].gain.ev.length >= 10);
    const peaks = bounce.outputs[0].gain.ev.filter((e, i) => i % 3 === 1 && e.v > 0);
    assert.ok(peaks.length >= 3 && peaks[0].v > peaks[1].v && peaks[1].v > peaks[2].v);
    assert.ok(peaks[1].t - peaks[0].t > peaks[2].t - peaks[1].t);
    const [l, r] = ctx.render(0.38);
    assert.ok(analyzePcm(l, r).peak > 0.06);
  }
  assert.ok(rings.metal > 2 * rings.concrete);
  sfx.dispose();
});

test('the water voxel arrests shells with a splash, including automatic ejection on firing', () => {
  const { ctx, sfx, tones } = rig();
  sfx.setAcousticProfile({ materials: { floor: 7 } });
  assert.ok(sfx.play('shell_casing'));
  const water = resolvePbrMaterial('water').impactTimbre.resonantHz;
  assert.ok(tones().some(o => firstHz(o) === water && o.frequency.ev[1].v < water));
  assert.equal(tones().filter(o => o.frequency.ev[1].v > firstHz(o)).length, 3);
  const [l, r] = ctx.render(0.45);
  assert.ok(analyzePcm(l, r).peak > 0.05);
  assert.ok(sfx.play('gun0'));
  assert.ok(tones().some(o => firstHz(o) === water && o.t1 - ctx.currentTime > 0.25));
  assert.equal(sfx.getRoutingStats().totalPlayed, 2, 'the ejected casing shares the shot voice');
  sfx.dispose();
});

test('glass breaks brighter than wood and a cache rings as a single beating crystal strike', () => {
  const { ctx, sfx, tones } = rig();
  function impact(name) {
    assert.ok(sfx.play(name));
    const [l, r] = ctx.render(0.62);
    const metrics = analyzePcm(l, r);
    assert.equal(metrics.nonFinite, 0);
    assert.ok(metrics.peak > 0.28);
    return metrics;
  }
  const wood = impact('crate_shatter');
  const glass = impact('target_shatter');
  assert.ok(glass.centroidHz > 1.5 * wood.centroidHz);
  assert.ok(sfx.play('secret_cache'));
  const pair = tones().filter(o => o.t2 - o.t1 > 1);
  assert.equal(pair.length, 2);
  assert.equal(pair[0].t1, pair[1].t1);
  const beat = Math.abs(firstHz(pair[0]) - firstHz(pair[1]));
  assert.ok(beat > 2 && beat < 6);
  const [l] = ctx.render(1.5);
  assert.ok(energy(l, 18000) > 0.001);
  sfx.dispose();
});

test('four sonar signatures use listener-relative 3D distance, time of flight and room-side panning', () => {
  const { ctx, sfx, tones } = rig();
  sfx.setListener([0, 2, 0], [1, 0]);
  const pitches = new Set();
  for (const [kind, pulses, x] of [['look', 1, 8], ['loot', 2, -8], ['danger', 3, 8], ['rally', 2, -8]]) {
    assert.ok(sfx.play('waypoint_ping', 1, { kind, pos: [x, 8, 0] }));
    assert.equal(sfx.play('ping_' + kind, 1, [x, 8, 0]), false, 'deduplicate alias in the same frame');
    const chirps = tones().filter(o => o.frequency.ev.length > 1);
    assert.equal(chirps.length, pulses);
    assert.ok(Math.abs(chirps[0].t1 - ctx.currentTime - 10 / 343.42) < 0.0001);
    pitches.add(firstHz(chirps[0]));
    const [l, r] = ctx.render(0.6);
    assert.ok(x > 0 ? energy(r) > 2 * energy(l) : energy(l) > 2 * energy(r));
  }
  assert.equal(pitches.size, 4);
  assert.equal(sfx.play('ping_danger', 1, [0, 60, 0]), false);
  assert.equal(sfx.play('waypoint_ping', 1, { kind: 'unknown' }), false);
  sfx.dispose();
});

test('wall occlusion and full immersion each attenuate the rendered high-frequency ping', () => {
  const { ctx, sfx } = rig({ waterCues: false });
  sfx.setListener([0, 0, 0], [1, 0]);
  function ping(occlusion) {
    assert.ok(sfx.play('ping_loot', 1, { pos: [0, 0, 5], occlusion }));
    return energy(ctx.render(0.55)[0]);
  }
  const air = ping();
  assert.ok(ping({ material: 'concrete', thicknessM: 0.35 }) < air / 4);
  sfx.setUnderwater(true);
  ctx.render(0.75);
  assert.ok(ping() < air / 4);
  sfx.setUnderwater(false);
  ctx.render(0.75);
  assert.ok(ping() > 0.9 * air);
  sfx.dispose();
});

test('immersion smooths both bus filters and triggers one entry and one recovery despite surface jitter', () => {
  const { ctx, room, direct, sfx, tones } = rig({}, 44100);
  const filters = [...graph(room), ...graph(direct)].filter(n => n.type === 'lowpass');
  const air = filters.map(n => n.frequency.value);
  assert.equal(filters.length, 2);
  sfx.setUnderwater(0.649);
  assert.equal(sfx.getActiveVoices(), 0);
  for (const d of [0.65, 1, 1, 0.6, 0.66, 1]) sfx.setUnderwater(d, 3);
  assert.equal(sfx.getRoutingStats().totalPlayed, 1);
  assert.equal(tones().length, 7);
  for (const f of filters) {
    const target = f.frequency.ev.at(-1);
    assert.ok(target.c > 0 && Math.abs(target.v - 360) < 0.01);
  }
  ctx.render(1);
  for (const d of [0.16, 0.15, 0.17, 0.12, 0.005, 0]) sfx.setUnderwater(d);
  assert.equal(sfx.getRoutingStats().totalPlayed, 2);
  assert.equal(sfx.play('swim_breath'), false, 'manual and automatic gasps must not stack');
  assert.deepEqual(filters.map(n => n.frequency.ev.at(-1).v), air);
  const [l, r] = ctx.render(1.2);
  const gasp = analyzePcm(l, r, 44100);
  assert.ok(gasp.peak > 0.01 && gasp.bands.harsh < 0.03);
  assert.equal(sfx.getActiveVoices(), 0);
  sfx.dispose();
});

test('Minnaert pressure scaling applies to bubble voices independently of the immersion mix', () => {
  function bubbles(depth) {
    const { sfx, tones } = rig({ waterCues: false, compact: true });
    sfx.setUnderwater(1, depth);
    assert.equal(sfx.getActiveVoices(), 0);
    assert.ok(sfx.play('underwater_bubbles'));
    const hz = tones().map(firstHz);
    sfx.dispose();
    return hz;
  }
  const surface = bubbles(0), deep = bubbles(10);
  assert.equal(deep.length, 4);
  for (let i = 0; i < deep.length; i++) {
    assert.ok(Math.abs(deep[i] / surface[i] - Math.sqrt(1.98)) < 0.001);
  }
});

test('compact mode enforces a 14-voice ceiling through reconfiguration and priority stealing', () => {
  const { sfx } = rig({ compact: true, maxVoices: 64 }, 44100);
  sfx.setMaxVoices(64);
  for (let i = 0; i < 20; i++) assert.ok(sfx.play('far1'));
  assert.equal(sfx.getActiveVoices(), 14);
  assert.ok(sfx.play('metal_gate'));
  sfx.setMaxVoices(6);
  assert.equal(sfx.getActiveVoices(), 6);
  sfx.dispose();
  assert.equal(sfx.getActiveVoices(), 0);
});

test('standalone SFX with typed coordinates render a room tail after a short ping ends', () => {
  const ctx = new OfflineAudioContext({ sampleRate: 44100 });
  const sfx = createGameSfx(ctx, null, null, { compact: true, seed: 82 });
  sfx.setListener(new Float32Array([0, 1, 0]), new Float32Array([0, 1]));
  sfx.setAcousticProfile({ dims: [10, 6, 24], material: 'tile' });
  assert.ok(sfx.computeSpatial(new Float32Array([0, 1, 6])).pan > 0.8);
  assert.equal(sfx.play('ping_look', 1, new Float32Array([0, 1, 6])), true);
  ctx.render(0.55);
  assert.equal(sfx.getActiveVoices(), 0);
  const [l, r] = ctx.render(0.2);
  assert.ok(analyzePcm(l, r, ctx.sampleRate).fullRms > 0.00001);
  sfx.dispose();
  assert.equal(ctx.destination.inputs.length, 0);
});
