// Harmony Physical PBR Acoustic & Reverb Simulation Engine (harmony-audio@0.8.0)
// Accelerated by Pure Blood 0.0.26 WASM (`harmony-blood-dsp.wasm`) with seamless 1:1 JS fallback.
// Zero-dependency browser/Node ES module — Safari & 2019 iPad voice-capped, LRU-cached & GC-clean.
//
// Provides:
//   1. PBR_ACOUSTIC_MATERIALS (28 real physical materials: 3-band absorption, scattering,
//      3-band wall transmission loss dB/m, metallic/ceramic modal ring & impact timbre)
//   2. solveRoomAcoustics() — True Eyring/Sabine 3-band RT60, air absorption, critical distance,
//      Schroeder frequency, flutter-echo risk & axial/tangential room eigenmodes (f = c / 2L)
//   3. computeImageSourceReflections() & synthesizePbrImpulseResponse() — Pure Blood WASM
//      stereo image-source early reflections + 3-band Schroeder-diffused velvet late tail + eigenmodes
//   4. processHadamardLongHall() — Pure Blood 8-line Orthogonal Hadamard FDN Long Hall Reverb
//   5. createPbrIrCache() & createPbrConvolverRig() — Click-free crossfading ConvolverNode reverb bus
//      with dedicated `wetInput` for diegetic PA speakers + strict ctx.sampleRate matching
//   6. computeOcclusion(), applyOcclusionToNodes() & paHornEqGain() — Multi-band wall transmission
//      + Fresnel edge diffraction + underwater impedance + 380-3400 Hz PA horn bandpass EQ
//   7. minnaertFrequency() / minnaertRadiusMm() — Exact Minnaert bubble acoustics (f = 3.26 / r)

import {
  chamberEchoGainJs,
  underwaterCutoffHzJs,
  getBloodDspSync,
  readyBloodDsp,
  isBloodDspReady,
  MATERIAL_KEY_TO_INDEX,
} from './blood-dsp.js';

export { readyBloodDsp, isBloodDspReady, getBloodDspSync };

const TAU = Math.PI * 2;
export const SPEED_OF_SOUND_20C = 343.42;

function clamp(v, lo = 0, hi = 1) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function makeRng(seed = 202606) {
  let s = (seed >>> 0) || 0x9E3779B9;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

// ============================================================================
// 1. Exact Minnaert Bubble Resonance Physics (f = 3.26 / r_m * sqrt(1 + 0.098*d))
// ============================================================================
/**
 * Exact Minnaert acoustic resonance frequency (Hz) of a spherical air bubble in water.
 * @param {number} radiusMm Bubble radius in millimeters (typical 0.3..8.0 mm)
 * @param {number} [depthM=0] Water depth in meters (increases hydrostatic pressure)
 */
export function minnaertFrequency(radiusMm, depthM = 0) {
  const rMm = clamp(Number(radiusMm) || 1.5, 0.15, 25.0);
  const d = Math.max(0, Number(depthM) || 0);
  const dsp = getBloodDspSync();
  if (dsp) return dsp.minnaertFrequency(rMm, d);
  const rMeters = rMm * 0.001;
  return (3.26 / rMeters) * Math.sqrt(1 + 0.098 * d);
}

/**
 * Inverse Minnaert equation: bubble radius (mm) for a target acoustic frequency (Hz).
 */
export function minnaertRadiusMm(freqHz, depthM = 0) {
  const f = clamp(Number(freqHz) || 1000, 120, 22000);
  const d = Math.max(0, Number(depthM) || 0);
  const dsp = getBloodDspSync();
  if (dsp) return dsp.minnaertRadiusMm(f, d);
  return (3260 * Math.sqrt(1 + 0.098 * d)) / f;
}

/** Target for a smoothed Web Audio low-pass. Submersion is 0..1, not metres. */
export function underwaterCutoffHz(submerged, airHz = 11800) {
  const amount = clamp(Number(submerged));
  const air = clamp(Number(airHz), 360, 20000);
  return (getBloodDspSync()?.underwaterCutoffHz ?? underwaterCutoffHzJs)(amount, air);
}

/**
 * 380-3400 Hz ceiling PA speaker horn bandpass EQ gain with 1.35 kHz throat resonance.
 */
export function paHornEqGain(freqHz, hornResHz = 1350, distanceM = 6, wallLossHiDb = 0) {
  const dsp = getBloodDspSync();
  if (dsp) return dsp.paHornEqGain(freqHz, hornResHz, distanceM, wallLossHiDb);
  const f = clamp(Number(freqHz) || 1000, 20, 20000);
  const fRes = clamp(Number(hornResHz) || 1350, 800, 2400);
  const dist = clamp(Number(distanceM) || 0, 0, 120);
  const wallDb = clamp(Number(wallLossHiDb) || 0, 0, 72);
  const hpR = 380 / f;
  const hpMag = 1 / Math.sqrt(1 + hpR ** 4);
  const lpCut = clamp(3400 * Math.pow(10, -wallDb / 52) * Math.exp(-dist / 42), 420, 3400);
  const lpR = f / lpCut;
  const lpMag = 1 / Math.sqrt(1 + lpR ** 4);
  const rel = (f - fRes) / (fRes * 0.42);
  const peak = 1 + 0.68 / (1 + rel * rel);
  return clamp(hpMag * lpMag * peak, 0.0005, 2.2);
}

/**
 * Process stereo Float32Array buffers in-place through Harmony's Pure Blood 0.0.26 WASM
 * 8-Line Orthogonal Fast Walsh-Hadamard FDN Long Hall Reverb.
 */
export function processHadamardLongHall(left, right, sampleRate = 48000, rt60 = 3.2, wet = 0.78, dampHz = 4200, modDepth = 0.45) {
  if (!left || !right) return 0;
  const dsp = getBloodDspSync();
  if (dsp) {
    return dsp.hadamardFdnProcess(left, right, sampleRate, rt60, wet, dampHz, modDepth);
  }
  // Compact JS fallback when WASM is not yet loaded
  const n = Math.min(left.length, right.length);
  const sr = clamp(Number(sampleRate) || 48000, 8000, 96000);
  const dL = Math.max(32, Math.floor(0.046 * sr));
  const dR = Math.max(32, Math.floor(0.067 * sr));
  const bL = new Float32Array(dL), bR = new Float32Array(dR);
  const g = clamp(Math.pow(10, (-3 * 0.056) / Math.max(0.25, rt60)), 0.1, 0.98);
  const a = clamp(1 - Math.exp((-TAU * dampHz) / sr), 0.02, 0.98);
  const w = clamp(wet, 0, 1), dry = clamp(1 - w * 0.8, 0.14, 1);
  let iL = 0, iR = 0, lpL = 0, lpR = 0;
  for (let i = 0; i < n; i++) {
    lpL += a * (bL[iL] - lpL);
    lpR += a * (bR[iR] - lpR);
    const tL = lpL * g, tR = lpR * g;
    bL[iL] = clamp(left[i] * 0.5 + (tL + tR) * 0.707, -3, 3);
    bR[iR] = clamp(right[i] * 0.5 + (tL - tR) * 0.707, -3, 3);
    iL = (iL + 1) % dL;
    iR = (iR + 1) % dR;
    left[i] = clamp(left[i] * dry + tL * w, -0.96, 0.96);
    right[i] = clamp(right[i] * dry + tR * w, -0.96, 0.96);
  }
  return n;
}

// ============================================================================
// 2. 28 Physical PBR Acoustic Materials
// ============================================================================
// alphaLow (~125-250 Hz), alphaMid (~500-2000 Hz), alphaHigh (~4000-8000 Hz)
// scatter: surface diffusion coefficient (0 = mirror specular, 1 = full Lambertian scatter)
// tlLow / tlMid / tlHigh: wall transmission loss in dB per meter of solid material thickness
// metalRing: modal ring factor (0..1)
// modalProfile: { ratios: number[], q: number, baseHz: number }
// impactTimbre: { brightness, hardness, decayMs, resonantHz, family }
function defineMat(cfg) {
  const alpha = Number((cfg.alphaLow * 0.25 + cfg.alphaMid * 0.45 + cfg.alphaHigh * 0.30).toFixed(4));
  const brightness = clamp(cfg.brightness ?? (1 - cfg.alphaHigh * 0.85 - cfg.alphaMid * 0.15), 0.05, 1.0);
  const hfCutHz = Math.round(cfg.hfCutHz ?? clamp(950 + 10800 * Math.pow(1 - cfg.alphaHigh, 1.35), 900, 12800));
  return Object.freeze({
    ...cfg,
    alpha,
    brightness: Number(brightness.toFixed(3)),
    hfCutHz,
    modalProfile: Object.freeze({
      ratios: Object.freeze(cfg.modalProfile?.ratios || [1, 1.58, 2.31]),
      q: cfg.modalProfile?.q ?? 8,
      baseHz: cfg.modalProfile?.baseHz ?? 620,
    }),
    impactTimbre: Object.freeze({
      brightness: cfg.impactTimbre?.brightness ?? brightness,
      hardness: cfg.impactTimbre?.hardness ?? clamp(1 - alpha, 0.08, 0.98),
      decayMs: cfg.impactTimbre?.decayMs ?? Math.round(35 + (1 - alpha) * 140),
      resonantHz: cfg.impactTimbre?.resonantHz ?? (cfg.modalProfile?.baseHz ?? 620),
      family: cfg.impactTimbre?.family ?? 'stone',
    }),
  });
}

export const PBR_ACOUSTIC_MATERIALS = Object.freeze({
  glazed_tile: defineMat({
    name: 'Glazed Ceramic Pool Tile',
    alphaLow: 0.02, alphaMid: 0.025, alphaHigh: 0.035,
    scatter: 0.10, tlLow: 20, tlMid: 56, tlHigh: 112,
    hfCutHz: 10800, brightness: 0.97, metalRing: 0.10,
    modalProfile: { ratios: [1, 1.72, 2.86, 4.15], q: 16, baseHz: 1180 },
    impactTimbre: { brightness: 0.95, hardness: 0.96, decayMs: 65, resonantHz: 1420, family: 'tile' },
  }),
  wet_tile: defineMat({
    name: 'Wet Water-Filmed Ceramic Tile',
    alphaLow: 0.015, alphaMid: 0.02, alphaHigh: 0.028,
    scatter: 0.07, tlLow: 20, tlMid: 58, tlHigh: 116,
    hfCutHz: 11600, brightness: 1.00, metalRing: 0.12,
    modalProfile: { ratios: [1, 1.78, 2.94, 4.30], q: 18, baseHz: 1260 },
    impactTimbre: { brightness: 0.98, hardness: 0.95, decayMs: 72, resonantHz: 1560, family: 'wet_tile' },
  }),
  water_surface: defineMat({
    name: 'Pool / Cavern Water Surface',
    alphaLow: 0.01, alphaMid: 0.015, alphaHigh: 0.025,
    scatter: 0.16, tlLow: 10, tlMid: 34, tlHigh: 88,
    hfCutHz: 11000, brightness: 0.98, metalRing: 0.04,
    modalProfile: { ratios: [1, 1.45, 2.10], q: 6, baseHz: 480 },
    impactTimbre: { brightness: 0.82, hardness: 0.25, decayMs: 140, resonantHz: 520, family: 'water' },
  }),
  concrete_raw: defineMat({
    name: 'Poured Architectural Concrete',
    alphaLow: 0.03, alphaMid: 0.055, alphaHigh: 0.09,
    scatter: 0.28, tlLow: 18, tlMid: 58, tlHigh: 118,
    hfCutHz: 6800, brightness: 0.76, metalRing: 0.04,
    modalProfile: { ratios: [1, 1.54, 2.28], q: 8, baseHz: 420 },
    impactTimbre: { brightness: 0.70, hardness: 0.94, decayMs: 55, resonantHz: 540, family: 'concrete' },
  }),
  concrete_wet: defineMat({
    name: 'Damp Subterranean Concrete',
    alphaLow: 0.022, alphaMid: 0.04, alphaHigh: 0.062,
    scatter: 0.22, tlLow: 19, tlMid: 60, tlHigh: 120,
    hfCutHz: 8200, brightness: 0.85, metalRing: 0.06,
    modalProfile: { ratios: [1, 1.60, 2.40], q: 10, baseHz: 480 },
    impactTimbre: { brightness: 0.78, hardness: 0.92, decayMs: 62, resonantHz: 620, family: 'concrete' },
  }),
  stone_ashlar: defineMat({
    name: 'Cut Limestone / Granite Masonry',
    alphaLow: 0.035, alphaMid: 0.065, alphaHigh: 0.11,
    scatter: 0.36, tlLow: 20, tlMid: 62, tlHigh: 122,
    hfCutHz: 6100, brightness: 0.70, metalRing: 0.03,
    modalProfile: { ratios: [1, 1.48, 2.18], q: 9, baseHz: 390 },
    impactTimbre: { brightness: 0.68, hardness: 0.93, decayMs: 58, resonantHz: 460, family: 'stone' },
  }),
  stone_rough: defineMat({
    name: 'Rough Cavern Bedrock',
    alphaLow: 0.05, alphaMid: 0.095, alphaHigh: 0.16,
    scatter: 0.62, tlLow: 24, tlMid: 68, tlHigh: 130,
    hfCutHz: 4800, brightness: 0.58, metalRing: 0.01,
    modalProfile: { ratios: [1, 1.41, 2.04], q: 6, baseHz: 310 },
    impactTimbre: { brightness: 0.56, hardness: 0.90, decayMs: 50, resonantHz: 360, family: 'stone' },
  }),
  marble_polished: defineMat({
    name: 'Polished Cathedral Marble',
    alphaLow: 0.015, alphaMid: 0.02, alphaHigh: 0.03,
    scatter: 0.09, tlLow: 22, tlMid: 64, tlHigh: 126,
    hfCutHz: 11400, brightness: 0.98, metalRing: 0.11,
    modalProfile: { ratios: [1, 1.66, 2.62, 3.85], q: 15, baseHz: 940 },
    impactTimbre: { brightness: 0.94, hardness: 0.98, decayMs: 74, resonantHz: 1180, family: 'stone' },
  }),
  obsidian_glass: defineMat({
    name: 'Volcanic Obsidian Monolith',
    alphaLow: 0.02, alphaMid: 0.03, alphaHigh: 0.04,
    scatter: 0.11, tlLow: 22, tlMid: 62, tlHigh: 124,
    hfCutHz: 9800, brightness: 0.93, metalRing: 0.16,
    modalProfile: { ratios: [1, 1.84, 3.12, 4.70], q: 22, baseHz: 1320 },
    impactTimbre: { brightness: 0.92, hardness: 0.99, decayMs: 88, resonantHz: 1620, family: 'glass' },
  }),
  crystal_quartz: defineMat({
    name: 'Crystalline Quartz Vault',
    alphaLow: 0.018, alphaMid: 0.022, alphaHigh: 0.032,
    scatter: 0.18, tlLow: 20, tlMid: 58, tlHigh: 118,
    hfCutHz: 12200, brightness: 1.00, metalRing: 0.32,
    modalProfile: { ratios: [1, 1.98, 3.01, 4.48], q: 32, baseHz: 1680 },
    impactTimbre: { brightness: 1.00, hardness: 0.99, decayMs: 145, resonantHz: 2180, family: 'crystal' },
  }),
  brick_unpainted: defineMat({
    name: 'Unpainted Porous Fired Brick',
    alphaLow: 0.04, alphaMid: 0.085, alphaHigh: 0.15,
    scatter: 0.46, tlLow: 17, tlMid: 52, tlHigh: 104,
    hfCutHz: 5100, brightness: 0.61, metalRing: 0.00,
    modalProfile: { ratios: [1, 1.44, 2.12], q: 6, baseHz: 350 },
    impactTimbre: { brightness: 0.58, hardness: 0.86, decayMs: 46, resonantHz: 420, family: 'brick' },
  }),
  plaster_drywall: defineMat({
    name: 'Painted Gypsum Drywall / Plaster',
    alphaLow: 0.18, alphaMid: 0.07, alphaHigh: 0.055,
    scatter: 0.16, tlLow: 12, tlMid: 34, tlHigh: 66,
    hfCutHz: 7400, brightness: 0.78, metalRing: 0.00,
    modalProfile: { ratios: [1, 1.52, 2.22], q: 5, baseHz: 260 },
    impactTimbre: { brightness: 0.52, hardness: 0.62, decayMs: 42, resonantHz: 290, family: 'wood' },
  }),
  steel_plate: defineMat({
    name: 'Heavy Structural Steel Plate',
    alphaLow: 0.06, alphaMid: 0.04, alphaHigh: 0.035,
    scatter: 0.16, tlLow: 24, tlMid: 68, tlHigh: 132,
    hfCutHz: 9400, brightness: 0.91, metalRing: 0.62,
    modalProfile: { ratios: [1, 1.59, 2.14, 2.92, 3.88], q: 28, baseHz: 580 },
    impactTimbre: { brightness: 0.90, hardness: 0.97, decayMs: 185, resonantHz: 740, family: 'metal' },
  }),
  galvanized_duct: defineMat({
    name: 'Galvanized HVAC Sheet Metal Duct',
    alphaLow: 0.14, alphaMid: 0.065, alphaHigh: 0.045,
    scatter: 0.20, tlLow: 10, tlMid: 28, tlHigh: 56,
    hfCutHz: 8800, brightness: 0.86, metalRing: 0.70,
    modalProfile: { ratios: [1, 1.42, 2.08, 2.74, 3.62], q: 26, baseHz: 420 },
    impactTimbre: { brightness: 0.88, hardness: 0.82, decayMs: 165, resonantHz: 510, family: 'metal' },
  }),
  aluminum_grate: defineMat({
    name: 'Perforated Aluminum Catwalk Grate',
    alphaLow: 0.22, alphaMid: 0.18, alphaHigh: 0.12,
    scatter: 0.54, tlLow: 4, tlMid: 10, tlHigh: 18,
    hfCutHz: 8200, brightness: 0.80, metalRing: 0.56,
    modalProfile: { ratios: [1, 1.67, 2.48, 3.55], q: 24, baseHz: 840 },
    impactTimbre: { brightness: 0.89, hardness: 0.88, decayMs: 135, resonantHz: 980, family: 'metal' },
  }),
  copper_pipe: defineMat({
    name: 'Pressurized Copper Plumbing Pipe',
    alphaLow: 0.05, alphaMid: 0.035, alphaHigh: 0.03,
    scatter: 0.14, tlLow: 18, tlMid: 48, tlHigh: 96,
    hfCutHz: 10400, brightness: 0.94, metalRing: 0.76,
    modalProfile: { ratios: [1, 1.76, 2.75, 4.02], q: 36, baseHz: 960 },
    impactTimbre: { brightness: 0.96, hardness: 0.95, decayMs: 210, resonantHz: 1180, family: 'metal' },
  }),
  fiberglass_tube: defineMat({
    name: 'Curved Waterslide Fiberglass Shell',
    alphaLow: 0.12, alphaMid: 0.09, alphaHigh: 0.075,
    scatter: 0.24, tlLow: 9, tlMid: 24, tlHigh: 52,
    hfCutHz: 7600, brightness: 0.80, metalRing: 0.18,
    modalProfile: { ratios: [1, 1.52, 2.18], q: 12, baseHz: 215 },
    impactTimbre: { brightness: 0.64, hardness: 0.74, decayMs: 92, resonantHz: 240, family: 'plastic' },
  }),
  tempered_glass: defineMat({
    name: 'Tempered Atrium Curtain Glass',
    alphaLow: 0.24, alphaMid: 0.06, alphaHigh: 0.035,
    scatter: 0.06, tlLow: 14, tlMid: 38, tlHigh: 78,
    hfCutHz: 10900, brightness: 0.95, metalRing: 0.22,
    modalProfile: { ratios: [1, 1.91, 3.16], q: 24, baseHz: 1120 },
    impactTimbre: { brightness: 0.93, hardness: 0.95, decayMs: 110, resonantHz: 1480, family: 'glass' },
  }),
  ice_glacial: defineMat({
    name: 'Smooth Glacial Ice Wall',
    alphaLow: 0.018, alphaMid: 0.025, alphaHigh: 0.035,
    scatter: 0.14, tlLow: 16, tlMid: 44, tlHigh: 92,
    hfCutHz: 11200, brightness: 0.97, metalRing: 0.20,
    modalProfile: { ratios: [1, 1.82, 2.95, 4.35], q: 20, baseHz: 1380 },
    impactTimbre: { brightness: 0.94, hardness: 0.91, decayMs: 95, resonantHz: 1640, family: 'ice' },
  }),
  snow_packed: defineMat({
    name: 'Deep Porous Snowpack',
    alphaLow: 0.35, alphaMid: 0.72, alphaHigh: 0.92,
    scatter: 0.88, tlLow: 8, tlMid: 24, tlHigh: 64,
    hfCutHz: 1150, brightness: 0.12, metalRing: 0.00,
    modalProfile: { ratios: [1, 1.25, 1.60], q: 2, baseHz: 180 },
    impactTimbre: { brightness: 0.18, hardness: 0.14, decayMs: 42, resonantHz: 220, family: 'snow' },
  }),
  wood_oak: defineMat({
    name: 'Solid Oak Timber / Paneling',
    alphaLow: 0.15, alphaMid: 0.12, alphaHigh: 0.16,
    scatter: 0.48, tlLow: 14, tlMid: 36, tlHigh: 72,
    hfCutHz: 4200, brightness: 0.54, metalRing: 0.00,
    modalProfile: { ratios: [1, 1.56, 2.34], q: 8, baseHz: 320 },
    impactTimbre: { brightness: 0.54, hardness: 0.72, decayMs: 68, resonantHz: 340, family: 'wood' },
  }),
  wood_hollow: defineMat({
    name: 'Hollow Wooden Floor / Planks',
    alphaLow: 0.26, alphaMid: 0.18, alphaHigh: 0.22,
    scatter: 0.52, tlLow: 10, tlMid: 28, tlHigh: 58,
    hfCutHz: 3400, brightness: 0.44, metalRing: 0.00,
    modalProfile: { ratios: [1, 1.48, 2.15], q: 7, baseHz: 210 },
    impactTimbre: { brightness: 0.46, hardness: 0.66, decayMs: 78, resonantHz: 230, family: 'wood' },
  }),
  carpet_plush: defineMat({
    name: 'Heavy Plush Acoustic Carpet',
    alphaLow: 0.22, alphaMid: 0.62, alphaHigh: 0.86,
    scatter: 0.86, tlLow: 8, tlMid: 22, tlHigh: 58,
    hfCutHz: 1280, brightness: 0.15, metalRing: 0.00,
    modalProfile: { ratios: [1, 1.28, 1.65], q: 2, baseHz: 140 },
    impactTimbre: { brightness: 0.16, hardness: 0.18, decayMs: 32, resonantHz: 165, family: 'carpet' },
  }),
  acoustic_foam: defineMat({
    name: 'Studio Wedge Foam / Wool Sanctuary',
    alphaLow: 0.42, alphaMid: 0.86, alphaHigh: 0.96,
    scatter: 0.92, tlLow: 10, tlMid: 30, tlHigh: 72,
    hfCutHz: 960, brightness: 0.08, metalRing: 0.00,
    modalProfile: { ratios: [1, 1.2, 1.5], q: 1.5, baseHz: 120 },
    impactTimbre: { brightness: 0.10, hardness: 0.10, decayMs: 24, resonantHz: 130, family: 'wool' },
  }),
  foliage_canopy: defineMat({
    name: 'Orchard / Forest Leaf Canopy',
    alphaLow: 0.24, alphaMid: 0.56, alphaHigh: 0.78,
    scatter: 0.88, tlLow: 5, tlMid: 14, tlHigh: 32,
    hfCutHz: 1850, brightness: 0.24, metalRing: 0.00,
    modalProfile: { ratios: [1, 1.35, 1.85], q: 2.5, baseHz: 260 },
    impactTimbre: { brightness: 0.30, hardness: 0.16, decayMs: 48, resonantHz: 380, family: 'foliage' },
  }),
  soil_moss: defineMat({
    name: 'Damp Earth, Turf & Cavern Moss',
    alphaLow: 0.28, alphaMid: 0.58, alphaHigh: 0.76,
    scatter: 0.80, tlLow: 16, tlMid: 46, tlHigh: 96,
    hfCutHz: 1950, brightness: 0.24, metalRing: 0.00,
    modalProfile: { ratios: [1, 1.30, 1.72], q: 2.2, baseHz: 170 },
    impactTimbre: { brightness: 0.22, hardness: 0.28, decayMs: 38, resonantHz: 190, family: 'soil' },
  }),
  sand_gravel: defineMat({
    name: 'Loose Cavern Sand & Gravel',
    alphaLow: 0.20, alphaMid: 0.48, alphaHigh: 0.70,
    scatter: 0.84, tlLow: 14, tlMid: 42, tlHigh: 88,
    hfCutHz: 2400, brightness: 0.30, metalRing: 0.00,
    modalProfile: { ratios: [1, 1.38, 1.92], q: 3, baseHz: 310 },
    impactTimbre: { brightness: 0.44, hardness: 0.36, decayMs: 44, resonantHz: 480, family: 'gravel' },
  }),
  basalt_lava: defineMat({
    name: 'Porous Volcanic Basalt',
    alphaLow: 0.06, alphaMid: 0.14, alphaHigh: 0.24,
    scatter: 0.70, tlLow: 22, tlMid: 64, tlHigh: 125,
    hfCutHz: 4100, brightness: 0.48, metalRing: 0.02,
    modalProfile: { ratios: [1, 1.46, 2.09], q: 5.5, baseHz: 280 },
    impactTimbre: { brightness: 0.48, hardness: 0.88, decayMs: 52, resonantHz: 310, family: 'stone' },
  }),
});

export const PBR_MATERIAL_NAMES = Object.freeze(Object.keys(PBR_ACOUSTIC_MATERIALS));

// Legacy/short alias mapping + Dungeon voxel surface IDs (1..55)
const MATERIAL_ALIASES = Object.freeze({
  tile: 'glazed_tile',
  ceramic: 'glazed_tile',
  pool_tile: 'wet_tile',
  water: 'water_surface',
  concrete: 'concrete_raw',
  stone: 'stone_ashlar',
  duskstone: 'stone_rough',
  cavern: 'stone_rough',
  marble: 'marble_polished',
  obsidian: 'obsidian_glass',
  crystal: 'crystal_quartz',
  brick: 'brick_unpainted',
  plaster: 'plaster_drywall',
  drywall: 'plaster_drywall',
  metal: 'steel_plate',
  steel: 'steel_plate',
  duct: 'galvanized_duct',
  grate: 'aluminum_grate',
  copper: 'copper_pipe',
  fiberglass: 'fiberglass_tube',
  slide: 'fiberglass_tube',
  glass: 'tempered_glass',
  ice: 'ice_glacial',
  snow: 'snow_packed',
  wood: 'wood_oak',
  planks: 'wood_hollow',
  carpet: 'carpet_plush',
  wool: 'acoustic_foam',
  foam: 'acoustic_foam',
  foliage: 'foliage_canopy',
  leaves: 'foliage_canopy',
  soil: 'soil_moss',
  dirt: 'soil_moss',
  grass: 'soil_moss',
  moss: 'soil_moss',
  sand: 'sand_gravel',
  gravel: 'sand_gravel',
  basalt: 'basalt_lava',
  lava: 'basalt_lava',
});

export const DUNGEON_PBR_MATERIAL_MAP = Object.freeze({
  1: 'concrete_raw', 2: 'glazed_tile', 3: 'steel_plate', 4: 'stone_ashlar', 5: 'concrete_wet',
  6: 'galvanized_duct', 7: 'water_surface', 8: 'carpet_plush', 9: 'wood_oak', 10: 'ice_glacial',
  11: 'tempered_glass', 12: 'stone_rough', 13: 'fiberglass_tube', 14: 'basalt_lava', 15: 'marble_polished',
  16: 'wet_tile', 17: 'glazed_tile', 18: 'wood_hollow', 19: 'brick_unpainted', 20: 'crystal_quartz',
  21: 'aluminum_grate', 22: 'copper_pipe', 23: 'obsidian_glass', 24: 'steel_plate', 25: 'obsidian_glass',
  26: 'plaster_drywall', 27: 'snow_packed', 28: 'concrete_raw', 29: 'concrete_raw', 30: 'concrete_wet',
  31: 'concrete_raw', 32: 'carpet_plush', 33: 'foliage_canopy', 34: 'soil_moss', 35: 'glazed_tile',
  36: 'obsidian_glass', 37: 'carpet_plush', 38: 'carpet_plush', 39: 'acoustic_foam', 40: 'stone_ashlar',
  41: 'glazed_tile', 42: 'wet_tile', 43: 'foliage_canopy', 44: 'stone_rough', 45: 'brick_unpainted',
  46: 'steel_plate', 47: 'wet_tile', 48: 'concrete_wet', 49: 'obsidian_glass', 50: 'marble_polished',
  51: 'sand_gravel', 52: 'basalt_lava', 53: 'fiberglass_tube', 54: 'tempered_glass', 55: 'crystal_quartz',
});

export function resolvePbrMaterial(idOrKey) {
  if (idOrKey && typeof idOrKey === 'object' && idOrKey.alphaMid != null) return idOrKey;
  if (typeof idOrKey === 'number' && Number.isFinite(idOrKey)) {
    const key = DUNGEON_PBR_MATERIAL_MAP[idOrKey | 0] || 'stone_ashlar';
    return PBR_ACOUSTIC_MATERIALS[key] || PBR_ACOUSTIC_MATERIALS.stone_ashlar;
  }
  if (typeof idOrKey === 'string') {
    const k = idOrKey.trim().toLowerCase();
    if (PBR_ACOUSTIC_MATERIALS[k]) return PBR_ACOUSTIC_MATERIALS[k];
    const aliased = MATERIAL_ALIASES[k];
    if (aliased && PBR_ACOUSTIC_MATERIALS[aliased]) return PBR_ACOUSTIC_MATERIALS[aliased];
  }
  return PBR_ACOUSTIC_MATERIALS.stone_ashlar;
}

// ============================================================================
// 3. True Room Eigenmode & Eyring/Sabine 3-Band RT60 Solver
// ============================================================================
/**
 * Solve physical 3-band room acoustics from 3D dimensions, per-wall/ray-traced PBR materials,
 * air temperature/humidity, water coverage, and open-sky exposure.
 */
export function solveRoomAcoustics(spec = {}) {
  const s = spec && typeof spec === 'object' ? spec : {};
  const tempC = clamp(Number(s.temperatureC ?? 20), -30, 80);
  const humidity = clamp(Number(s.humidity ?? 0.52), 0.05, 1.0);
  const c = 331.3 + 0.606 * tempC;

  // Derive 3D dimensions either from explicit dims/width/height/depth OR from ray-traced probe
  const probe = s.probe || (Array.isArray(s.walls) || s.free != null || s.absorb != null ? s : null);
  let W, H, D;
  if (Array.isArray(s.dims) && s.dims.length >= 3) {
    W = clamp(Number(s.dims[0]) || 10, 1.2, 160);
    H = clamp(Number(s.dims[1]) || 4.5, 1.6, 120);
    D = clamp(Number(s.dims[2]) || 10, 1.2, 160);
  } else if (s.width != null || s.height != null || s.depth != null) {
    W = clamp(Number(s.width ?? 12), 1.2, 160);
    H = clamp(Number(s.height ?? 5), 1.6, 120);
    D = clamp(Number(s.depth ?? W), 1.2, 160);
  } else if (probe && Array.isArray(probe.walls) && probe.walls.length >= 4) {
    let xMin = 0, xMax = 0, yMin = 0, yMax = 0, zMin = 0, zMax = 0;
    for (let i = 0; i < probe.walls.length; i++) {
      const w = probe.walls[i];
      const dist = clamp(Number(w[0]) || 0, 0.4, 80);
      const dx = Number(w[2]) || 0, dy = Number(w[3]) || 0, dz = Number(w[4]) || 0;
      const px = dx * dist, py = dy * dist, pz = dz * dist;
      if (px < xMin) xMin = px; if (px > xMax) xMax = px;
      if (py < yMin) yMin = py; if (py > yMax) yMax = py;
      if (pz < zMin) zMin = pz; if (pz > zMax) zMax = pz;
    }
    const baseSpan = clamp((Number(probe.free) || 7) * 1.85, 3, 120);
    W = clamp(xMax - xMin > 1.2 ? xMax - xMin : baseSpan, 1.5, 160);
    H = clamp(yMax - yMin > 1.5 ? yMax - yMin : Math.max(3.2, baseSpan * 0.48), 1.8, 120);
    D = clamp(zMax - zMin > 1.2 ? zMax - zMin : baseSpan, 1.5, 160);
  } else {
    const free = clamp(Number(probe?.free ?? s.roomSize ?? 8), 1.5, 80);
    const span = clamp(free * 1.8, 2.5, 120);
    W = span;
    H = clamp(span * 0.45, 2.4, 60);
    D = span * 1.12;
  }

  const volume = W * H * D;
  const areaFloor = W * D;
  const areaCeil = W * D;
  const areaLR = H * D;
  const areaFB = W * H;
  const surfaceArea = 2 * (areaFloor + areaLR + areaFB);
  const meanFreePath = (4 * volume) / Math.max(1e-3, surfaceArea);

  const open = clamp(Number(s.open ?? probe?.open ?? 0), 0, 1);
  const enclosure = clamp(Number(s.enclosure ?? probe?.enclosure ?? (1 - open * 0.85)), 0, 1);
  const waterCoverage = clamp(Number(s.waterCoverage ?? s.water ?? 0), 0, 1);
  const submerged = clamp(Number(s.submerged ?? 0), 0, 1);
  const deep = clamp(Number(s.deep ?? 0), 0, 1.5);

  // Accumulate area-weighted 3-band absorption, scattering & modal properties
  let aLow = 0, aMid = 0, aHigh = 0;
  let scatterSum = 0, metalSum = 0, brightSum = 0, hfCutSum = 0;
  let totalWeight = 0;

  const addMat = (matOrKey, weight) => {
    if (weight <= 0) return;
    const m = resolvePbrMaterial(matOrKey);
    aLow += m.alphaLow * weight;
    aMid += m.alphaMid * weight;
    aHigh += m.alphaHigh * weight;
    scatterSum += m.scatter * weight;
    metalSum += m.metalRing * weight;
    brightSum += m.brightness * weight;
    hfCutSum += m.hfCutHz * weight;
    totalWeight += weight;
  };

  if (Array.isArray(s.materialMix) && s.materialMix.length) {
    for (const item of s.materialMix) {
      addMat(item.material ?? item.key ?? item[0], Number(item.weight ?? item[1] ?? 1));
    }
  } else if (s.materials && typeof s.materials === 'object') {
    const def = s.material || 'stone_ashlar';
    addMat(s.materials.floor ?? def, areaFloor * (1 - waterCoverage));
    if (waterCoverage > 0) addMat('water_surface', areaFloor * waterCoverage);
    addMat(s.materials.ceiling ?? def, areaCeil * (1 - open));
    addMat(s.materials.left ?? s.materials.walls ?? def, areaLR);
    addMat(s.materials.right ?? s.materials.walls ?? def, areaLR);
    addMat(s.materials.front ?? s.materials.walls ?? def, areaFB);
    addMat(s.materials.back ?? s.materials.walls ?? def, areaFB);
  } else if (probe && Array.isArray(probe.walls) && probe.walls.length) {
    let anyMat = false;
    for (let i = 0; i < probe.walls.length; i++) {
      const w = probe.walls[i];
      if (w[5] != null) {
        addMat(w[5], 1);
        anyMat = true;
      } else if (w[1] != null) {
        const a = clamp(Number(w[1]), 0.015, 0.96);
        aLow += a * 0.72;
        aMid += a;
        aHigh += clamp(a * 1.25, 0.02, 0.98);
        scatterSum += clamp(0.15 + a * 0.85, 0.08, 0.92);
        brightSum += 1 - a;
        hfCutSum += clamp(1050 + 9800 * Math.pow(1 - a, 1.4), 950, 11800);
        totalWeight += 1;
      }
    }
    if (!anyMat && totalWeight === 0) addMat(s.material || 'stone_ashlar', 1);
    if (waterCoverage > 0) addMat('water_surface', totalWeight * 0.25 * waterCoverage);
  } else if (s.material != null) {
    addMat(s.material, 1 - waterCoverage * 0.28);
    if (waterCoverage > 0) addMat('water_surface', waterCoverage * 0.28);
  } else if (probe && probe.absorb != null) {
    const a = clamp(Number(probe.absorb), 0.02, 0.95);
    aLow = a * 0.72; aMid = a; aHigh = clamp(a * 1.25, 0.02, 0.98);
    scatterSum = clamp(0.15 + a * 0.85, 0.1, 0.92);
    brightSum = 1 - a;
    hfCutSum = clamp(1050 + 9800 * Math.pow(1 - a, 1.4), 950, 11800);
    totalWeight = 1;
  } else {
    addMat('stone_ashlar', 1);
  }

  let alphaLow = totalWeight > 0 ? aLow / totalWeight : 0.06;
  let alphaMid = totalWeight > 0 ? aMid / totalWeight : 0.08;
  let alphaHigh = totalWeight > 0 ? aHigh / totalWeight : 0.12;
  const scatter = clamp(totalWeight > 0 ? scatterSum / totalWeight : 0.35, 0.05, 0.98);
  const metalRing = clamp(totalWeight > 0 ? metalSum / totalWeight : 0, 0, 1);
  const brightness = clamp(totalWeight > 0 ? brightSum / totalWeight : 0.7, 0.05, 1);
  const hfCutHz = clamp(totalWeight > 0 ? hfCutSum / totalWeight : 6200, 850, 12800);

  // Accelerate Eyring/Sabine 3-band RT60, air absorption, critical distance, Schroeder & wetMix in Pure Blood 0.0.26 WASM!
  const dsp = getBloodDspSync();
  const bloodSolved = dsp
    ? dsp.solveRoomAcoustics(W, H, D, alphaLow, alphaMid, alphaHigh, scatter, open, enclosure, submerged, deep, tempC, humidity)
    : null;

  let rt60Low, rt60Mid, rt60High, sabineRt60Mid, criticalDistance, schroederFreqHz, flutterRisk, predelaySec, wetMix;
  if (bloodSolved) {
    alphaLow = bloodSolved.alphaLow;
    alphaMid = bloodSolved.alphaMid;
    alphaHigh = bloodSolved.alphaHigh;
    rt60Low = bloodSolved.rt60Low;
    rt60Mid = bloodSolved.rt60Mid;
    rt60High = bloodSolved.rt60High;
    sabineRt60Mid = bloodSolved.sabineRt60Mid;
    criticalDistance = Number(bloodSolved.criticalDistance.toFixed(3));
    schroederFreqHz = Number(bloodSolved.schroederFreqHz.toFixed(1));
    flutterRisk = bloodSolved.flutterRisk;
    predelaySec = bloodSolved.predelaySec;
    wetMix = bloodSolved.wetMix;
  } else {
    // Open-sky & unenclosed openings act as near-perfect acoustic absorbers (energy escapes!)
    const escapeFrac = clamp(Math.max(open * 0.72, (1 - enclosure) * 0.85), 0, 0.96);
    alphaLow = clamp(alphaLow * (1 - escapeFrac) + 0.985 * escapeFrac, 0.012, 0.992);
    alphaMid = clamp(alphaMid * (1 - escapeFrac) + 0.99 * escapeFrac, 0.015, 0.995);
    alphaHigh = clamp(alphaHigh * (1 - escapeFrac) + 0.995 * escapeFrac, 0.02, 0.996);

    const dryFactor = 1.32 - 0.58 * humidity;
    const mLow = 0.00018 * dryFactor;
    const mMid = 0.0014 * dryFactor;
    const mHigh = 0.0092 * dryFactor;

    const eyring = (alpha, mAir) => {
      const denom = -surfaceArea * Math.log(1 - clamp(alpha, 0.008, 0.996)) + 4 * mAir * volume;
      return clamp((0.161 * volume) / Math.max(0.08, denom), 0.08, 12.0);
    };

    const deepMul = 1 + deep * 0.55;
    const openScale = 1 - open * 0.68;
    rt60Low = clamp(eyring(alphaLow, mLow) * deepMul * openScale, 0.09, 12.0);
    rt60Mid = clamp(eyring(alphaMid, mMid) * deepMul * openScale, 0.08, 10.5);
    rt60High = clamp(eyring(alphaHigh, mHigh) * deepMul * openScale * (submerged > 0 ? (1 - 0.65 * submerged) : 1), 0.06, 8.5);
    sabineRt60Mid = clamp((0.161 * volume) / Math.max(0.08, surfaceArea * alphaMid + 4 * mMid * volume), 0.08, 14.0);

    criticalDistance = Number((0.057 * Math.sqrt(volume / Math.max(0.08, rt60Mid))).toFixed(3));
    schroederFreqHz = Number((2000 * Math.sqrt(rt60Mid / Math.max(1, volume))).toFixed(1));

    const aspectRatio = Math.max(W, D) / Math.max(1.2, Math.min(W, D));
    flutterRisk = clamp(
      (1 - scatter) * (1 - alphaMid) * (1 - alphaHigh) * enclosure * (1 - open) * (0.72 + 0.28 * clamp((aspectRatio - 1) / 3, 0, 1)),
      0,
      1
    );

    predelaySec = clamp((meanFreePath / c) * 0.78, 0.004, 0.095);
    const refl = clamp(1 - alphaMid, 0.02, 0.99);
    const rtCurve = clamp(0.40 + Math.sqrt(rt60Mid) * 0.21, 0.45, 0.94);
    const enclosedWet = Math.pow(enclosure, 1.15) * (0.27 + 0.53 * Math.pow(refl, 2.40)) * rtCurve;
    const openFloor = 0.09 + 0.03 * refl;
    wetMix = clamp(enclosedWet * (1 - open * 0.86) + openFloor * open, 0.08, 0.82);
  }

  // Dominant axial (1,0,0), (0,1,0), (0,0,1), (2,0,0), (0,2,0), (0,0,2) + lowest tangential eigenmodes
  const modeCandidates = [
    { nx: 1, ny: 0, nz: 0, kind: 'axial', axis: 'width' },
    { nx: 0, ny: 1, nz: 0, kind: 'axial', axis: 'height' },
    { nx: 0, ny: 0, nz: 1, kind: 'axial', axis: 'depth' },
    { nx: 2, ny: 0, nz: 0, kind: 'axial', axis: 'width' },
    { nx: 0, ny: 2, nz: 0, kind: 'axial', axis: 'height' },
    { nx: 0, ny: 0, nz: 2, kind: 'axial', axis: 'depth' },
    { nx: 1, ny: 1, nz: 0, kind: 'tangential', axis: 'width-height' },
    { nx: 1, ny: 0, nz: 1, kind: 'tangential', axis: 'width-depth' },
    { nx: 0, ny: 1, nz: 1, kind: 'tangential', axis: 'height-depth' },
  ];
  const modalBw = 2.2 / Math.max(0.15, rt60Low);
  const eigenmodes = modeCandidates.map(m => {
    const freqHz = (c / 2) * Math.sqrt((m.nx / W) ** 2 + (m.ny / H) ** 2 + (m.nz / D) ** 2);
    const weight = (m.kind === 'axial' ? 1.0 : 0.55) * (1 - alphaLow * 0.7) * (1 - open * 0.8);
    return {
      ...m,
      freqHz: Number(freqHz.toFixed(2)),
      bandwidthHz: Number(modalBw.toFixed(2)),
      q: Number(clamp(freqHz / Math.max(0.5, modalBw), 1.5, 42).toFixed(2)),
      weight: Number(clamp(weight, 0.02, 1).toFixed(3)),
    };
  }).sort((a, b) => a.freqHz - b.freqHz);

  return {
    dims: [Number(W.toFixed(2)), Number(H.toFixed(2)), Number(D.toFixed(2))],
    volume: Number(volume.toFixed(2)),
    surfaceArea: Number(surfaceArea.toFixed(2)),
    meanFreePath: Number(meanFreePath.toFixed(3)),
    speedOfSound: Number(c.toFixed(2)),
    enclosure,
    open,
    waterCoverage,
    submerged,
    alphaLow: Number(alphaLow.toFixed(4)),
    alphaMid: Number(alphaMid.toFixed(4)),
    alphaHigh: Number(alphaHigh.toFixed(4)),
    alpha: Number((alphaLow * 0.25 + alphaMid * 0.45 + alphaHigh * 0.30).toFixed(4)),
    scatter: Number(scatter.toFixed(3)),
    metalRing: Number(metalRing.toFixed(3)),
    brightness: Number(brightness.toFixed(3)),
    hfCutHz: Math.round(hfCutHz),
    rt60Low: Number(rt60Low.toFixed(3)),
    rt60Mid: Number(rt60Mid.toFixed(3)),
    rt60High: Number(rt60High.toFixed(3)),
    sabineRt60Mid: Number(sabineRt60Mid.toFixed(3)),
    criticalDistance,
    schroederFreqHz,
    eigenmodes,
    flutterRisk: Number(flutterRisk.toFixed(3)),
    predelaySec: Number(predelaySec.toFixed(4)),
    wetMix: Number(wetMix.toFixed(3)),
    bloodWasm: Boolean(bloodSolved),
  };
}

// ============================================================================
// 4. Image-Source Early Reflections & Procedural Stereo PBR Convolution IR
// ============================================================================
function rightXZ(spec) {
  const right = spec?.right ?? spec?.probe?.right;
  const x = Number(right?.[0]), z = Number(right?.length >= 3 ? right[2] : right?.[1]);
  const len = Math.hypot(x, z);
  return Number.isFinite(len) && len > 0 ? [x / len, z / len] : [1, 0];
}

// Use the most nearly normal ray on each face. A missing return is an opening,
// so never invent an opposite wall just from a single ray or a mean free path.
function chamberPairs(spec, ac) {
  const walls = (spec.probe ?? spec).walls;
  const faces = ['left', 'right', 'floor', 'ceiling', 'front', 'back'];
  const mats = spec.materials ?? {};
  const pairs = [];
  for (let axis = 0; axis < 3; axis++) {
    let span = ac.dims[axis], a, b;
    if (Array.isArray(walls) && walls.length) {
      const hits = [null, null];
      for (const w of walls) {
        const component = Number(w[axis + 2]);
        const alignment = Math.abs(component);
        const side = component > 0 ? 1 : 0;
        if (!(alignment >= 0.75 && alignment <= 1 && w[0] > 0) || alignment <= (hits[side]?.alignment ?? 0)) continue;
        const alpha = clamp(Number(w[1] ?? ac.alphaMid), 0.015, 0.99);
        const mat = w[5] != null ? resolvePbrMaterial(w[5]) : {
          alphaLow: alpha * 0.72, alphaMid: alpha, alphaHigh: Math.min(1, alpha * 1.25),
          scatter: Math.min(1, 0.15 + 0.85 * alpha),
        };
        hits[side] = { alignment, dist: w[0] * alignment, mat };
      }
      if (!hits[0] || !hits[1]) continue;
      span = clamp(hits[0].dist + hits[1].dist, 1.2, 160);
      a = hits[0].mat;
      b = hits[1].mat;
    } else {
      const fallback = (axis !== 1 ? mats.walls : null) ?? spec.material ?? (spec.materials ? 'stone_ashlar' : ac);
      a = resolvePbrMaterial(axis === 1 && ac.waterCoverage > 0.5 ? 'water_surface' : mats[faces[2 * axis]] ?? fallback);
      b = resolvePbrMaterial(mats[faces[2 * axis + 1]] ?? fallback);
    }
    pairs.push({ axis, span, a, b });
  }
  return pairs;
}

/**
 * Specular slapback and flutter between opposing faces. Each round trip travels
 * 2L metres. Keep the pressure loss separate from the spectral colour used by
 * the stereo IR renderer. No additional DelayNodes or feedback loops.
 */
export function computeChamberEchoTaps(spec = {}, solved = null, maxTaps = 6, forceJs = false) {
  const ac = solved ?? solveRoomAcoustics(spec);
  const confinement = ac.enclosure * (1 - ac.open);
  if (confinement < 0.05 || maxTaps <= 0) return [];
  const pairs = chamberPairs(spec ?? {}, ac);
  const [rx, rz] = rightXZ(spec);
  const panByAxis = [0.64 * rx, 0, 0.64 * rz];
  const echoGain = forceJs ? chamberEchoGainJs : getBloodDspSync()?.chamberEchoGain ?? chamberEchoGainJs;
  const taps = [];
  for (let lap = 1; lap <= 4 && taps.length < maxTaps; lap++) {
    const returns = [];
    for (const { axis, span, a, b } of pairs) {
      const distM = 2 * span * lap;
      const delaySec = distM / ac.speedOfSound;
      const sa = clamp(a.scatter ?? ac.scatter), sb = clamp(b.scatter ?? ac.scatter);
      const reflect = band => ((1 - clamp(a[band] ?? ac[band])) * (1 - clamp(b[band] ?? ac[band]))) ** (lap / 2);
      const reflMid = reflect('alphaMid');
      const pressure = echoGain(span, a.alphaMid, b.alphaMid, sa, sb, lap);
      const gain = confinement ** lap * pressure;
      if (gain < 0.002 || delaySec > ac.rt60Mid) continue;
      const pan = panByAxis[axis] * (lap % 2 ? 1 : -1);
      returns.push({
        kind: lap === 1 ? 'slapback' : 'flutter',
        axis: ['width', 'height', 'depth'][axis], order: 2 * lap, lap,
        delaySec, distM, pan, itdSec: -pan * 0.00032, gain,
        reflLow: reflect('alphaLow'), reflMid,
        reflHigh: reflect('alphaHigh') * Math.exp(-distM / 32),
        metalRing: ((a.metalRing ?? 0) + (b.metalRing ?? 0)) * 0.5,
      });
    }
    if (!returns.length) break;
    // Reserve a first return per axis before taking the strongest repeats.
    returns.sort((x, y) => y.gain - x.gain);
    taps.push(...returns.slice(0, maxTaps - taps.length));
  }
  return taps.sort((a, b) => a.delaySec - b.delaySec);
}

/** First-order wall and second-order corner reflections. */
export function computeImageSourceReflections(spec = {}, solved = null, maxTaps = 16) {
  const s = spec && typeof spec === 'object' ? spec : {};
  const ac = solved || solveRoomAcoustics(s);
  const c = ac.speedOfSound || SPEED_OF_SOUND_20C;
  const taps = [];
  const probe = s.probe || (Array.isArray(s.walls) ? s : null);
  const [nx, nz] = rightXZ(s);

  if (probe && Array.isArray(probe.walls) && probe.walls.length) {
    for (let i = 0; i < probe.walls.length && taps.length < maxTaps; i++) {
      const w = probe.walls[i];
      const d = Number(w[0]) || 0;
      if (d < 0.55) continue;
      const mat = w[5] != null ? resolvePbrMaterial(w[5]) : null;
      const alphaLow = mat ? mat.alphaLow : clamp(Number(w[1] ?? ac.alphaLow) * 0.72, 0.015, 0.95);
      const alphaMid = mat ? mat.alphaMid : clamp(Number(w[1] ?? ac.alphaMid), 0.015, 0.95);
      const alphaHigh = mat ? mat.alphaHigh : clamp(Number(w[1] ?? ac.alphaHigh) * 1.2, 0.02, 0.98);
      const pathM = 2 * d;
      const delaySec = pathM / c;
      if (delaySec > 0.28) continue;
      const dx = Number(w[2]) || 0, dz = Number(w[4]) || 0;
      const pan = clamp((dx * nx + dz * nz) * 0.92, -0.94, 0.94);
      const refl = Math.sqrt(Math.max(0.01, 1 - alphaMid));
      const gain = (refl * ac.enclosure * (1 - 0.65 * ac.open)) / (1 + pathM * 0.22);
      taps.push({
        order: 1,
        delaySec,
        distM: pathM,
        pan,
        itdSec: -pan * 0.00032,
        gain,
        reflLow: Math.sqrt(Math.max(0.01, 1 - alphaLow)),
        reflMid: refl,
        reflHigh: Math.sqrt(Math.max(0.01, 1 - alphaHigh)) * Math.exp(-pathM / 32),
        metalRing: mat ? mat.metalRing : ac.metalRing,
      });
    }
  } else {
    const [W, H, D] = ac.dims;
    const mats = s.materials || {};
    const def = s.material || 'stone_ashlar';
    const mFloor = resolvePbrMaterial(ac.waterCoverage > 0.5 ? 'water_surface' : (mats.floor ?? def));
    const mCeil = resolvePbrMaterial(mats.ceiling ?? def);
    const mLeft = resolvePbrMaterial(mats.left ?? mats.walls ?? def);
    const mRight = resolvePbrMaterial(mats.right ?? mats.walls ?? def);
    const mFront = resolvePbrMaterial(mats.front ?? mats.walls ?? def);
    const mBack = resolvePbrMaterial(mats.back ?? mats.walls ?? def);

    // Slightly off-center listener inside the room so left/right reflections decorrelate naturally
    const lx = W * 0.43, ly = Math.min(H * 0.38, 1.75), lz = D * 0.46;
    const firstOrder = [
      { dist: 2 * lx, pan: -0.82 * nx, mat: mLeft, open: 0 },
      { dist: 2 * (W - lx), pan: 0.82 * nx, mat: mRight, open: 0 },
      { dist: 2 * ly, pan: 0.0, mat: mFloor, open: 0 },
      { dist: 2 * (H - ly), pan: 0.0, mat: mCeil, open: ac.open },
      { dist: 2 * lz, pan: -0.82 * nz, mat: mFront, open: 0 },
      { dist: 2 * (D - lz), pan: 0.82 * nz, mat: mBack, open: 0 },
    ];
    for (const f of firstOrder) {
      if (taps.length >= maxTaps) break;
      if (f.open > 0.85) continue;
      const delaySec = f.dist / c;
      if (delaySec > 0.28) continue;
      const keep = 1 - f.open * 0.88;
      taps.push({
        order: 1,
        delaySec,
        distM: f.dist,
        pan: f.pan,
        itdSec: -f.pan * 0.00032,
        gain: (keep * Math.sqrt(Math.max(0.01, 1 - f.mat.alphaMid))) / (1 + f.dist * 0.20),
        reflLow: Math.sqrt(Math.max(0.01, 1 - f.mat.alphaLow)) * keep,
        reflMid: Math.sqrt(Math.max(0.01, 1 - f.mat.alphaMid)) * keep,
        reflHigh: Math.sqrt(Math.max(0.01, 1 - f.mat.alphaHigh)) * keep * Math.exp(-f.dist / 32),
        metalRing: f.mat.metalRing,
      });
    }
    // 2nd-order corner reflections for genuine room dimensionality
    const corners = [
      { x: -lx, z: -lz, m1: mLeft, m2: mFront },
      { x: W - lx, z: -lz, m1: mRight, m2: mFront },
      { x: -lx, z: D - lz, m1: mLeft, m2: mBack },
      { x: W - lx, z: D - lz, m1: mRight, m2: mBack },
      { x: -lx, z: 0, y: H - ly, m1: mLeft, m2: mCeil, open: ac.open },
      { x: W - lx, z: 0, y: H - ly, m1: mRight, m2: mCeil, open: ac.open },
    ];
    for (const co of corners) {
      if (taps.length >= maxTaps) break;
      const keep = 1 - (co.open || 0) * 0.88;
      if (keep < 0.15) continue;
      const distM = 2 * Math.hypot(co.x, co.z, co.y ?? 0);
      const delaySec = distM / c;
      if (delaySec > 0.34) continue;
      const rLow = Math.sqrt(Math.max(0.01, (1 - co.m1.alphaLow) * (1 - co.m2.alphaLow))) * keep;
      const rMid = Math.sqrt(Math.max(0.01, (1 - co.m1.alphaMid) * (1 - co.m2.alphaMid))) * keep;
      const rHigh = Math.sqrt(Math.max(0.01, (1 - co.m1.alphaHigh) * (1 - co.m2.alphaHigh))) * keep * Math.exp(-distM / 30);
      const pan = 0.82 * (co.x * nx + co.z * nz) / (distM / 2);
      taps.push({
        order: 2,
        delaySec,
        distM,
        pan,
        itdSec: -pan * 0.00032,
        gain: (rMid * 0.72) / (1 + distM * 0.22),
        reflLow: rLow,
        reflMid: rMid,
        reflHigh: rHigh,
        metalRing: 0.5 * (co.m1.metalRing + co.m2.metalRing),
      });
    }
  }
  return taps.sort((a, b) => a.delaySec - b.delaySec);
}

/**
 * Synthesize a physically simulated stereo PBR convolution Impulse Response.
 * Combines:
 *   - Image-source early reflections with per-wall 3-band absorption & ITD panning
 *   - 3-band frequency-dependent velvet-noise late diffuse tail matching solved Eyring RT60s
 *   - Subtle axial eigenmode room-body warmth & metallic/tiled flutter in hard specular chambers
 *   - Compact / 2019 iPad budget mode (caps duration and total reflections)
 *
 * @returns {{ channels: [Float32Array, Float32Array], sampleRate: number, acoustics: object, taps: object[], durationSec: number }}
 */
export function synthesizePbrImpulseResponse(spec = {}, opts = {}) {
  const compact = Boolean(opts.compact);
  const sampleRate = clamp(Number(opts.sampleRate || (compact ? 24000 : 48000)), 8000, 192000);
  const acoustics = solveRoomAcoustics(spec);
  const maxDur = clamp(Number(opts.maxDurationSec ?? (compact ? 2.4 : 4.5)), 0.25, compact ? 2.4 : 8.0);
  const maxRt = Math.max(acoustics.rt60Low, acoustics.rt60Mid, acoustics.rt60High);
  const durationSec = clamp(Math.max(0.22, maxRt * 1.12), 0.22, maxDur);
  const n = Math.max(256, Math.floor(durationSec * sampleRate));
  const echoes = computeChamberEchoTaps(spec, acoustics, compact ? 4 : 6, opts.forceJs)
    .filter(t => t.delaySec < durationSec);
  const taps = computeImageSourceReflections(spec, acoustics, (compact ? 10 : 16) - echoes.length)
    .concat(echoes).sort((a, b) => a.delaySec - b.delaySec);

  // Dominant low-frequency eigenmode resonators (top 3 axial modes) for physical room body
  const axialModes = acoustics.eigenmodes
    .filter(m => m.kind === 'axial' && m.freqHz >= 28 && m.freqHz <= 280)
    .slice(0, 3);
  const minDim = Math.min(acoustics.dims[0], acoustics.dims[1], acoustics.dims[2]);

  // Fast-path: synthesize full 3-band Schroeder-diffused stereo PBR IR directly in Pure Blood 0.0.26 WASM!
  const dsp = getBloodDspSync();
  // The Blood renderer accepts 12–96 kHz and up to 384,000 samples.
  // Outside that envelope synthesize at the requested rate in JS.
  if (dsp && !opts.forceJs && sampleRate >= 12000 && sampleRate <= 96000 && n <= 384000) {
    const params16 = [
      sampleRate,
      acoustics.rt60Low,
      acoustics.rt60Mid,
      acoustics.rt60High,
      acoustics.alphaMid,
      acoustics.alphaHigh,
      acoustics.scatter,
      acoustics.enclosure,
      acoustics.open,
      acoustics.predelaySec,
      acoustics.meanFreePath,
      minDim,
      acoustics.speedOfSound,
      acoustics.flutterRisk,
      acoustics.metalRing,
      acoustics.wetMix,
    ];
    const channels = dsp.synthPbrIr(params16, taps, axialModes, n, opts.seed ?? 0x50425236);
    if (channels) {
      return {
        channels,
        sampleRate,
        acoustics,
        taps,
        durationSec: channels[0].length / sampleRate,
        bloodWasm: true,
      };
    }
  }

  // Seamless JS fallback when Blood WASM has not finished loading yet
  const earlyL = new Float32Array(n);
  const earlyR = new Float32Array(n);
  const lateL = new Float32Array(n);
  const lateR = new Float32Array(n);
  const rng = makeRng(opts.seed ?? 0x50425236);

  // 1) Render 3-band frequency-dependent velvet-noise late diffuse tail
  const aLowLP = 1 - Math.exp((-TAU * 360) / sampleRate);
  const aHighLP = 1 - Math.exp((-TAU * 2800) / sampleRate);
  const kLow = -6.907755 / Math.max(0.08, acoustics.rt60Low);
  const kMid = -6.907755 / Math.max(0.08, acoustics.rt60Mid);
  const kHigh = -6.907755 / Math.max(0.06, acoustics.rt60High);

  const preSamples = Math.min(n - 64, Math.floor(acoustics.predelaySec * sampleRate));
  const onsetTau = Math.max(0.008, (0.016 + 0.048 * (1 - acoustics.scatter)) * clamp(acoustics.meanFreePath / 6, 0.4, 2.2));
  const gridStep = Math.max(4, Math.floor(sampleRate / (1900 + 700 * acoustics.scatter)));
  const lateScale = clamp(0.68 + 0.32 * acoustics.enclosure, 0.25, 1.0) * (1 - acoustics.open * 0.72);
  const modeGain = clamp((1 - acoustics.scatter * 0.7) * (1 - acoustics.open * 0.85) * 0.15, 0, 0.18);
  const flutterStep = Math.max(32, Math.floor(((2 * minDim) / acoustics.speedOfSound) * sampleRate));
  const flutterAmt = acoustics.flutterRisk * 0.28;

  // Metallic / ceramic micro-sheen resonators (only active for steel, duct, crystal, glazed tile)
  const ringGain = acoustics.metalRing > 0.06 ? clamp(acoustics.metalRing * 0.22, 0, 0.20) : 0;

  for (let ch = 0; ch < 2; ch++) {
    const out = ch === 0 ? lateL : lateR;
    // 2-pole cascaded crossover (12 dB/oct) for crisp 3-band frequency-dependent RT60 separation
    let lpLo1 = 0, lpLo2 = 0, lpHi1 = 0, lpHi2 = 0;
    let nextImpulse = preSamples + ((rng() * gridStep) | 0);
    const mStates = axialModes.map(m => {
      const w = (TAU * m.freqHz) / sampleRate;
      const rad = Math.exp((-Math.PI * Math.max(1.5, m.bandwidthHz)) / sampleRate);
      // Unity-peak-gain 2-pole resonator input normalization: (1 - rad) * sin(w)
      const inGain = (1 - rad) * Math.max(0.01, Math.sin(w)) * 1.4;
      return { c1: 2 * rad * Math.cos(w), r2: rad * rad, inGain, y1: 0, y2: 0, w: m.weight };
    });
    const ringFreqs = ch === 0 ? [1180, 2140] : [1265, 2290];
    const rStates = ringGain > 0 ? ringFreqs.map(f => {
      const w = (TAU * f) / sampleRate;
      const rad = Math.exp((-TAU * (18 + 40 * acoustics.alphaHigh)) / sampleRate);
      const inGain = (1 - rad) * Math.sin(w) * 1.6;
      return { c1: 2 * rad * Math.cos(w), r2: rad * rad, inGain, y1: 0, y2: 0 };
    }) : [];

    for (let i = preSamples; i < n; i++) {
      let exc = 0;
      if (i >= nextImpulse) {
        exc = rng() < 0.5 ? 1.0 : -1.0;
        nextImpulse = i + Math.max(2, Math.floor(gridStep * (0.45 + rng() * 1.1)));
      }
      exc += (rng() * 2 - 1) * 0.14;

      lpLo1 += (exc - lpLo1) * aLowLP;
      lpLo2 += (lpLo1 - lpLo2) * aLowLP;
      lpHi1 += (exc - lpHi1) * aHighLP;
      lpHi2 += (lpHi1 - lpHi2) * aHighLP;
      const bandLow = lpLo2;
      const bandMid = lpHi2 - lpLo2;
      const bandHigh = exc - lpHi2;

      const tRel = (i - preSamples) / sampleRate;
      const onset = 1 - Math.exp(-tRel / onsetTau);
      const envLow = Math.exp(kLow * tRel);
      const envMid = Math.exp(kMid * tRel);
      const envHigh = Math.exp(kHigh * tRel);

      const flutter = flutterAmt > 0.02
        ? 1 + flutterAmt * Math.exp(-tRel * 4.2) * Math.cos((TAU * (i - preSamples)) / flutterStep + ch * 0.55)
        : 1;

      // Weight high band by physical surface brightness so glazed tile/steel sparkle and carpet stays warm & dark
      const hiWeight = clamp(0.18 + 0.92 * Math.pow(1 - acoustics.alphaHigh, 1.35), 0.12, 1.10);
      const midWeight = clamp(0.32 + 0.72 * Math.pow(1 - acoustics.alphaMid, 1.1), 0.25, 1.05);
      let sample = (bandLow * envLow * 0.92 + bandMid * envMid * midWeight + bandHigh * envHigh * hiWeight) * onset * lateScale * flutter;

      if (modeGain > 0.005 && mStates.length) {
        let mSum = 0;
        for (let k = 0; k < mStates.length; k++) {
          const ms = mStates[k];
          const y = bandLow * envLow * ms.inGain + ms.c1 * ms.y1 - ms.r2 * ms.y2;
          ms.y2 = ms.y1; ms.y1 = y;
          mSum += y * ms.w;
        }
        sample += mSum * modeGain * 0.35;
      }

      if (rStates.length) {
        let rSum = 0;
        for (let k = 0; k < rStates.length; k++) {
          const rs = rStates[k];
          const y = bandMid * envMid * rs.inGain + rs.c1 * rs.y1 - rs.r2 * rs.y2;
          rs.y2 = rs.y1; rs.y1 = y;
          rSum += y;
        }
        sample += rSum * ringGain * 0.45;
      }

      out[i] = sample;
    }
  }

  // 2) Stamp image-source early reflections with per-wall 3-band filtering, ITD & equal-power pan
  for (let k = 0; k < taps.length; k++) {
    const tap = taps[k];
    const ang = (tap.pan + 1) * 0.25 * Math.PI;
    const gL = Math.cos(ang) * tap.gain;
    const gR = Math.sin(ang) * tap.gain;
    const idxL = Math.floor((tap.delaySec - tap.itdSec * 0.5) * sampleRate);
    const idxR = Math.floor((tap.delaySec + tap.itdSec * 0.5) * sampleRate);
    const spread = Math.max(2, Math.round((1 - tap.reflHigh) * 9 + 2));
    const sign = (k & 1) ? -1 : 1;

    const stamp = (arr, center, gain) => {
      if (center < 1 || center >= n - spread - 2) return;
      let norm = 0;
      for (let q = -spread; q <= spread; q++) norm += Math.cos((Math.PI * q) / (2 * (spread + 1)));
      const inv = 1 / Math.max(1e-6, norm);
      for (let q = -spread; q <= spread; q++) {
        const w = Math.cos((Math.PI * q) / (2 * (spread + 1))) * inv;
        arr[center + q] += sign * gain * w * (0.55 * tap.reflMid + 0.30 * tap.reflLow + 0.15 * tap.reflHigh);
      }
      if (tap.reflHigh > 0.50 && center < n - 1) {
        arr[center] += sign * gain * (tap.reflHigh - 0.40) * 0.90;
      }
    };
    stamp(earlyL, idxL, gL);
    stamp(earlyR, idxR, gR);
  }

  // 3) Normalize early cluster & late diffuse tail separately by physical room reflectance & RT60,
  //    then combine -> DC block (24 Hz high-pass) -> smooth fade-out tail (28 ms).
  let earlyE = 0, lateE = 0;
  for (let i = 0; i < n; i++) {
    earlyE += earlyL[i] * earlyL[i] + earlyR[i] * earlyR[i];
    lateE += lateL[i] * lateL[i] + lateR[i] * lateR[i];
  }
  const targetEarlyL2 = clamp(0.34 + 0.42 * (1 - acoustics.alphaMid) * acoustics.enclosure, 0.16, 0.78);
  const targetLateL2 = clamp(
    0.42 + 1.28 * acoustics.wetMix * clamp(Math.sqrt(acoustics.rt60Mid / 1.65), 0.36, 1.42),
    0.24,
    1.92
  );
  const eScale = earlyE > 1e-12 ? targetEarlyL2 / Math.sqrt(earlyE / 2) : 0;
  const lScale = lateE > 1e-12 ? targetLateL2 / Math.sqrt(lateE / 2) : 0;

  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const dcA = 1 - Math.exp((-TAU * 24) / sampleRate);
  const fadeN = Math.min(n >> 2, Math.floor(sampleRate * 0.028));
  for (let ch = 0; ch < 2; ch++) {
    const out = ch === 0 ? L : R;
    const eArr = ch === 0 ? earlyL : earlyR;
    const lArr = ch === 0 ? lateL : lateR;
    let dc = 0;
    for (let i = 0; i < n; i++) {
      let v = eArr[i] * eScale + lArr[i] * lScale;
      dc += (v - dc) * dcA;
      v -= dc;
      if (i >= n - fadeN) {
        v *= (n - 1 - i) / Math.max(1, fadeN);
      }
      out[i] = clamp(v, -0.98, 0.98);
    }
  }

  return {
    channels: [L, R],
    sampleRate,
    acoustics,
    taps,
    durationSec: n / sampleRate,
  };
}

// ============================================================================
// 5. LRU PBR Impulse Response Cache & Crossfading Convolver Reverb Bus
// ============================================================================
function irSignature(spec, compact, sr, opts) {
  const ac = solveRoomAcoustics(spec);
  const q = (v, step) => Math.round(v / step) * step;
  // Macroscopic room acoustics only: head yaw (rightXZ) and per-ray distances are
  // intentionally omitted so turning your head or taking a step hits the LRU cache
  // (directional early-reflection taps handle live head rotation at zero IR cost).
  // Opposing-face chamber pairs use total wall-to-wall span, preserving asymmetric
  // absorber placement while remaining invariant to position inside the chamber.
  const surfaces = chamberPairs(spec ?? {}, ac).map(({ axis, span, a, b }) => [
    axis, q(span, axis === 1 ? 2 : 4), ...[a, b].flatMap(m => [
      q(m.alphaLow, 0.08), q(m.alphaMid, 0.08), q(m.alphaHigh, 0.08), q(m.scatter, 0.15),
    ]),
  ].join(','));
  return [
    compact ? 'C' : 'F',
    sr, opts.maxDurationSec, opts.seed, Boolean(opts.forceJs),
    q(ac.speedOfSound, 5), q(ac.enclosure, 0.2), q(ac.submerged, 0.5), q(ac.rt60Mid, 0.3),
    ...surfaces,
    q(ac.dims[0], 4), q(ac.dims[1], 2), q(ac.dims[2], 4),
    q(ac.alphaLow, 0.08), q(ac.alphaMid, 0.08), q(ac.alphaHigh, 0.08),
    q(ac.scatter, 0.15), q(ac.metalRing, 0.15), q(ac.open, 0.25), q(ac.waterCoverage, 0.25),
  ].join('|');
}

/**
 * Bounded LRU cache of synthesized PBR AudioBuffers (prevents GC spikes on 2019 iPad).
 */
export function createPbrIrCache(ctx, { maxEntries = 14, compact = false, sampleRate = null } = {}) {
  const cache = new Map();
  let hits = 0, misses = 0;

  function get(spec, opts = {}) {
    const isCompact = compact || Boolean(opts.compact);
    const sr = ctx?.sampleRate || opts.sampleRate || sampleRate || (isCompact ? 24000 : 48000);
    const key = irSignature(spec, isCompact, sr, opts);
    if (cache.has(key)) {
      const entry = cache.get(key);
      cache.delete(key);
      cache.set(key, entry);
      hits++;
      return entry;
    }
    misses++;
    const synth = synthesizePbrImpulseResponse(spec, { ...opts, compact: isCompact, sampleRate: sr });
    let buffer = null;
    if (ctx && typeof ctx.createBuffer === 'function') {
      buffer = ctx.createBuffer(2, synth.channels[0].length, synth.sampleRate);
      if (buffer.copyToChannel) {
        buffer.copyToChannel(synth.channels[0], 0);
        buffer.copyToChannel(synth.channels[1], 1);
      } else {
        buffer.getChannelData(0).set(synth.channels[0]);
        buffer.getChannelData(1).set(synth.channels[1]);
      }
    }
    const entry = { key, buffer, ...synth };
    cache.set(key, entry);
    while (cache.size > Math.max(1, maxEntries)) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
    }
    return entry;
  }

  return {
    get,
    clear() { cache.clear(); },
    stats() { return { size: cache.size, maxEntries, hits, misses }; },
  };
}

/**
 * Real-time click-free crossfading PBR Convolution Reverb Rig.
 * Uses dual ConvolverNodes with smooth equal-power crossfade when rooms change,
 * and falls back gracefully to a multi-tap Delay/LPF tank if ctx.createConvolver is absent.
 */
export function createPbrConvolverRig(ctx, out, { compact = false, maxEntries = 12, crossfadeSec = 0.22 } = {}) {
  if (!ctx || !out) {
    return {
      input: null,
      wetInput: null,
      update: () => null,
      setWet: () => {},
      getAcoustics: () => null,
      bloodWasmActive: () => isBloodDspReady(),
      dispose: () => {},
    };
  }
  let disposed = false;
  const input = ctx.createGain();
  const wetInput = ctx.createGain();
  const dryGain = ctx.createGain();
  const wetGain = ctx.createGain();
  dryGain.gain.value = 0.82;
  wetGain.gain.value = 0.56;
  input.connect(dryGain);
  dryGain.connect(out);
  wetGain.connect(out);

  const owned = [input, wetInput, dryGain, wetGain];
  const irCache = createPbrIrCache(ctx, { compact, maxEntries });
  let lastKey = null;
  let lastAcoustics = null;

  const hasConvolver = typeof ctx.createConvolver === 'function';
  let slots = null;
  let activeSlot = 0;
  let fallbackNodes = null;

  if (hasConvolver) {
    slots = [0, 1].map(() => {
      const conv = ctx.createConvolver();
      conv.normalize = false;
      const g = ctx.createGain();
      g.gain.value = 0;
      input.connect(conv);
      wetInput.connect(conv);
      conv.connect(g);
      g.connect(wetGain);
      owned.push(conv, g);
      return { conv, g };
    });
  } else {
    // Graceful Delay/Biquad FDN fallback for environments lacking ConvolverNode
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 4800;
    const d1 = ctx.createDelay ? ctx.createDelay(0.5) : null;
    const fb = ctx.createGain();
    fb.gain.value = 0.52;
    input.connect(lp);
    wetInput.connect(lp);
    if (d1) {
      d1.delayTime.value = 0.043;
      lp.connect(d1);
      d1.connect(fb);
      fb.connect(lp);
      d1.connect(wetGain);
      owned.push(lp, d1, fb);
      fallbackNodes = { lp, d1, fb };
    } else {
      lp.connect(wetGain);
      owned.push(lp, fb);
      fallbackNodes = { lp, d1: null, fb };
    }
  }

  function setParam(param, val, tau) {
    const t = Math.max(0, ctx.currentTime || 0);
    if (param.setTargetAtTime) param.setTargetAtTime(val, t, Math.max(0.01, tau));
    else param.value = val;
  }

  function update(spec, opts = {}) {
    if (disposed) return lastAcoustics;
    // A delay-only device needs the room solution but never consumes an IR.
    const entry = slots ? irCache.get(spec, opts) : { acoustics: solveRoomAcoustics(spec) };
    lastAcoustics = entry.acoustics;
    const wet = opts.wet != null ? clamp(Number(opts.wet), 0, 1) : entry.acoustics.wetMix;
    setParam(wetGain.gain, wet, 0.12);
    setParam(dryGain.gain, clamp(1 - wet * 0.40, 0.32, 1), 0.12);

    if (slots && entry.buffer && entry.key !== lastKey) {
      const nextSlot = 1 - activeSlot;
      slots[nextSlot].conv.buffer = entry.buffer;
      const tau = Math.max(0.03, crossfadeSec * 0.45);
      setParam(slots[nextSlot].g.gain, 1.0, tau);
      setParam(slots[activeSlot].g.gain, 0.0, tau);
      activeSlot = nextSlot;
      lastKey = entry.key;
    } else if (fallbackNodes) {
      setParam(fallbackNodes.lp.frequency, entry.acoustics.hfCutHz, 0.12);
      if (fallbackNodes.d1) {
        const [echo] = computeChamberEchoTaps(spec, entry.acoustics, 1);
        const delay = Math.min(echo?.delaySec ?? entry.acoustics.predelaySec, 0.49);
        setParam(fallbackNodes.d1.delayTime, delay, 0.08);
        setParam(fallbackNodes.fb.gain, echo ? Math.min(0.82, 10 ** (-3 * delay / entry.acoustics.rt60Mid)) : 0, 0.15);
      }
    }
    return lastAcoustics;
  }

  function setWet(v) {
    if (disposed) return;
    setParam(wetGain.gain, clamp(Number(v), 0, 1), 0.08);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const n of owned) {
      try { n.disconnect(); } catch {}
    }
    owned.length = 0;
    irCache.clear();
  }

  return {
    input,
    wetInput,
    update,
    setWet,
    getAcoustics: () => lastAcoustics,
    cacheStats: () => irCache.stats(),
    bloodWasmActive: () => isBloodDspReady(),
    dispose,
  };
}

// ============================================================================
// 6. Real Wall Transmission & Diffraction Occlusion Filter (`computeOcclusion`)
// ============================================================================
/**
 * Compute physically realistic 3-band wall transmission loss + Fresnel edge diffraction +
 * underwater impedance occlusion.
 *
 * Notice: Thick concrete heavily attenuates highs (>35 dB) while letting low-frequency bass
 * thuds transmit through (~5–9 dB loss) -> modeled via WebAudio lowpass + positive low-shelf!
 *
 * @param {object} spec
 * @param {Array<{material:string|number, thicknessM:number}>} [spec.walls] Ordered wall segments between source and listener
 * @param {string|number} [spec.material] Single wall material (shortcut when `walls` omitted)
 * @param {number} [spec.thicknessM=0] Single wall thickness in meters
 * @param {number} [spec.diffraction=0] Open edge/doorway bypass factor (0 = sealed, 1 = wide open)
 * @param {number} [spec.submerged=0] Underwater impedance factor (0..1)
 * @param {number} [spec.distanceM=0] Optional air path distance (m) for combined air absorption
 */
export function computeOcclusion(spec = {}) {
  const s = spec && typeof spec === 'object' ? spec : {};
  const walls = Array.isArray(s.walls) && s.walls.length
    ? s.walls
    : (s.material != null && (Number(s.thicknessM) || 0) > 0)
      ? [{ material: s.material, thicknessM: Number(s.thicknessM) }]
      : [];
  const diffraction = clamp(Number(s.diffraction ?? s.openings ?? 0), 0, 1);
  const submerged = clamp(Number(s.submerged ?? 0), 0, 1);
  const distanceM = Math.max(0, Number(s.distanceM ?? 0));

  // Pure Blood 0.0.26 WASM occlusion fast-path
  const dsp = getBloodDspSync();
  if (dsp) {
    let totalThicknessM = 0;
    const pairs = [];
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      const thick = clamp(Number(w.thicknessM ?? w.thickness ?? 0.25), 0.005, 8.0);
      totalThicknessM += thick;
      let matIdx = 5;
      const rawMat = w.material ?? 'concrete_raw';
      if (typeof rawMat === 'number' && Number.isFinite(rawMat)) {
        matIdx = dsp.dungeonMatIndex(rawMat | 0);
      } else if (typeof rawMat === 'string') {
        const k = rawMat.trim().toLowerCase();
        const canonical = PBR_ACOUSTIC_MATERIALS[k] ? k : (MATERIAL_ALIASES[k] || 'concrete_raw');
        matIdx = MATERIAL_KEY_TO_INDEX[canonical] ?? 3;
      } else if (rawMat && typeof rawMat === 'object') {
        const found = PBR_MATERIAL_NAMES.findIndex(k => PBR_ACOUSTIC_MATERIALS[k] === rawMat);
        matIdx = found >= 0 ? found : 3;
      }
      pairs.push([matIdx, thick]);
    }
    const r = dsp.computeOcclusion(pairs, diffraction, submerged, distanceM);
    if (r) {
      return {
        occluded: r.occluded,
        wallCount: walls.length,
        totalThicknessM: Number(totalThicknessM.toFixed(3)),
        diffraction,
        submerged,
        gain: Number(r.gain.toFixed(4)),
        lowpassHz: Math.round(r.lowpassHz),
        lowpassQ: Number(r.lowpassQ.toFixed(3)),
        lowShelfHz: 220,
        lowShelfDb: Number(r.lowShelfDb.toFixed(2)),
        highShelfHz: 2800,
        highShelfDb: Number(r.highShelfDb.toFixed(2)),
        transmissionDb: {
          low: Number(r.effLowDb.toFixed(2)),
          mid: Number(r.effMidDb.toFixed(2)),
          high: Number(r.effHighDb.toFixed(2)),
        },
        transmissionLinear: {
          low: Number(r.tLow.toFixed(4)),
          mid: Number(r.tMid.toFixed(4)),
          high: Number(r.tHigh.toFixed(4)),
        },
        wetLeak: Number(r.wetLeak.toFixed(3)),
        bloodWasm: true,
      };
    }
  }

  let lossLowDb = 0;
  let lossMidDb = 0;
  let lossHighDb = 0;
  let totalThicknessM = 0;

  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const thick = clamp(Number(w.thicknessM ?? w.thickness ?? 0.25), 0.005, 8.0);
    const mat = resolvePbrMaterial(w.material ?? 'concrete_raw');
    // Mass-law entry impedance + linear thickness transmission loss (dB)
    const entryLow = Math.min(3.5, mat.tlLow * 0.08);
    const entryMid = Math.min(7.5, mat.tlMid * 0.11);
    const entryHigh = Math.min(12.0, mat.tlHigh * 0.12);
    lossLowDb += entryLow + mat.tlLow * thick;
    lossMidDb += entryMid + mat.tlMid * thick;
    lossHighDb += entryHigh + mat.tlHigh * thick;
    totalThicknessM += thick;
  }

  // Distance air absorption adds extra high-frequency rolloff
  lossHighDb += distanceM * 0.14;
  lossMidDb += distanceM * 0.025;

  // Underwater submersion: water-air impedance boundary crushes highs, preserves warm sub-bass
  if (submerged > 0) {
    lossLowDb += 1.5 * submerged;
    lossMidDb += 12.0 * submerged;
    lossHighDb += 34.0 * submerged;
  }

  // Fresnel edge diffraction: low wavelengths bend readily around doorways/corners; high wavelengths shadow sharply!
  const linearTransmit = (db) => Math.pow(10, -Math.min(72, db) / 20);
  let tLow = linearTransmit(lossLowDb);
  let tMid = linearTransmit(lossMidDb);
  let tHigh = linearTransmit(lossHighDb);

  if (diffraction > 0 && walls.length > 0) {
    tLow = clamp(tLow + (1 - tLow) * Math.pow(diffraction, 0.65), 0.0005, 1);
    tMid = clamp(tMid + (1 - tMid) * Math.pow(diffraction, 1.35), 0.0002, 1);
    tHigh = clamp(tHigh + (1 - tHigh) * Math.pow(diffraction, 2.55), 0.0001, 1);
  }

  const effLowDb = Number((-20 * Math.log10(Math.max(1e-5, tLow))).toFixed(2));
  const effMidDb = Number((-20 * Math.log10(Math.max(1e-5, tMid))).toFixed(2));
  const effHighDb = Number((-20 * Math.log10(Math.max(1e-5, tHigh))).toFixed(2));

  // Translate 3-band transmission curve into WebAudio Gain + Lowpass + Low-Shelf (+ optional High-Shelf):
  // Overall gain anchors to the midband transmission, while low-shelf lifts bass thuds back up to tLow!
  const occluded = walls.length > 0 || submerged > 0.02;
  const gain = clamp(occluded ? (0.45 * tMid + 0.55 * tLow) : 1.0, 0.03, 1.0);
  const gainDb = 20 * Math.log10(Math.max(1e-4, gain));
  const lowShelfDb = clamp((-effLowDb) - gainDb + (submerged * 2.5), -6, 12);
  const hfDropDb = Math.max(0, effHighDb - effLowDb);
  const lowpassHz = Math.round(clamp(
    16500 * Math.pow(10, -hfDropDb / 26) * (submerged > 0 ? Math.pow(0.28, submerged) : 1),
    190,
    18000
  ));
  const highShelfDb = clamp(-(effHighDb - effMidDb) * 0.35, -18, 0);
  const lowpassQ = Number(clamp(0.707 + submerged * 0.85 + (walls.length > 0 ? 0.18 : 0), 0.65, 2.0).toFixed(3));
  const wetLeak = clamp(0.18 + 0.55 * (1 - tHigh) * (0.4 + 0.6 * diffraction), 0, 0.85);

  return {
    occluded,
    wallCount: walls.length,
    totalThicknessM: Number(totalThicknessM.toFixed(3)),
    diffraction,
    submerged,
    gain: Number(gain.toFixed(4)),
    lowpassHz,
    lowpassQ,
    lowShelfHz: 220,
    lowShelfDb: Number(lowShelfDb.toFixed(2)),
    highShelfHz: 2800,
    highShelfDb: Number(highShelfDb.toFixed(2)),
    transmissionDb: { low: effLowDb, mid: effMidDb, high: effHighDb },
    transmissionLinear: {
      low: Number(tLow.toFixed(4)),
      mid: Number(tMid.toFixed(4)),
      high: Number(tHigh.toFixed(4)),
    },
    wetLeak: Number(wetLeak.toFixed(3)),
  };
}

/**
 * Helper to apply a `computeOcclusion()` result cleanly onto WebAudio nodes (lowpass, lowshelf, gain).
 */
export function applyOcclusionToNodes(occ, nodes = {}, now = 0, tau = 0.06) {
  if (!occ || !nodes) return;
  const t = Math.max(0, Number(now) || 0);
  const set = (param, v) => {
    if (!param || !Number.isFinite(v)) return;
    if (param.setTargetAtTime) param.setTargetAtTime(v, t, Math.max(0.008, tau));
    else param.value = v;
  };
  if (nodes.lowpass) {
    set(nodes.lowpass.frequency, occ.lowpassHz);
    set(nodes.lowpass.Q, occ.lowpassQ);
  }
  if (nodes.lowShelf) {
    set(nodes.lowShelf.frequency, occ.lowShelfHz);
    set(nodes.lowShelf.gain, occ.lowShelfDb);
  }
  if (nodes.highShelf) {
    set(nodes.highShelf.frequency, occ.highShelfHz);
    set(nodes.highShelf.gain, occ.highShelfDb);
  }
  if (nodes.gain) {
    set(nodes.gain.gain, occ.gain);
  }
}

export default {
  SPEED_OF_SOUND_20C,
  PBR_ACOUSTIC_MATERIALS,
  PBR_MATERIAL_NAMES,
  DUNGEON_PBR_MATERIAL_MAP,
  resolvePbrMaterial,
  minnaertFrequency,
  minnaertRadiusMm,
  underwaterCutoffHz,
  paHornEqGain,
  processHadamardLongHall,
  solveRoomAcoustics,
  computeImageSourceReflections,
  computeChamberEchoTaps,
  synthesizePbrImpulseResponse,
  createPbrIrCache,
  createPbrConvolverRig,
  computeOcclusion,
  applyOcclusionToNodes,
  readyBloodDsp,
  isBloodDspReady,
  getBloodDspSync,
};
