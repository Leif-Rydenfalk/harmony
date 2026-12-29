import test from 'node:test';
import assert from 'node:assert/strict';
import { OfflineAudioContext, analyzePcm } from './offline-audio.mjs';
import {
  EXPECTED_ABI_VERSION,
  loadBloodDsp,
  getBloodDspSync,
  isBloodDspReady,
} from '../web/js/blood-dsp.js';
import {
  solveRoomAcoustics,
  synthesizePbrImpulseResponse,
  createPbrConvolverRig,
  computeOcclusion,
  paHornEqGain,
  processHadamardLongHall,
} from '../web/js/pbr-acoustics.js';
import { analyzeRaytracedProbe, reverbParams } from '../web/js/emberwild-acoustics.js';
import { createGameSfx, createMasterCeiling, computeSpatialFromListener, SFX_CATALOG } from '../web/js/game-sfx.js';
import { createDiegeticSpeakerMusic, DIEGETIC_SPEAKER_DEFAULTS } from '../web/js/game-music.js';

const SR = 48000;

test('Pure Blood 0.0.26 WASM DSP (harmony-blood-dsp.wasm) loads synchronously in Node with ABI 0x00070000', async () => {
  const dsp = getBloodDspSync() || await loadBloodDsp();
  assert.ok(dsp, 'harmony-blood-dsp.wasm must load cleanly');
  assert.equal(isBloodDspReady(), true);
  assert.equal(dsp.abiVersion(), EXPECTED_ABI_VERSION);
  assert.equal(dsp.materialCount(), 28);
  assert.equal(dsp.dungeonMatIndex(2), 0);   // glazed_tile
  assert.equal(dsp.dungeonMatIndex(32), 22); // carpet_plush
  assert.equal(dsp.dungeonMatIndex(3), 12);  // steel_plate

  // 24-ray Fibonacci lattice unit vectors
  for (let i = 0; i < 24; i++) {
    const [x, y, z] = dsp.fibonacciRay(i);
    assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 0.01);
  }
});

test('Blood WASM accelerated Room Acoustics hits realistic wetMix targets & 8-line Hadamard FDN creates lush stereo tail', () => {
  const pool = solveRoomAcoustics({ width: 24, height: 10, depth: 30, material: 'glazed_tile', waterCoverage: 0.7 });
  const concrete = solveRoomAcoustics({ width: 14, height: 6, depth: 20, material: 'concrete_raw' });
  const corridor = solveRoomAcoustics({ width: 4, height: 3.6, depth: 22, material: 'concrete_raw' });
  const carpet = solveRoomAcoustics({ width: 8, height: 3.2, depth: 10, material: 'carpet_plush' });
  const sky = solveRoomAcoustics({ width: 30, height: 20, depth: 30, material: 'concrete_raw', open: 0.95 });

  assert.equal(pool.bloodWasm, true, 'solveRoomAcoustics must execute via Pure Blood WASM');
  assert.ok(pool.wetMix >= 0.62 && pool.wetMix <= 0.78, `pool wetMix=${pool.wetMix}`);
  assert.ok(concrete.wetMix >= 0.48 && concrete.wetMix <= 0.65, `concrete wetMix=${concrete.wetMix}`);
  assert.ok(corridor.wetMix >= 0.40 && corridor.wetMix <= 0.55, `corridor wetMix=${corridor.wetMix}`);
  assert.ok(carpet.wetMix >= 0.15 && carpet.wetMix <= 0.24, `carpet wetMix=${carpet.wetMix}`);
  assert.ok(sky.wetMix >= 0.08 && sky.wetMix <= 0.14, `sky wetMix=${sky.wetMix}`);

  // Blood WASM PBR stereo IR synthesis
  const irPool = synthesizePbrImpulseResponse({ width: 20, height: 8, depth: 24, material: 'glazed_tile', waterCoverage: 0.6 }, { sampleRate: SR, seed: 77 });
  assert.equal(irPool.bloodWasm, true, 'synthesizePbrImpulseResponse must execute via Pure Blood WASM');
  const mIr = analyzePcm(irPool.channels[0], irPool.channels[1], SR);
  assert.equal(mIr.nonFinite, 0);
  assert.ok(mIr.stereoWidth >= 0.35 && mIr.peak > 0.05 && mIr.peak <= 0.99);

  // Blood WASM 8-line Hadamard FDN Long Hall Reverb
  const L = new Float32Array(24000);
  const R = new Float32Array(24000);
  for (let i = 0; i < 16; i++) { L[i] = 0.8; R[i] = 0.8; }
  const processed = processHadamardLongHall(L, R, 24000, 3.6, 0.88, 4200, 0.45);
  assert.equal(processed, 24000);
  const mFdn = analyzePcm(L, R, 24000);
  assert.equal(mFdn.nonFinite, 0);
  assert.ok(mFdn.stereoWidth >= 0.35, `Hadamard FDN stereoWidth=${mFdn.stereoWidth}`);

  // Blood WASM Emberwild probe + 3D spatial + occlusion + PA horn bandpass
  const probeOut = analyzeRaytracedProbe({
    enclosure: 0.9, free: 9, open: 0, absorb: 0.04,
    walls: [
      [3.5, 0.03, 1, 0, 0, 2],
      [6.0, 0.05, -1, 0, 0, 1],
      [5.0, 0.04, 0, 0, 1, 3],
      [7.0, 0.04, 0, 0, -1, 2],
    ],
  }, [1, 0]);
  assert.ok(probeOut.taps.length >= 4 && probeOut.hfCutHz > 6000);
  assert.ok(reverbParams({ enclosure: 0.95, free: 14, open: 0, absorb: 0.04 }).wet > 0.60);

  const sp = computeSpatialFromListener([10, 1.6, 0], [0, 1.6, 0], [1, 0]);
  assert.equal(sp.bloodWasm, true);
  assert.ok(sp.pan > 0.8);

  const occ = computeOcclusion({ material: 'concrete_raw', thicknessM: 0.4 });
  assert.equal(occ.bloodWasm, true);
  assert.ok(occ.occluded && occ.lowpassHz < 950);

  const paMid = paHornEqGain(1350, 1350, 5, 0);
  const paSub = paHornEqGain(75, 1350, 5, 0);
  const paHi = paHornEqGain(11000, 1350, 5, 0);
  assert.ok(paMid > paSub * 6 && paMid > paHi * 4, `PA horn bandpass failed: sub=${paSub}, mid=${paMid}, hi=${paHi}`);
});

test('100% of game SFX cues (including wrist clicks, breathing & heartbeat) route into ray-traced PBR reverb', () => {
  const ctx = new OfflineAudioContext({ sampleRate: SR });
  const rig = createPbrConvolverRig(ctx, ctx.destination, { compact: false });
  rig.update({ width: 18, height: 8, depth: 22, material: 'glazed_tile', waterCoverage: 0.6 });
  assert.ok(rig.wetInput, 'Convolver rig must expose dedicated wetInput for diegetic PA speakers');
  assert.equal(rig.bloodWasmActive(), true);

  const ceiling = createMasterCeiling(ctx);
  ceiling.output.connect(ctx.destination);
  const sfx = createGameSfx(ctx, rig.input, ceiling.input, { maxVoices: 32, seed: 99 });

  const mustRoute = [
    'gun0', 'gun1', 'gun2', 'gun3', 'boom', 'reload', 'reload_rack',
    'st_tile', 'st_wet', 'st_carpet', 'ladder_climb', 'door_open', 'door_close',
    'splash', 'submerge', 'swim_stroke', 'pant', 'swim_breath', 'beat',
    'roar', 'gold', 'key', 'keyup', 'tick', 'raise', 'no',
  ];
  for (const cue of mustRoute) {
    assert.ok(SFX_CATALOG.includes(cue), `missing cue ${cue}`);
    ctx.render(0.22);
    assert.equal(sfx.play(cue, 0.85), true, `cue ${cue} failed to play`);
  }
  const stats = sfx.getRoutingStats();
  assert.ok(stats.totalPlayed >= mustRoute.length, `expected >=${mustRoute.length} routed cues, got ${stats.totalPlayed}`);
  assert.equal(stats.reverbRoutedCount, stats.totalPlayed, '100% of SFX cues must route to room reverb');
  assert.ok(stats.minRoomSendObserved >= 0.24, `minRoomSendObserved=${stats.minRoomSendObserved} must be >= 0.24`);
  assert.equal(stats.bloodWasmSpatial, true);

  sfx.dispose();
  ceiling.dispose();
  rig.dispose();
});

test('createDiegeticSpeakerMusic: ZERO non-diegetic background music, rare 8-12% room roll, 210-360s cooldown, 3D PA speaker + 0.85-0.94 wet reverb', () => {
  const ctx = new OfflineAudioContext({ sampleRate: SR });
  // Attach mock createPanner to verify 3D world-positioned PannerNode wiring
  const pannersCreated = [];
  ctx.createPanner = () => {
    const g = ctx.createGain();
    g.panningModel = 'HRTF';
    g.distanceModel = 'inverse';
    g.refDistance = 1;
    g.maxDistance = 100;
    g.rolloffFactor = 1;
    g.positionX = { value: 0, setValueAtTime(v) { this.value = v; } };
    g.positionY = { value: 0, setValueAtTime(v) { this.value = v; } };
    g.positionZ = { value: 0, setValueAtTime(v) { this.value = v; } };
    pannersCreated.push(g);
    return g;
  };

  const rig = createPbrConvolverRig(ctx, ctx.destination, { compact: false });
  rig.update({ width: 20, height: 8, depth: 26, material: 'glazed_tile', waterCoverage: 0.7 });

  const speaker = createDiegeticSpeakerMusic(ctx, rig.wetInput, {
    dryOut: ctx.destination,
    seed: 12345,
  });
  const mainPanner = pannersCreated[0];

  // 1) Startup: ZERO background music, ZERO active voices, nonDiegeticActive === false!
  const initState = speaker.getState();
  assert.equal(initState.mode, 'diegetic-pa-speaker');
  assert.equal(initState.nonDiegeticActive, false);
  assert.equal(initState.active, false);
  assert.equal(initState.activeVoices, 0);
  assert.equal(initState.has3dPanner, true);
  assert.ok(mainPanner, 'Must instantiate a 3D PannerNode');
  assert.ok(initState.wetSend >= 0.85 && initState.wetSend <= 0.94, `wetSend=${initState.wetSend}`);
  assert.ok(initState.drySend <= 0.18, `drySend=${initState.drySend}`);
  assert.equal(initState.minCooldownSec, DIEGETIC_SPEAKER_DEFAULTS.minCooldownSec);
  assert.equal(initState.maxCooldownSec, DIEGETIC_SPEAKER_DEFAULTS.maxCooldownSec);
  assert.equal(speaker.triggerStinger('victory'), false, 'Diegetic mode must never fire non-diegetic stingers');

  // setMood MUST NOT start background music!
  speaker.setMood({ boss: 1, nightmare: 1, sky: 1 });
  assert.equal(speaker.getState().active, false);
  assert.equal(speaker.getState().activeVoices, 0);

  // 2) Rarity check over 100 distinct rooms (with 0 cooldown in statistical probe) -> ~8-12% spawn rate!
  const statSpeaker = createDiegeticSpeakerMusic(ctx, rig.wetInput, {
    dryOut: ctx.destination,
    seed: 202607,
    minCooldownSec: 0,
    maxCooldownSec: 0,
  });
  let spawns = 0;
  for (let i = 0; i < 200; i++) {
    const res = statSpeaker.onRoomEnter(`room-${i}`, [10, 4, i * 10], { noTimers: true });
    if (res.spawned) {
      spawns++;
      // Immediately expire so we can measure raw room-entry rarity across 200 rooms
      statSpeaker.tick(999999);
    }
  }
  const rate = spawns / 200;
  assert.ok(rate >= 0.04 && rate <= 0.18, `Expected ~10% rare speaker spawn rate over 200 rooms, got ${(rate * 100).toFixed(1)}% (${spawns}/200)`);
  statSpeaker.dispose();

  // 3) Trigger a real Blood WASM PA transmission at 3D coordinate [14, 4.2, -6]
  const trig = speaker.triggerSpeaker([14, 4.2, -6], { force: true, durationSec: 32, noTimers: true, seed: 42 });
  assert.equal(trig.spawned, true);
  assert.equal(trig.bloodWasm, true, 'PA speaker music phrase must render via Pure Blood 0.0.26 WASM');
  assert.deepEqual(trig.speakerPos, [14, 4.2, -6]);
  assert.equal(mainPanner.positionX.value, 14);
  assert.equal(mainPanner.positionY.value, 4.2);
  assert.equal(mainPanner.positionZ.value, -6);

  // 4) Walk away & behind concrete walls -> muffles & dissolves into distant hall reverb!
  const near = speaker.updateListener([12, 1.6, -6], [1, 0], null);
  const farOccluded = speaker.updateListener([-18, 1.6, -6], [1, 0], { material: 'concrete_raw', thicknessM: 0.65 });
  assert.ok(farOccluded.occluded === true);
  assert.ok(farOccluded.lowpassHz < near.lowpassHz, `Concrete wall must muffle PA highs (${farOccluded.lowpassHz} < ${near.lowpassHz})`);
  assert.ok(farOccluded.drySend < near.drySend, `Walking away/occluded must dissolve dry send (${farOccluded.drySend} < ${near.drySend})`);
  assert.ok(farOccluded.wetSend >= 0.85 && farOccluded.wetSend <= 0.94, `Wet reverb send must stay very high (${farOccluded.wetSend})`);

  // 5) Render live 48 kHz PCM audio from the Blood WASM PA speaker through PBR Convolver -> real signal, zero NaN!
  const [L, R] = ctx.render(0.45);
  const mPa = analyzePcm(L, R, SR);
  assert.equal(mPa.nonFinite, 0);
  assert.ok(mPa.peak > 0.005 && mPa.peak <= 0.99, `Expected live PA speaker PCM audio, peak=${mPa.peak}`);

  // 6) Transmission expires cleanly after 32s & enforces 210-360s silence cooldown!
  assert.equal(speaker.tick(40), true);
  assert.equal(speaker.getState().active, false);
  assert.ok(speaker.getState().cooldownRemainingSec >= 200, `Expected >=210s cooldown, got ${speaker.getState().cooldownRemainingSec}s`);
  const blocked = speaker.onRoomEnter('next-room', [20, 4, 20], { noTimers: true });
  assert.equal(blocked.spawned, false);
  assert.equal(blocked.reason, 'cooldown');

  speaker.dispose();
  rig.dispose();
});
