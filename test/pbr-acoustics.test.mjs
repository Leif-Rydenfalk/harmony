import test from 'node:test';
import assert from 'node:assert/strict';
import { OfflineAudioContext, analyzePcm } from './offline-audio.mjs';
import {
  SPEED_OF_SOUND_20C,
  PBR_ACOUSTIC_MATERIALS,
  PBR_MATERIAL_NAMES,
  DUNGEON_PBR_MATERIAL_MAP,
  resolvePbrMaterial,
  minnaertFrequency,
  minnaertRadiusMm,
  solveRoomAcoustics,
  computeImageSourceReflections,
  synthesizePbrImpulseResponse,
  createPbrIrCache,
  createPbrConvolverRig,
  computeOcclusion,
} from '../web/js/pbr-acoustics.js';
import {
  createGameAmbience,
  createBufferMaker,
  AMBIENCE_RECIPES,
  AMBIENCE_FEATURES,
  AMBIENCE_FEATURE_DOMAINS,
  AMBIENCE_FEATURE_MAP,
  evaluateAmbienceFeatures,
} from '../web/js/game-ambience.js';
import { createGameSfx, createMasterCeiling } from '../web/js/game-sfx.js';
import * as aetherApi from '../web/js/aether-api.js';

const SR = 48000;

// Schroeder backwards-integrated Energy Decay Curve (EDC) -> T20 extrapolated to RT60 (seconds)
function measureSchroederRt60(L, R, sr, startDb = -5, endDb = -25) {
  const n = L.length;
  const edc = new Float64Array(n);
  let acc = 0;
  for (let i = n - 1; i >= 0; i--) {
    acc += 0.5 * (L[i] * L[i] + R[i] * R[i]);
    edc[i] = acc;
  }
  const total = Math.max(1e-18, edc[0]);
  let iStart = -1, iEnd = -1;
  for (let i = 0; i < n; i++) {
    const db = 10 * Math.log10(Math.max(1e-18, edc[i] / total));
    if (iStart < 0 && db <= startDb) iStart = i;
    if (iStart >= 0 && db <= endDb) { iEnd = i; break; }
  }
  if (iStart < 0 || iEnd <= iStart) return 0;
  const dt = (iEnd - iStart) / sr;
  return dt * (60 / Math.abs(endDb - startDb));
}

function onePoleLowpass(buf, cutoffHz, sr) {
  const out = new Float32Array(buf.length);
  const a = 1 - Math.exp((-2 * Math.PI * cutoffHz) / sr);
  let y = 0;
  for (let i = 0; i < buf.length; i++) {
    y += (buf[i] - y) * a;
    out[i] = y;
  }
  return out;
}

function onePoleHighpass(buf, cutoffHz, sr) {
  const lp = onePoleLowpass(buf, cutoffHz, sr);
  const out = new Float32Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = buf[i] - lp[i];
  return out;
}

function twoPoleHighpass(buf, cutoffHz, sr) {
  return onePoleHighpass(onePoleHighpass(buf, cutoffHz, sr), cutoffHz, sr);
}

test('PBR_ACOUSTIC_MATERIALS provides >= 24 physical materials with 3-band absorption, scatter, TL & modal profiles', () => {
  assert.ok(PBR_MATERIAL_NAMES.length >= 24, `expected >= 24 materials, got ${PBR_MATERIAL_NAMES.length}`);
  for (const key of PBR_MATERIAL_NAMES) {
    const m = PBR_ACOUSTIC_MATERIALS[key];
    assert.ok(m.alphaLow > 0 && m.alphaLow < 1, `${key}: alphaLow`);
    assert.ok(m.alphaMid > 0 && m.alphaMid < 1, `${key}: alphaMid`);
    assert.ok(m.alphaHigh > 0 && m.alphaHigh < 1, `${key}: alphaHigh`);
    assert.ok(m.scatter >= 0 && m.scatter <= 1, `${key}: scatter`);
    assert.ok(m.tlLow > 0 && m.tlMid > m.tlLow && m.tlHigh > m.tlMid, `${key}: wall TL must rise with frequency`);
    assert.ok(Array.isArray(m.modalProfile.ratios) && m.modalProfile.ratios.length >= 3, `${key}: modalProfile`);
    assert.ok(m.impactTimbre && m.impactTimbre.decayMs > 0, `${key}: impactTimbre`);
  }
  // Check physical contrasts
  assert.ok(PBR_ACOUSTIC_MATERIALS.glazed_tile.alphaMid < 0.04);
  assert.ok(PBR_ACOUSTIC_MATERIALS.carpet_plush.alphaHigh > 0.80);
  assert.ok(PBR_ACOUSTIC_MATERIALS.steel_plate.metalRing >= 0.55);
  assert.ok(PBR_ACOUSTIC_MATERIALS.acoustic_foam.alphaMid > 0.80);

  // Dungeon voxel IDs & legacy aliases resolve cleanly
  assert.equal(resolvePbrMaterial(2).name, PBR_ACOUSTIC_MATERIALS.glazed_tile.name);
  assert.equal(resolvePbrMaterial(32).name, PBR_ACOUSTIC_MATERIALS.carpet_plush.name);
  assert.equal(resolvePbrMaterial('metal').name, PBR_ACOUSTIC_MATERIALS.steel_plate.name);
  assert.equal(resolvePbrMaterial('wool').name, PBR_ACOUSTIC_MATERIALS.acoustic_foam.name);
  assert.ok(Object.keys(DUNGEON_PBR_MATERIAL_MAP).length >= 50);
});

test('True Room Eigenmode & Eyring/Sabine 3-band RT60 Solver matches acoustic physics (f = c / 2L)', () => {
  const concreteHall = solveRoomAcoustics({ width: 10, height: 4, depth: 20, material: 'concrete_raw', temperatureC: 20 });
  assert.ok(Math.abs(concreteHall.speedOfSound - SPEED_OF_SOUND_20C) < 0.1);
  // Axial modes: f_z1 = c/(2*20) = 8.59 Hz, f_x1 = c/(2*10) = 17.17 Hz, f_y1 = c/(2*4) = 42.93 Hz
  const axDepth = concreteHall.eigenmodes.find(m => m.nx === 0 && m.ny === 0 && m.nz === 1);
  const axWidth = concreteHall.eigenmodes.find(m => m.nx === 1 && m.ny === 0 && m.nz === 0);
  const axHeight = concreteHall.eigenmodes.find(m => m.nx === 0 && m.ny === 1 && m.nz === 0);
  assert.ok(Math.abs(axDepth.freqHz - SPEED_OF_SOUND_20C / 40) < 0.05, `depth mode=${axDepth.freqHz}`);
  assert.ok(Math.abs(axWidth.freqHz - SPEED_OF_SOUND_20C / 20) < 0.05, `width mode=${axWidth.freqHz}`);
  assert.ok(Math.abs(axHeight.freqHz - SPEED_OF_SOUND_20C / 8) < 0.05, `height mode=${axHeight.freqHz}`);
  assert.ok(concreteHall.criticalDistance > 0.2 && concreteHall.schroederFreqHz > 40);

  // Room material & scale RT60 hierarchy
  const poolHall = solveRoomAcoustics({ width: 24, height: 10, depth: 30, material: 'glazed_tile', waterCoverage: 0.7 });
  const oakCabin = solveRoomAcoustics({ width: 6, height: 3.2, depth: 7, material: 'wood_oak' });
  const carpetRoom = solveRoomAcoustics({ width: 8, height: 3.2, depth: 10, material: 'carpet_plush' });
  const openSky = solveRoomAcoustics({ width: 30, height: 20, depth: 30, material: 'stone_ashlar', open: 0.95 });

  assert.ok(poolHall.rt60Mid > concreteHall.rt60Mid, `pool (${poolHall.rt60Mid}s) > concrete (${concreteHall.rt60Mid}s)`);
  assert.ok(concreteHall.rt60Mid > oakCabin.rt60Mid, `concrete (${concreteHall.rt60Mid}s) > oak (${oakCabin.rt60Mid}s)`);
  assert.ok(oakCabin.rt60Mid > carpetRoom.rt60Mid, `oak (${oakCabin.rt60Mid}s) > carpet (${carpetRoom.rt60Mid}s)`);
  assert.ok(openSky.rt60Mid < 0.45, `open sky must be dry (<0.45s), got ${openSky.rt60Mid}s`);

  // Plush carpet must damp highs far faster than lows
  assert.ok(carpetRoom.rt60Low > carpetRoom.rt60High * 2.5, `carpet rt60Low (${carpetRoom.rt60Low}s) >> rt60High (${carpetRoom.rt60High}s)`);
  // Parallel glazed tile corridor must have much higher flutterRisk than rough stone / carpet
  const tileCorridor = solveRoomAcoustics({ width: 3.5, height: 3.5, depth: 24, material: 'glazed_tile' });
  assert.ok(tileCorridor.flutterRisk > 0.65 && tileCorridor.flutterRisk > carpetRoom.flutterRisk * 6);
});

test('48 kHz PBR Stereo Impulse Response synthesis matches solved 3-band RT60s, early taps & LRU/iPad budgets', () => {
  const poolSpec = { width: 20, height: 8, depth: 24, material: 'glazed_tile', waterCoverage: 0.65 };
  const carpetSpec = { width: 8, height: 3.2, depth: 10, material: 'carpet_plush' };
  const steelSpec = { width: 12, height: 5, depth: 14, material: 'steel_plate' };

  const irPool = synthesizePbrImpulseResponse(poolSpec, { sampleRate: SR, maxDurationSec: 4.5, seed: 101 });
  const irCarpet = synthesizePbrImpulseResponse(carpetSpec, { sampleRate: SR, maxDurationSec: 4.5, seed: 101 });
  const irSteel = synthesizePbrImpulseResponse(steelSpec, { sampleRate: SR, maxDurationSec: 4.5, seed: 101 });

  const mPool = analyzePcm(irPool.channels[0], irPool.channels[1], SR);
  const mCarpet = analyzePcm(irCarpet.channels[0], irCarpet.channels[1], SR);
  const mSteel = analyzePcm(irSteel.channels[0], irSteel.channels[1], SR);

  for (const [label, m] of [['pool', mPool], ['carpet', mCarpet], ['steel', mSteel]]) {
    assert.equal(m.nonFinite, 0, `${label}: non-finite samples`);
    assert.ok(m.dcOffset < 0.002, `${label}: DC offset ${m.dcOffset}`);
    assert.ok(m.peak > 0.03 && m.peak <= 0.99, `${label}: peak ${m.peak}`);
    assert.ok(m.stereoWidth >= 0.35, `${label}: stereo decorrelation ${m.stereoWidth}`);
  }

  // Real Schroeder backwards-integrated 48 kHz RT60 verification!
  const rtPool = measureSchroederRt60(irPool.channels[0], irPool.channels[1], SR);
  const rtCarpet = measureSchroederRt60(irCarpet.channels[0], irCarpet.channels[1], SR);
  assert.ok(rtPool > 1.8, `48 kHz pool IR Schroeder RT60 should be > 1.8s, got ${rtPool.toFixed(2)}s`);
  assert.ok(rtCarpet < 0.85, `48 kHz carpet IR Schroeder RT60 should be < 0.85s, got ${rtCarpet.toFixed(2)}s`);
  assert.ok(rtPool > rtCarpet * 2.5, `pool RT60 (${rtPool.toFixed(2)}s) must be > 2.5x carpet (${rtCarpet.toFixed(2)}s)`);

  // Verify 3-band decay inside carpet IR: Low band decays much slower than High band!
  const carpLowL = onePoleLowpass(onePoleLowpass(irCarpet.channels[0], 320, SR), 320, SR);
  const carpLowR = onePoleLowpass(onePoleLowpass(irCarpet.channels[1], 320, SR), 320, SR);
  const carpHighL = twoPoleHighpass(irCarpet.channels[0], 3500, SR);
  const carpHighR = twoPoleHighpass(irCarpet.channels[1], 3500, SR);
  const rtCarpLow = measureSchroederRt60(carpLowL, carpLowR, SR);
  const rtCarpHigh = measureSchroederRt60(carpHighL, carpHighR, SR);
  assert.ok(rtCarpLow > rtCarpHigh * 1.8, `carpet low-band RT60 (${rtCarpLow.toFixed(2)}s) must be > 1.8x high-band (${rtCarpHigh.toFixed(2)}s)`);

  // Glazed pool & steel chambers must be significantly brighter than plush carpet
  assert.ok(mPool.centroidHz > mCarpet.centroidHz * 1.6, `pool centroid (${mPool.centroidHz.toFixed(0)} Hz) > carpet (${mCarpet.centroidHz.toFixed(0)} Hz)`);
  assert.ok(mSteel.centroidHz > mCarpet.centroidHz * 1.5, `steel centroid (${mSteel.centroidHz.toFixed(0)} Hz) > carpet (${mCarpet.centroidHz.toFixed(0)} Hz)`);
  assert.ok(irPool.taps.length >= 10 && computeImageSourceReflections(poolSpec).length >= 10);

  // Compact / 2019 iPad mode matches ctx.sampleRate (ConvolverNode spec), caps duration/taps & LRU bounds memory
  const ctx = new OfflineAudioContext({ sampleRate: SR });
  const cache = createPbrIrCache(ctx, { maxEntries: 3, compact: true });
  const e1 = cache.get(poolSpec);
  const e1Hit = cache.get(poolSpec);
  assert.equal(e1.key, e1Hit.key);
  assert.ok(e1.sampleRate === SR && e1.durationSec <= 2.45 && e1.taps.length <= 10, `compact budget exceeded: sr=${e1.sampleRate}, dur=${e1.durationSec}, taps=${e1.taps.length}`);
  const headlessCompact = createPbrIrCache(null, { maxEntries: 3, compact: true }).get(poolSpec);
  assert.ok(headlessCompact.sampleRate <= 24000 && headlessCompact.durationSec <= 2.45);
  cache.get(carpetSpec);
  cache.get(steelSpec);
  cache.get({ width: 4, height: 3, depth: 5, material: 'wood_oak' });
  assert.equal(cache.stats().size, 3, 'LRU cache must cap size at maxEntries');
  assert.equal(cache.stats().hits, 1);
});

test('48 kHz end-to-end PBR Convolver Rig & Concrete Wall Occlusion filter (bass transmits, highs muffled)', () => {
  // 1) Analytic occlusion physics: 0.35 m concrete wall passes bass thuds while crushing highs
  const occConcrete = computeOcclusion({ material: 'concrete_raw', thicknessM: 0.35 });
  const occDiff = computeOcclusion({ material: 'concrete_raw', thicknessM: 0.35, diffraction: 0.45 });
  const occSub = computeOcclusion({ submerged: 1.0 });

  assert.equal(occConcrete.occluded, true);
  assert.ok(occConcrete.transmissionDb.low < 12, `concrete low TL should let bass through (<12 dB), got ${occConcrete.transmissionDb.low} dB`);
  assert.ok(occConcrete.transmissionDb.high > 40, `concrete high TL must crush highs (>40 dB), got ${occConcrete.transmissionDb.high} dB`);
  assert.ok(occConcrete.lowpassHz < 950 && occConcrete.lowShelfDb > 0, `concrete filter: lp=${occConcrete.lowpassHz} Hz, ls=${occConcrete.lowShelfDb} dB`);
  assert.ok(occDiff.transmissionLinear.low > occConcrete.transmissionLinear.low, 'Fresnel edge diffraction must lift bass bypass');
  assert.ok(occDiff.transmissionLinear.low - occConcrete.transmissionLinear.low > occDiff.transmissionLinear.high - occConcrete.transmissionLinear.high,
    'diffraction bends lows around corners much more readily than highs');
  assert.ok(occSub.lowpassHz <= 350 && occSub.lowShelfDb > 1.5, 'underwater occlusion must muffle highs & boost warm sub');

  // 2) Live 48 kHz PCM gunshot through Concrete Wall Occlusion vs Unobstructed in createGameSfx
  const renderShot = (fromSpec) => {
    const ctx = new OfflineAudioContext({ sampleRate: SR });
    const ceiling = createMasterCeiling(ctx);
    ceiling.output.connect(ctx.destination);
    const sfx = createGameSfx(ctx, ceiling.input, ceiling.input, { seed: 77 });
    ctx.render(0.05);
    assert.equal(sfx.play('gun0', 0.95, fromSpec), true);
    const [L, R] = ctx.render(0.55);
    sfx.dispose();
    ceiling.dispose();
    return analyzePcm(L, R, SR);
  };
  const mDry = renderShot(null);
  const mWall = renderShot({ occlusion: { material: 'concrete_raw', thicknessM: 0.35 } });
  const lowShareDry = mDry.bands.sub + mDry.bands.lowMid;
  const lowShareWall = mWall.bands.sub + mWall.bands.lowMid;
  const hiShareDry = mDry.bands.presence + mDry.bands.harsh + mDry.bands.air;
  const hiShareWall = mWall.bands.presence + mWall.bands.harsh + mWall.bands.air;
  assert.ok(lowShareWall > lowShareDry * 1.25, `wall-occluded bass share (${(lowShareWall * 100).toFixed(1)}%) must exceed dry (${(lowShareDry * 100).toFixed(1)}%)`);
  assert.ok(hiShareWall < hiShareDry * 0.25, `wall-occluded highs (${(hiShareWall * 100).toFixed(2)}%) must be heavily muffled vs dry (${(hiShareDry * 100).toFixed(2)}%)`);
  assert.ok(mWall.centroidHz < mDry.centroidHz * 0.55, `wall centroid (${mWall.centroidHz.toFixed(0)} Hz) << dry (${mDry.centroidHz.toFixed(0)} Hz)`);

  // 3) Live 48 kHz end-to-end ConvolverNode PBR Reverb comparison: Glazed Pool Hall vs Carpet Room
  const renderConvolved = (roomSpec) => {
    const ctx = new OfflineAudioContext({ sampleRate: SR });
    const rig = createPbrConvolverRig(ctx, ctx.destination, { compact: true });
    rig.update(roomSpec, { seed: 55 }); // uses room's physically solved wetMix!
    const sfx = createGameSfx(ctx, rig.input, null, { seed: 55 });
    ctx.render(0.05);
    sfx.play('key', 0.9); // short crisp impulse so we isolate pure PBR room reverb tail!
    const [L, R] = ctx.render(1.1);
    sfx.dispose();
    rig.dispose();
    return { L, R, metrics: analyzePcm(L, R, SR) };
  };
  const convPool = renderConvolved({ width: 22, height: 9, depth: 26, material: 'glazed_tile', waterCoverage: 0.7 });
  const convCarpet = renderConvolved({ width: 7, height: 3, depth: 8, material: 'carpet_plush' });
  const tailEnergy = ({ L, R }) => {
    const start = Math.floor(0.24 * SR);
    let e = 0;
    for (let i = start; i < L.length; i++) e += 0.5 * (L[i] * L[i] + R[i] * R[i]);
    return Math.sqrt(e / Math.max(1, L.length - start));
  };
  assert.ok(tailEnergy(convPool) > tailEnergy(convCarpet) * 2.5,
    `convolved pool tail (${tailEnergy(convPool).toFixed(4)}) must ring much longer than carpet (${tailEnergy(convCarpet).toFixed(4)})`);
  assert.ok(convPool.metrics.centroidHz > convCarpet.metrics.centroidHz * 1.25,
    `convolved pool brightness (${convPool.metrics.centroidHz.toFixed(0)} Hz) > carpet (${convCarpet.metrics.centroidHz.toFixed(0)} Hz)`);
});

test('Exact Minnaert bubble physics (f = 3.26 / r across 0.5–5.0 mm & hydrostatic depth shift)', () => {
  assert.ok(Math.abs(minnaertFrequency(0.5) - 6520) < 1.0);
  assert.ok(Math.abs(minnaertFrequency(1.0) - 3260) < 1.0);
  assert.ok(Math.abs(minnaertFrequency(2.0) - 1630) < 1.0);
  assert.ok(Math.abs(minnaertFrequency(5.0) - 652) < 1.0);
  // 10 m depth nearly doubles hydrostatic pressure -> frequency rises by sqrt(1 + 0.98) ≈ 1.407x
  const ratio = minnaertFrequency(2.0, 10) / minnaertFrequency(2.0, 0);
  assert.ok(Math.abs(ratio - Math.sqrt(1.98)) < 0.005, `depth pressure ratio=${ratio}`);
  // Round-trip inverse
  assert.ok(Math.abs(minnaertRadiusMm(minnaertFrequency(2.75, 4), 4) - 2.75) < 0.001);
});

test('100+ Feature Composable Room & Water Ambience Registry (116 features across 8 domains) & new DSP recipes', () => {
  assert.ok(AMBIENCE_FEATURES.length >= 100, `expected >= 100 ambience features, got ${AMBIENCE_FEATURES.length}`);
  assert.equal(Object.keys(AMBIENCE_FEATURE_MAP).length, AMBIENCE_FEATURES.length, 'all feature IDs must be unique');

  // Verify every one of the 8 domains meets its required minimum count
  const counts = {};
  for (const f of AMBIENCE_FEATURES) {
    assert.ok(AMBIENCE_FEATURE_DOMAINS[f.domain], `unknown domain ${f.domain}`);
    assert.equal(typeof f.computeActivation, 'function', `${f.id}: missing computeActivation`);
    counts[f.domain] = (counts[f.domain] || 0) + 1;
  }
  for (const [domId, meta] of Object.entries(AMBIENCE_FEATURE_DOMAINS)) {
    assert.ok((counts[domId] || 0) >= meta.targetMin,
      `domain ${domId} has ${counts[domId] || 0}, expected >= ${meta.targetMin}`);
  }

  // Evaluate dynamic feature mixing across contrasting rooms/biomes
  const dreamPool = evaluateAmbienceFeatures(
    { water: 0.9, lit: 0.95, dark: 0, big: 0.85, nightmare: false, works: 0.2 },
    { width: 22, height: 9, depth: 26, material: 'glazed_tile', waterCoverage: 0.75 }
  );
  const nightmareAbyss = evaluateAmbienceFeatures(
    { water: 0.2, lit: 0, dark: 1, big: 0.95, nightmare: true, works: 0.6 },
    { width: 26, height: 14, depth: 26, material: 'stone_rough' }
  );
  const lavaCaldera = evaluateAmbienceFeatures(
    { lava: 0.95, steam: 0.85, water: 0.3, big: 0.8, lit: 0.4, dark: 0.5 },
    { width: 20, height: 12, depth: 20, material: 'basalt_lava' }
  );
  const skyOrchard = evaluateAmbienceFeatures(
    { canopy: 0.9, wind: 0.85, open: 0.9, altitude: 32, lit: 0.9, water: 0.3 },
    { width: 28, height: 18, depth: 28, material: 'foliage_canopy', open: 0.9 }
  );

  // Strict Dream vs Nightmare emotional gating
  assert.equal(dreamPool.weights.nightmare_infrasonic_tension, 0);
  assert.equal(dreamPool.weights.nightmare_abyss_beast_call, 0);
  assert.ok(dreamPool.weights.liminal_dorian_architectural_bed > 0.6);
  assert.ok(dreamPool.domainSummary.water_hydro.active >= 12);

  assert.ok(nightmareAbyss.weights.nightmare_infrasonic_tension > 0.7);
  assert.ok(nightmareAbyss.weights.nightmare_abyss_beast_call > 0.7);
  assert.equal(nightmareAbyss.weights.liminal_dorian_architectural_bed, 0);

  assert.ok(lavaCaldera.domainSummary.lava_geothermal.active >= 9);
  assert.equal(dreamPool.domainSummary.lava_geothermal.active, 0);

  assert.ok(skyOrchard.weights.canopy_leaf_rustle_near > 0.7);
  assert.ok(skyOrchard.weights.high_altitude_parapet_wind > 0.6);

  // Audit all new 0.6.0 stereo ambience recipes for clean, bounded, fatigue-free PCM
  for (const [k, args] of [
    ['pbr_ir', [{ width: 16, height: 6, depth: 18, material: 'glazed_tile' }, { compact: true }]],
    ['skimmer', []],
    ['canopy', []],
    ['electrical', []],
    ['caldera', []],
  ]) {
    const [ch, sr] = AMBIENCE_RECIPES[k](...args);
    const m = analyzePcm(ch[0], ch[1], sr);
    assert.equal(m.nonFinite, 0, `${k}: finite`);
    assert.ok(m.peak > 0.04 && m.peak <= 0.99, `${k}: peak=${m.peak.toFixed(3)}`);
    assert.ok(m.dcOffset < 0.005, `${k}: dc=${m.dcOffset.toFixed(5)}`);
    if (k !== 'pbr_ir') {
      assert.ok(m.bands.harsh < 0.08, `${k}: harsh=${(m.bands.harsh * 100).toFixed(1)}%`);
    }
  }
});

test('Live 48 kHz weapon-ducking sidechain, PBR eigenmode coupling & aether-api re-exports work end-to-end', async () => {
  const ctx = new OfflineAudioContext({ sampleRate: SR });
  const ambOut = ctx.createGain();
  ambOut.connect(ctx.destination);
  const make = createBufferMaker(ctx, { worker: false });
  const amb = createGameAmbience(ctx, ambOut, ambOut, make, { compact: true });
  await new Promise(r => setTimeout(r, 15));

  amb.setAcoustics({ width: 18, height: 7, depth: 22, material: 'glazed_tile', waterCoverage: 0.7 });
  amb.set({ water: 0.9, lit: 0.9, big: 0.8, works: 0.3, dark: 0 });
  // Let smooth ambience fade-in settle before measuring baseline vs weapon-ducked RMS
  ctx.render(1.8);
  const [bL, bR] = ctx.render(0.20);
  const baseRms = analyzePcm(bL, bR, SR).fullRms;
  assert.ok(baseRms > 0.004, `steady ambience RMS too silent: ${baseRms}`);

  // Hook createGameSfx weapon-ducking sidechain directly to ambience and fire boom!
  const sfxOut = ctx.createGain(); // keep dry SFX isolated so we measure pure ambience ducking
  const sfx = createGameSfx(ctx, sfxOut, sfxOut, { seed: 99, onDuck: (d, r) => amb.duck(d, r) });
  sfx.play('boom', 1.0);
  const [dL, dR] = ctx.render(0.10); // measure inside the duck trough + early release
  const duckedRms = analyzePcm(dL, dR, SR).fullRms;
  assert.ok(duckedRms < baseRms * 0.72, `weapon sidechain must duck ambience: base=${baseRms.toFixed(4)} vs ducked=${duckedRms.toFixed(4)}`);
  // Verify smooth recovery back toward full ambience level
  ctx.render(0.85);
  const [rL, rR] = ctx.render(0.18);
  const recoveredRms = analyzePcm(rL, rR, SR).fullRms;
  assert.ok(recoveredRms > duckedRms * 1.25, `sidechain must recover cleanly: ducked=${duckedRms.toFixed(4)} vs recovered=${recoveredRms.toFixed(4)}`);

  const diag = amb.getDiagnostics();
  assert.ok(diag.featureCount >= 100 && diag.activeFeatureCount >= 25);
  assert.equal(diag.compact, true);

  sfx.dispose();
  amb.dispose();

  // Verify aether-api re-exports all 0.6.0 PBR acoustics & ambience registry exports
  for (const sym of [
    'PBR_ACOUSTIC_MATERIALS', 'PBR_MATERIAL_NAMES', 'resolvePbrMaterial',
    'minnaertFrequency', 'solveRoomAcoustics', 'synthesizePbrImpulseResponse',
    'createPbrIrCache', 'createPbrConvolverRig', 'computeOcclusion',
    'AMBIENCE_FEATURES', 'AMBIENCE_FEATURE_DOMAINS', 'evaluateAmbienceFeatures',
  ]) {
    assert.ok(aetherApi[sym] != null, `aether-api missing re-export: ${sym}`);
  }
});

test('createPbrConvolverRig in compact mode always matches ctx.sampleRate (44100 Hz ConvolverNode spec)', () => {
  const mkParam = (v = 0) => ({ value: v, setValueAtTime() {}, setTargetAtTime() {} });
  const mkNode = () => ({ connect() {}, disconnect() {} });
  const assignedRates = [];
  const strictCtx44100 = {
    sampleRate: 44100,
    currentTime: 0,
    createGain: () => ({ ...mkNode(), gain: mkParam(1) }),
    createBuffer: (ch, len, sr) => ({
      numberOfChannels: ch,
      length: len,
      sampleRate: sr,
      copyToChannel() {},
      getChannelData: () => new Float32Array(len),
    }),
    createConvolver: () => {
      let _buf = null;
      return {
        ...mkNode(),
        normalize: true,
        get buffer() { return _buf; },
        set buffer(b) {
          if (b && b.sampleRate !== 44100) {
            throw new Error(`NotSupportedError: buffer sample rate ${b.sampleRate} != context 44100 Hz`);
          }
          if (b) assignedRates.push(b.sampleRate);
          _buf = b;
        },
      };
    },
  };
  const rig = createPbrConvolverRig(strictCtx44100, mkNode(), { compact: true, maxEntries: 8 });
  rig.update({ dims: [10, 4.5, 11], material: 'stone_ashlar' });
  rig.update({ dims: [22, 9, 24], material: 'glazed_tile' });
  assert.ok(assignedRates.length >= 2, 'should assign IR buffers to convolver');
  assert.ok(assignedRates.every(r => r === 44100), `all buffers must match 44100 Hz, got ${assignedRates}`);
  rig.dispose();
});
