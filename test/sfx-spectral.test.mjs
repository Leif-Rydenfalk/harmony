import test from 'node:test';
import assert from 'node:assert/strict';
import { OfflineAudioContext, analyzePcm, measureVariation } from './offline-audio.mjs';
import { createGameSfx, createMasterCeiling, SFX_CATALOG } from '../web/js/game-sfx.js';
import { AMBIENCE_RECIPES } from '../web/js/game-ambience.js';
import { PBR_MATERIALS, pbrAcousticOf, analyzeRaytracedProbe } from '../web/js/emberwild-acoustics.js';

const SR = 48000;

function makeRig(seed = 2026) {
  const ctx = new OfflineAudioContext({ sampleRate: SR });
  const ceiling = createMasterCeiling(ctx);
  ceiling.output.connect(ctx.destination);
  const roomIn = ctx.createGain();
  roomIn.connect(ceiling.input);
  const sfx = createGameSfx(ctx, roomIn, ceiling.input, { maxVoices: 32, seed });
  return {
    ctx,
    ceiling,
    sfx,
    renderCue(name, vol = 0.95, dur = 0.75) {
      ctx.render(0.22); // clear past MIN_GAP & prior tail
      const ok = sfx.play(name, vol);
      assert.equal(ok, true, `cue '${name}' failed to play`);
      const [L, R] = ctx.render(dur);
      return { L, R, metrics: analyzePcm(L, R, SR) };
    },
    dispose() {
      sfx.dispose();
      ceiling.dispose();
    },
  };
}

function tailEchoRatio(L, R, sr) {
  const split = Math.floor(0.12 * sr);
  const end = Math.min(L.length, Math.floor(0.72 * sr));
  let eHead = 0, eTail = 0;
  for (let i = 0; i < Math.min(split, L.length); i++) eHead += 0.5 * (L[i] * L[i] + R[i] * R[i]);
  for (let i = split; i < end; i++) eTail += 0.5 * (L[i] * L[i] + R[i] * R[i]);
  return Math.sqrt((eTail / Math.max(1, end - split)) / (eHead / Math.max(1, split) + 1e-12));
}

test('48 kHz PCM loudness hierarchy: weapons are loud, punchy, stereo & echoing vs footsteps & breathing', () => {
  const rig = makeRig(42);
  try {
    const weaponCues = ['gun0', 'gun1', 'gun2', 'gun3', 'boom', 'melee_hit'];
    const weaponStats = weaponCues.map(c => {
      const r = rig.renderCue(c, 1.0, 0.95);
      const tail = tailEchoRatio(r.L, r.R, SR);
      assert.equal(r.metrics.nonFinite, 0, `${c}: non-finite samples`);
      assert.ok(r.metrics.peak >= 0.78 && r.metrics.peak <= 0.99, `${c}: peak=${r.metrics.peak.toFixed(3)}`);
      assert.ok(r.metrics.dcOffset < 0.004, `${c}: DC offset too high (${r.metrics.dcOffset.toFixed(5)})`);
      assert.ok(r.metrics.attackMs <= 8.0, `${c}: attack too slow (${r.metrics.attackMs.toFixed(1)} ms)`);
      assert.ok(r.metrics.stereoWidth >= 0.14, `${c}: stereo width too narrow (${r.metrics.stereoWidth.toFixed(2)})`);
      return { c, m: r.metrics, tail };
    });

    // Firearms & explosions must carry substantial chamber echo tails
    for (const w of weaponStats.filter(x => x.c !== 'melee_hit')) {
      assert.ok(w.tail >= 0.12, `${w.c}: chamber echo tail too dry (${w.tail.toFixed(2)})`);
    }

    const stepRms = ['st_tile', 'st_wet', 'st_stone', 'st_carpet', 'st_grass'].map(c => {
      const r = rig.renderCue(c, 0.75, 0.42);
      assert.ok(r.metrics.dcOffset < 0.002, `${c}: DC=${r.metrics.dcOffset}`);
      return r.metrics.activeRmsDb;
    });
    const avgWeaponRms = weaponStats.reduce((s, x) => s + x.m.activeRmsDb, 0) / weaponStats.length;
    const avgStepRms = stepRms.reduce((s, v) => s + v, 0) / stepRms.length;
    assert.ok(avgWeaponRms - avgStepRms >= 10.0, `weapons (${avgWeaponRms.toFixed(1)} dB) must be >= 10 dB louder than steps (${avgStepRms.toFixed(1)} dB)`);

    // Organic human breathing (`pant`, `swim_breath`): zero harsh >3.2 kHz static hiss & calm dynamic tier
    const pant = rig.renderCue('pant', 0.80, 0.90);
    assert.ok(pant.metrics.bands.harsh < 0.025, `pant harsh 3.2-6.2kHz must be < 2.5%, got ${(pant.metrics.bands.harsh * 100).toFixed(1)}%`);
    assert.ok(pant.metrics.bands.air < 0.01, `pant air hiss must be < 1%, got ${(pant.metrics.bands.air * 100).toFixed(1)}%`);
    assert.ok(pant.metrics.attackMs >= 45, `pant must swell smoothly, got ${pant.metrics.attackMs.toFixed(1)} ms`);
    assert.ok(avgWeaponRms - pant.metrics.activeRmsDb >= 16.0, `weapons must be >= 16 dB louder than breathing`);

    const swimBreath = rig.renderCue('swim_breath', 0.85, 0.90);
    assert.ok(swimBreath.metrics.bands.harsh < 0.03, `swim_breath harsh=${(swimBreath.metrics.bands.harsh * 100).toFixed(1)}%`);
  } finally {
    rig.dispose();
  }
});

test('48 kHz round-robin timbre variation: footsteps, ladder climbs & 3D-UI switches never clone consecutive hits', () => {
  const rig = makeRig(1337);
  try {
    for (const cue of ['st_tile', 'st_wet', 'st_stone', 'st_metal', 'st_carpet', 'st_grass', 'ladder_climb', 'key', 'tick']) {
      const takes = [];
      for (let i = 0; i < 4; i++) {
        takes.push(rig.renderCue(cue, 0.8, 0.36));
      }
      const v = measureVariation(takes);
      assert.ok(v.maxPairCorr < 0.86, `${cue}: consecutive takes too identical (maxPairCorr=${v.maxPairCorr.toFixed(2)})`);
      assert.ok(takes[0].metrics.bands.harsh < 0.08, `${cue}: harsh 3-6kHz too high (${(takes[0].metrics.bands.harsh * 100).toFixed(1)}%)`);
      assert.ok(takes[0].metrics.dcOffset < 0.002, `${cue}: DC offset ${takes[0].metrics.dcOffset}`);
    }
  } finally {
    rig.dispose();
  }
});

test('48 kHz water/swimming, doors, reloads, bosses & 1:1 facility Foley render clean stereo audio with zero DC drift', () => {
  const rig = makeRig(9001);
  try {
    const stereoCues = [
      ['splash', 0.90, 0.80],
      ['slide_enter', 0.90, 0.75],
      ['slide_exit', 0.95, 0.95],
      ['swim_stroke', 0.85, 0.60],
      ['tread_water', 0.75, 0.50],
      ['drip', 0.80, 0.45],
      ['door_open', 0.90, 1.05],
      ['door_close', 0.90, 0.95],
      ['reload_mag_out', 0.85, 0.30],
      ['reload_mag_in', 0.85, 0.30],
      ['reload_rack', 0.85, 0.35],
      ['gold', 0.85, 0.45],
      ['emerald', 0.85, 0.50],
      ['heal', 0.85, 0.70],
      ['relic', 0.90, 1.10],
      ['ability_unlock', 0.90, 0.95],
      ['roar', 1.00, 1.35],
      ['growl', 0.95, 1.00],
      ['slam', 1.00, 0.95],
      ['hscream', 1.00, 1.35],
      ['hbreath', 0.85, 1.80],
      ['vent', 0.80, 1.00],
      ['duct_hum', 0.80, 1.00],
      ['air_rush', 0.80, 0.95],
      ['pipe_creak', 0.80, 0.75],
      ['fluorescent_buzz', 0.80, 0.75],
      ['water_pipe_flow', 0.80, 0.90],
      ['drain_gurgle', 0.80, 0.75],
      ['metal_ping', 0.80, 0.65],
      ['distant_door_thud', 0.85, 0.95],
      ['vent_rattle', 0.80, 0.55],
    ];
    for (const [cue, vol, dur] of stereoCues) {
      const r = rig.renderCue(cue, vol, dur);
      assert.equal(r.metrics.nonFinite, 0, `${cue}: non-finite`);
      assert.ok(r.metrics.peak > 0.05 && r.metrics.peak <= 0.99, `${cue}: peak=${r.metrics.peak.toFixed(3)}`);
      assert.ok(r.metrics.dcOffset < 0.004, `${cue}: DC offset=${r.metrics.dcOffset.toFixed(5)}`);
      assert.ok(r.metrics.bands.harsh < 0.14, `${cue}: harsh=${(r.metrics.bands.harsh * 100).toFixed(1)}%`);
    }
  } finally {
    rig.dispose();
  }
});

test('Physically based PBR ray-traced wall acoustics reshape chamber reflections (glazed tile vs steel vs carpet)', () => {
  const tileMat = pbrAcousticOf(2);   // glazed ceramic tile
  const metalMat = pbrAcousticOf(3);  // brushed steel/grate
  const carpetMat = pbrAcousticOf(32); // plush carpet
  assert.ok(tileMat.hfCutHz > 9500 && tileMat.alpha <= 0.04, 'glazed tile must be ultra-reflective & bright');
  assert.ok(metalMat.metalRing >= 0.45, 'metal walls must carry metallic modal ring');
  assert.ok(carpetMat.hfCutHz < 1600 && carpetMat.alpha >= 0.65, 'carpet must heavily absorb highs');
  assert.ok(Object.keys(PBR_MATERIALS).length >= 10);

  const makeProbe = (matId, alpha, dist = 8) => ({
    enclosure: 0.92,
    free: dist,
    open: 0,
    absorb: alpha,
    walls: [
      [dist * 0.6, alpha, -1, 0, 0, matId],
      [dist * 0.8, alpha, 1, 0, 0, matId],
      [dist * 1.1, alpha, 0, 0, 1, matId],
      [dist * 1.4, alpha, 0, 0, -1, matId],
      [dist * 0.9, alpha, 0, 1, 0, matId],
      [dist * 0.5, alpha, 0, -1, 0, matId],
    ],
  });

  const tileProf = analyzeRaytracedProbe(makeProbe(2, 0.03, 10), [1, 0]);
  const carpetProf = analyzeRaytracedProbe(makeProbe(32, 0.72, 10), [1, 0]);
  assert.ok(tileProf.hfCutHz > carpetProf.hfCutHz * 4, `tile (${tileProf.hfCutHz}) should be >> carpet (${carpetProf.hfCutHz})`);
  assert.ok(tileProf.taps.length >= 4 && carpetProf.taps.length >= 4);
  assert.ok(tileProf.taps[0].gain > carpetProf.taps[0].gain * 2.5, 'tile reflections must be much stronger than carpet');

  // Verify live acoustic reflection difference when firing gun0 inside a glazed tile hall vs plush carpet room
  const rigTile = makeRig(77);
  const rigCarpet = makeRig(77);
  try {
    rigTile.sfx.setAcousticProfile(makeProbe(2, 0.03, 10), [1, 0]);
    rigCarpet.sfx.setAcousticProfile(makeProbe(32, 0.72, 10), [1, 0]);
    const shotTile = rigTile.renderCue('gun0', 1.0, 0.85);
    const shotCarpet = rigCarpet.renderCue('gun0', 1.0, 0.85);
    const tailTile = tailEchoRatio(shotTile.L, shotTile.R, SR);
    const tailCarpet = tailEchoRatio(shotCarpet.L, shotCarpet.R, SR);
    assert.ok(tailTile > tailCarpet * 1.4, `glazed tile tail (${tailTile.toFixed(3)}) must ring noticeably more than carpet (${tailCarpet.toFixed(3)})`);
  } finally {
    rigTile.dispose();
    rigCarpet.dispose();
  }
});

test('SFX catalog exposes >= 105 cues and ambience recipes include realistic vent & plumbing loops', () => {
  assert.ok(SFX_CATALOG.length >= 105, `expected >= 105 cues, got ${SFX_CATALOG.length}`);
  for (const k of ['vent', 'plumbing', 'air', 'lap', 'rush', 'dream']) {
    assert.equal(typeof AMBIENCE_RECIPES[k], 'function', `missing ambience recipe: ${k}`);
  }
  // Quick DC & boundedness audit on the two new 1:1 facility ambience beds
  for (const k of ['vent', 'plumbing']) {
    const [ch, sr] = AMBIENCE_RECIPES[k]();
    const m = analyzePcm(ch[0], ch[1], sr);
    assert.equal(m.nonFinite, 0, `${k}: finite`);
    assert.ok(m.peak > 0.08 && m.peak <= 0.96, `${k}: peak=${m.peak.toFixed(3)}`);
    assert.ok(m.dcOffset < 0.005, `${k}: DC=${m.dcOffset.toFixed(5)}`);
    assert.ok(m.bands.harsh < 0.05, `${k}: harsh=${(m.bands.harsh * 100).toFixed(1)}%`);
  }
});
