// Harmony Real-Time Procedural Game SFX & Foley Engine (music.ce-net.com)
// Zero-dependency browser ES module built on Harmony / Aetherplant DSP primitives:
//   - Physical impulse-excited modal/FM percussion, Minnaert bubble acoustics, dual-formant vocal synthesis
//   - Dual-bus routing: room reverb bus (compatible with room-sound) + close direct bus for crisp transients
//   - Soft-clipping dynamics, underwater muffle filter, priority voice limiting for mobile/Safari/2019 iPad
//   - Deterministic parameter clamping (zero NaN/Inf, Safari-safe exponential ramps), clean suspend/resume/dispose

import { analyzeRaytracedProbe } from './emberwild-acoustics.js';
import {
  solveRoomAcoustics, computeChamberEchoTaps, createPbrConvolverRig, computeOcclusion, resolvePbrMaterial,
  minnaertFrequency, minnaertRadiusMm, underwaterCutoffHz,
} from './pbr-acoustics.js';
import { getBloodDspSync } from './blood-dsp.js';

const TAU = Math.PI * 2;
const EXP_FLOOR = 0.0001;

export function clamp(v, lo = 0, hi = 1) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

export function createRng(seed = null) {
  if (seed == null || !Number.isFinite(seed)) return () => Math.random();
  let s = (seed >>> 0) || 0x9E3779B9;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 4294967296);
  };
}

// C1-smooth transparent safety ceiling: exact unity up to thresh, smooth tanh knee to ceil.
export function makeCeilingCurve(thresh = 0.88, ceil = 0.985, len = 2048) {
  const n = Math.max(64, len | 0);
  const curve = new Float32Array(n);
  const t = clamp(thresh, 0.2, 0.95);
  const c = clamp(ceil, t + 0.02, 0.999);
  const span = c - t;
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    const ax = Math.abs(x);
    curve[i] = ax <= t ? x : Math.sign(x) * (t + span * Math.tanh((ax - t) / span));
  }
  return curve;
}

// Warm asymmetric analog tape/console saturator curve (unit slope at 0, subtle even+odd harmonics, DC-free).
export function makeSaturatorCurve(drive = 1.42, len = 1024, bias = 0.08) {
  const n = Math.max(64, len | 0);
  const curve = new Float32Array(n);
  const k = clamp(drive, 0.5, 4.0);
  const b = clamp(bias, 0, 0.25);
  const tb = Math.tanh(b);
  const normPos = Math.tanh(k + b) - tb;
  const normNeg = Math.tanh(k - b) + tb;
  const norm = Math.max(normPos, normNeg, 1e-4);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = clamp((Math.tanh(x * k + b) - tb) / norm, -1, 1);
  }
  return curve;
}

// Pure PCM procedural noise generator (deterministic when rng provided).
export function makeNoiseData(sampleRate, seconds, kind = 'pink', rng = Math.random) {
  const sr = clamp(Number(sampleRate) || 44100, 8000, 192000);
  const len = Math.max(64, Math.floor(sr * clamp(Number(seconds) || 1, 0.05, 10)));
  const d = new Float32Array(len);
  if (kind === 'white') {
    for (let i = 0; i < len; i++) d[i] = (rng() * 2 - 1) * 0.58;
  } else if (kind === 'pink') {
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const w = rng() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      d[i] = clamp((b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11, -1, 1);
      b6 = w * 0.115926;
    }
  } else if (kind === 'brown') {
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = rng() * 2 - 1;
      last = (last + 0.02 * w) / 1.02;
      d[i] = clamp(last * 3.1, -1, 1);
    }
  } else if (kind === 'water') {
    // Granular water-droplet noise: smooth foam bed + stochastic micro-pop transients
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const w = rng() * 2 - 1;
      lp += 0.22 * (w - lp);
      const p = rng();
      const drop = p < 0.009 ? (rng() * 2 - 1) * (0.55 + rng() * 0.45) : 0;
      d[i] = clamp(lp * 0.46 + drop * 0.65, -1, 1);
    }
  } else if (kind === 'gunpowder') {
    // High-crest supersonic ballistic crack + dense granular propellant burst (zero thin hiss)
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const w = rng() * 2 - 1;
      lp += 0.36 * (w - lp);
      const spike = rng() < 0.045 ? (rng() * 2 - 1) * 1.15 : 0;
      const body = Math.tanh((w * 0.68 + lp * 0.52 + spike) * 1.65);
      d[i] = clamp(body, -1, 1);
    }
  } else {
    // 'crackle': impulse-rich physical gravel/debris/spark texture
    for (let i = 0; i < len; i++) {
      const p = rng();
      if (p < 0.012) d[i] = (rng() * 2 - 1) * (0.45 + rng() * 0.55);
      else if (p < 0.030) d[i] = (rng() * 2 - 1) * 0.16;
      else d[i] = 0;
    }
  }
  return d;
}

// Priority tiers for voice stealing (4 = highest/never starved, 1 = ambient/step)
const PRIORITY = {
  boom: 4, roar: 4, boss_telegraph: 4, hscream: 4, die: 4, dark: 4, won: 4, slam: 4,
  gun0: 3, gun1: 3, gun2: 3, gun3: 3, melee: 3, axe_swing: 3, melee_hit: 3,
  hit: 3, crit: 3, hurt: 3, mdie: 3, splash: 3, slide_enter: 3, slide_exit: 3,
  submerge: 3, emerge: 3, swim_stroke: 2, tread_water: 1, swim_breath: 3,
  underwater_bubbles: 2, breath_gasp: 3,
  metal_gate: 3, shell_casing: 1, crate_shatter: 2, target_shatter: 2, secret_cache: 3,
  waypoint_ping: 3, ping_look: 3, ping_loot: 3, ping_danger: 3, ping_rally: 3,
  grenade_pin: 3, grenade_bounce: 3, reload: 3, reload_mag_out: 3, reload_mag_in: 3, reload_rack: 3,
  relic: 3, upgrade: 3, ability_unlock: 3, lvl: 3, growl: 3,
  jump: 2, double_jump: 2, land: 2, crouch_slide: 2, mantle: 2, climb: 2, ladder_climb: 2, air_kick: 2, dash: 2,
  creak: 2, door: 2, door_open: 2, door_close: 2, locked: 2, lever: 2, chest: 2, chip: 2, buy: 2, clunk: 2,
  gold: 2, emerald: 2, ammo: 2, armor: 2, heal: 2, item: 2,
  ricochet: 2, bullet_water: 2, lava_hiss: 2, steam_burst: 2, portal_hum: 2,
  key: 2, keyup: 2, no: 2, empty: 2, empty_click: 2, raise: 2, sizzle: 2, saw: 2, beat: 2, pant: 2,
  // 1:1 Realistic building, HVAC ventilation & subterranean chamber Foley
  vent: 1, duct_hum: 1, air_rush: 1, pipe_creak: 1, fluorescent_buzz: 1,
  water_pipe_flow: 1, drain_gurgle: 1, metal_ping: 1, distant_door_thud: 2, vent_rattle: 1,
  st_tile: 1, st_wet: 1, st_metal: 1, st_carpet: 1, st_stone: 1, st_wood: 1, st_grass: 1,
  step: 1, wade: 1, drip: 1, tube: 1, wind: 1, tick: 1, puff: 1, hstep: 1, hbreath: 1,
  far1: 1, far2: 1, far3: 1, far4: 1, far5: 1, far6: 1,
};

// Minimum re-trigger gap (seconds) to avoid duplicate-frame phase stacking on busy scenes
const MIN_GAP = {
  tick: 0.025, step: 0.06, st_tile: 0.06, st_wet: 0.06, st_metal: 0.06,
  st_carpet: 0.06, st_stone: 0.06, st_wood: 0.06, st_grass: 0.06,
  wade: 0.12, swim_stroke: 0.16, tread_water: 0.18, ladder_climb: 0.09, climb: 0.09,
  gun2: 0.045, hit: 0.04, crit: 0.05, gold: 0.045, drip: 0.08,
  ricochet: 0.055, bullet_water: 0.06, lava_hiss: 0.18, steam_burst: 0.16, dash: 0.12,
  metal_gate: 0.18, shell_casing: 0.035, crate_shatter: 0.04, target_shatter: 0.04, secret_cache: 0.18,
  underwater_bubbles: 0.18, breath_gasp: 0.24,
  ping_look: 0.09, ping_loot: 0.09, ping_danger: 0.09, ping_rally: 0.09,
};

export const SFX_CATALOG = Object.freeze(Object.keys(PRIORITY));

// Centre frequency, sweep end, pulse count and spacing in seconds.
const WAYPOINTS = {
  look:   [940, 850, 1, 0],
  loot:   [1320, 1570, 2, 0.145],
  danger: [720, 410, 3, 0.094],
  rally:  [485, 650, 2, 0.215],
};

function vec3Of(v) {
  if (!v) return null;
  if ((Array.isArray(v) || ArrayBuffer.isView(v)) && v.length >= 3) {
    const x = Number(v[0]), y = Number(v[1]), z = Number(v[2]);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z];
    return null;
  }
  if (typeof v === 'object' && v.x !== undefined && v.z !== undefined) {
    const x = Number(v.x), y = Number(v.y ?? 0), z = Number(v.z);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z];
  }
  return null;
}

/**
 * Compute listener-relative 3D stereo panning, distance attenuation, and physical air-absorption lowpass.
 * Supports 2D XZ right vectors `[rx, rz]` (e.g., `[-cos(yaw), sin(yaw)]`) or full 3D `[rx, ry, rz]`.
 */
export function computeSpatialFromListener(sourcePos, listenerPos, listenerRight, opts = {}) {
  const src = vec3Of(sourcePos);
  const lis = vec3Of(listenerPos);
  if (!src || !lis) {
    return { pan: 0, lp: null, gain: 1, dist: 0, roomBoost: 0, from: [0, null] };
  }
  const maxDist = clamp(Number(opts.maxDist ?? 48), 4, 240);
  const rolloff = clamp(Number(opts.rolloff ?? 1.45), 0.4, 3.0);
  const nearSpan = clamp(Number(opts.nearSpan ?? 3.2), 0.5, 12);
  const maxPan = clamp(Number(opts.maxPan ?? 0.9), 0.1, 1);
  const baseCut = clamp(Number(opts.baseCut ?? 14000), 1200, 18000);
  const minCut = clamp(Number(opts.minCut ?? 950), 260, baseCut);
  const airHalfDist = clamp(Number(opts.airHalfDist ?? 18), 4, 90);
  const occLp = opts.occlusionLp != null && Number.isFinite(Number(opts.occlusionLp))
    ? clamp(Number(opts.occlusionLp), 220, baseCut)
    : -1;

  let rx = 0, ry = 0, rz = 0;
  if (listenerRight) {
    if (Array.isArray(listenerRight) || ArrayBuffer.isView(listenerRight)) {
      if (listenerRight.length === 2) {
        rx = Number(listenerRight[0]) || 0;
        rz = Number(listenerRight[1]) || 0;
      } else if (listenerRight.length >= 3) {
        rx = Number(listenerRight[0]) || 0;
        ry = Number(listenerRight[1]) || 0;
        rz = Number(listenerRight[2]) || 0;
      }
    } else if (typeof listenerRight === 'object') {
      rx = Number(listenerRight.x) || 0;
      ry = Number(listenerRight.y) || 0;
      rz = Number(listenerRight.z) || 0;
    }
  }

  // Pure Blood 0.0.26 WASM 3D spatial fast-path
  const dsp = getBloodDspSync();
  if (dsp) {
    const r = dsp.spatial3d(
      src[0], src[1], src[2],
      lis[0], lis[1], lis[2],
      rx, ry, rz,
      maxDist, rolloff, nearSpan, maxPan, baseCut, minCut, airHalfDist, occLp
    );
    if (r) {
      return {
        pan: r.pan,
        lp: r.lp,
        gain: r.gain,
        dist: r.dist,
        roomBoost: r.roomBoost,
        itdSec: r.itdSec,
        from: [r.pan, r.lp],
        bloodWasm: true,
      };
    }
  }

  const dx = src[0] - lis[0];
  const dy = src[1] - lis[1];
  const dz = src[2] - lis[2];
  const dist = Math.hypot(dx, dy, dz);
  const gain = dist >= maxDist ? 0 : Math.pow(clamp(1 - dist / maxDist, 0, 1), rolloff);

  let pan = 0;
  if (listenerRight && dist > 0.02) {
    const rLen = Math.hypot(rx, ry, rz);
    if (rLen > 1e-4) {
      const horiz = Math.hypot(dx, dy, dz) || 1;
      const side = (dx * (rx / rLen) + dy * (ry / rLen) + dz * (rz / rLen)) / horiz;
      const nearScale = Math.min(1, dist / nearSpan);
      pan = clamp(side * nearScale * maxPan, -maxPan, maxPan);
    }
  }

  // Physical distance air-absorption rolloff: crisp close up (~14 kHz), warm & distant (~1.1 kHz at maxDist)
  let lp = clamp(minCut + (baseCut - minCut) * Math.exp(-dist / airHalfDist), minCut, baseCut);
  if (occLp > 0) lp = Math.min(lp, occLp);
  const roomBoost = clamp((dist / maxDist) * 0.42, 0, 0.42);
  return { pan, lp, gain, dist, roomBoost, itdSec: pan * 0.00034, from: [pan, lp], bloodWasm: false };
}

// Cache noise buffers per AudioContext so multiple instances reuse memory cleanly
const noiseCache = new WeakMap();
function getNoiseBuffers(ctx, rng) {
  let cached = noiseCache.get(ctx);
  if (cached) return cached;
  const sr = clamp(Number(ctx.sampleRate) || 44100, 8000, 192000);
  const build = (sec, kind) => {
    const data = makeNoiseData(sr, sec, kind, rng);
    const buf = ctx.createBuffer(1, data.length, sr);
    buf.getChannelData(0).set(data);
    return buf;
  };
  cached = {
    white: build(2.4, 'white'),
    pink: build(2.6, 'pink'),
    brown: build(2.6, 'brown'),
    crackle: build(1.6, 'crackle'),
    water: build(2.2, 'water'),
    gunpowder: build(1.4, 'gunpowder'),
  };
  noiseCache.set(ctx, cached);
  return cached;
}

/**
 * Create a studio mastering bus + console warmth + safety ceiling chain
 * (DC block -> musical console EQ -> warm tape saturation -> smooth limiter -> C1 tanh ceiling).
 * Keeps mixes punchy, fatigue-free, and cohesive across laptop speakers, headphones, iPad, and Switch.
 */
export function createMasterCeiling(ctx, { gain = 0.88, threshold = -2.2, knee = 7.0, ratio = 10 } = {}) {
  const sr = clamp(Number(ctx.sampleRate) || 44100, 8000, 192000);
  const nyq = Math.min(20000, sr * 0.45);

  const input = ctx.createGain();
  input.gain.value = clamp(gain, 0, 1.5);

  // 1. Clean 20 Hz DC & sub-sonic blocker
  const dc = ctx.createBiquadFilter();
  dc.type = 'highpass';
  dc.frequency.value = 20;
  dc.Q.value = 0.707;

  // 2. Subtle tactile low-end weight (+1.8 dB under 115 Hz — translates punch to laptop/iPad speakers)
  const lowWarmth = ctx.createBiquadFilter();
  lowWarmth.type = 'lowshelf';
  lowWarmth.frequency.value = 115;
  lowWarmth.gain.value = 1.8;

  // 3. Gentle boxiness/mud scoop (-1.6 dB at 300 Hz) so reverb tails & explosions stay clean
  const mudScoop = ctx.createBiquadFilter();
  mudScoop.type = 'peaking';
  mudScoop.frequency.value = 300;
  mudScoop.Q.value = 0.85;
  mudScoop.gain.value = -1.6;

  // 4. Tactile presence clarity (+1.5 dB at 2.4 kHz) + gentle de-harsh rolloff above 13.5 kHz
  const presence = ctx.createBiquadFilter();
  presence.type = 'peaking';
  presence.frequency.value = 2400;
  presence.Q.value = 0.75;
  presence.gain.value = 1.5;

  const airTame = ctx.createBiquadFilter();
  airTame.type = 'lowpass';
  airTame.frequency.value = Math.min(13800, nyq);
  airTame.Q.value = 0.55;

  // 5. Warm gentle analog tape/console saturation (rounds transients musically, adds rich harmonics)
  const tape = ctx.createWaveShaper();
  tape.curve = makeSaturatorCurve(1.22, 1024, 0.03);
  tape.oversample = '2x';

  // 5b. Post-saturation 20 Hz DC blocker (eliminates any even-harmonic rectification DC offset on sustained roars/explosions!)
  const postDc = ctx.createBiquadFilter();
  postDc.type = 'highpass';
  postDc.frequency.value = 20;
  postDc.Q.value = 0.707;

  // 6. Smooth safety limiter (catches loud weapon slams without pumping ambience)
  const lim = ctx.createDynamicsCompressor();
  lim.threshold.value = clamp(threshold, -24, 0);
  lim.knee.value = clamp(knee, 0, 30);
  lim.ratio.value = clamp(ratio, 1, 20);
  lim.attack.value = 0.0015;
  lim.release.value = 0.14;

  // 7. C1-smooth transparent safety ceiling (guaranteed < 0 dBFS, zero digital hard-clip)
  const clip = ctx.createWaveShaper();
  clip.curve = makeCeilingCurve(0.90, 0.985, 2048);
  clip.oversample = 'none';

  input
    .connect(dc)
    .connect(lowWarmth)
    .connect(mudScoop)
    .connect(presence)
    .connect(airTame)
    .connect(tape)
    .connect(postDc)
    .connect(lim)
    .connect(clip);

  return {
    input,
    output: clip,
    gain: input.gain,
    dispose() {
      try {
        input.disconnect(); dc.disconnect(); lowWarmth.disconnect();
        mudScoop.disconnect(); presence.disconnect(); airTame.disconnect();
        tape.disconnect(); postDc.disconnect(); lim.disconnect(); clip.disconnect();
      } catch {}
    },
  };
}

/**
 * Create the Harmony Game SFX & Foley synthesizer engine.
 *
 * @param {BaseAudioContext} ctx Web Audio context
 * @param {AudioNode} [roomDest] Shared PBR rig.input. Omit to use an internal room.
 * @param {AudioNode|null} [directDest] Optional close dry destination (e.g., master bus before room reverb)
 * @param {object} [options]
 * @param {number} [options.maxVoices=24] Strict concurrent voice cap
 * @param {boolean} [options.compact=false] Limit to 14 voices and fewer layers on mobile/2019 iPad
 * @param {boolean} [options.waterCues=true] Trigger bubbles and recovery automatically on immersion changes
 * @param {number|null} [options.seed=null] Optional deterministic PRNG seed for testing
 * @param {number} [options.gain=0.48] Overall SFX bus level
 */
export function createGameSfx(ctx, roomDest = null, directDest = null, options = {}) {
  if (!ctx) {
    return {
      play: () => false,
      setListener: () => {},
      setRoomSize: () => {},
      setAcousticProfile: () => {},
      getAcousticProfile: () => null,
      setDuckTarget: () => {},
      computeSpatial: () => ({ pan: 0, lp: null, gain: 1, dist: 0, roomBoost: 0, from: [0, null] }),
      setUnderwater: () => {},
      setMaxVoices: () => {},
      getActiveVoices: () => 0,
      listSounds: () => [...SFX_CATALOG],
      suspend: async () => {},
      resume: async () => {},
      dispose: () => {},
    };
  }

  const sr = clamp(Number(ctx.sampleRate) || 44100, 8000, 192000);
  const nyq = Math.min(20000, sr * 0.44);
  const rng = createRng(options.seed ?? null);
  const compact = Boolean(options.compact);
  const ownRoom = !roomDest || roomDest === ctx.destination
    ? createPbrConvolverRig(ctx, ctx.destination, { compact, maxEntries: compact ? 2 : 4 })
    : null;
  const dest = ownRoom?.input ?? roomDest;
  const voiceLimit = n => clamp(Math.floor(Number(n) || 24), 4, compact ? 14 : 64);
  let maxVoices = voiceLimit(options.maxVoices);
  let disposed = false;

  const r = (a, b) => a + rng() * (b - a);
  const jit = (v, pct = 0.08) => v * (1 + (rng() * 2 - 1) * pct);
  const safeF = (f) => clamp(Number.isFinite(f) ? f : 220, 18, nyq);
  const safeG = (g) => clamp(Number.isFinite(g) ? g : 0, 0, 1.5);
  const safeT = (t) => Math.max(0, Number.isFinite(t) ? t : 0);

  const bufs = getNoiseBuffers(ctx, rng);
  const satCurve = makeSaturatorCurve(1.36);

  // Persistent bus conditioning: DC block -> underwater/air lowpass -> soft saturator -> gain
  const ownedNodes = [];
  const uwFilters = [];
  function conditionedBus(target, highpass, lowpass, levelGain) {
    const input = ctx.createGain();
    const dc = ctx.createBiquadFilter();
    dc.type = 'highpass';
    dc.frequency.value = highpass;
    dc.Q.value = 0.707;

    const uw = ctx.createBiquadFilter();
    uw.type = 'lowpass';
    uw.frequency.value = Math.min(lowpass, nyq);
    uw.Q.value = 0.68;
    uw._baseCut = Math.min(lowpass, nyq);
    uwFilters.push(uw);

    const shaper = ctx.createWaveShaper();
    shaper.curve = satCurve;
    shaper.oversample = 'none';

    const level = ctx.createGain();
    level.gain.value = clamp(levelGain, 0, 1.5);

    input.connect(dc);
    dc.connect(uw);
    uw.connect(shaper);
    shaper.connect(level);
    level.connect(target);
    ownedNodes.push(input, dc, uw, shaper, level);
    return input;
  }

  const baseGain = clamp(options.gain ?? 0.66, 0.05, 1.4);
  const roomBus = conditionedBus(dest, 20, 11800, baseGain);
  const closeBus = directDest ? conditionedBus(directDest, 34, 13200, baseGain * 1.12) : roomBus;

  // Dynamic physically-based PBR ray-traced room geometry for authentic wall reflections
  let roomSize = 16; // metres (3 = pipe/corridor, 16 = tiled hall, 60+ = vast cavern)
  let roomSoft = 0.06;
  const pbrProfile = {
    roomSize: 16,
    floorMaterial: 'concrete',
    absorb: 0.06,
    enclosure: 0.82,
    open: 0,
    hfCutHz: 7800,
    metalRing: 0.08,
    brightness: 0.82,
    taps: [],
    solved: null,
  };
  let hasLiveProbe = false;
  let duckTarget = typeof options.onDuck === 'function' ? options.onDuck : null;

  function setDuckTarget(target) {
    if (typeof target === 'function') duckTarget = target;
    else if (target && typeof target.duck === 'function') duckTarget = (depth, rel) => target.duck(depth, rel);
    else duckTarget = null;
  }

  // When there are no measured rays, use the same opposing-wall paths as the
  // convolver. Cache the taps per profile, outside the per-voice hot path.
  function setChamberTaps(spec) {
    const solved = pbrProfile.solved;
    pbrProfile.taps = computeChamberEchoTaps(spec, solved, compact ? 2 : 5).map(tap => ({
      ...tap,
      dt: tap.delaySec,
      hfCut: solved.hfCutHz * tap.reflHigh,
      metal: tap.metalRing,
    }));
  }

  function setRoomSize(size = 16, soft = 0.06) {
    if (Number.isFinite(Number(size))) roomSize = clamp(Number(size), 3, 90);
    if (Number.isFinite(Number(soft))) roomSoft = clamp(Number(soft), 0, 1);
    if (!hasLiveProbe) {
      pbrProfile.roomSize = roomSize;
      pbrProfile.absorb = roomSoft;
      pbrProfile.hfCutHz = clamp(1200 + 8600 * Math.pow(1 - roomSoft, 1.4), 1000, 10800);
      pbrProfile.brightness = 1 - roomSoft;
      const spec = { free: roomSize, absorb: roomSoft };
      pbrProfile.solved = solveRoomAcoustics(spec);
      setChamberTaps(spec);
      ownRoom?.update(spec);
    }
  }

  // Feed real-time ray-traced probe from room-sound (`walls: [[dist, absorb, dx, dy, dz, matId?]]`)
  // or a 3D PBR room spec ({ width, height, depth, material / materials }).
  function setAcousticProfile(probeData, right = null) {
    if (disposed) return;
    if (!probeData || typeof probeData !== 'object') {
      hasLiveProbe = false;
      pbrProfile.floorMaterial = 'concrete';
      pbrProfile.solved = null;
      pbrProfile.taps.length = 0;
      ownRoom?.update({});
      return;
    }
    const probe = probeData.probe ?? probeData;
    const floorRay = Array.isArray(probe.walls) ? probe.walls.find(w => w[3] < -0.9 && w[5] != null) : null;
    pbrProfile.floorMaterial = probeData.materials?.floor ?? probeData.floorMaterial ?? floorRay?.[5] ?? probeData.material ?? 'concrete';
    const orientation = right ?? probeData.right ?? probe.right ?? listenerRight;
    const spec = { ...probeData, right: orientation };
    analyzeRaytracedProbe(probe, orientation, pbrProfile);
    pbrProfile.solved = ownRoom?.update(spec) ?? solveRoomAcoustics(spec);
    if (!pbrProfile.taps.length && pbrProfile.solved) {
      pbrProfile.roomSize = clamp(pbrProfile.solved.meanFreePath * 2.2, 3, 90);
      pbrProfile.absorb = pbrProfile.solved.alphaMid;
      pbrProfile.hfCutHz = pbrProfile.solved.hfCutHz;
      pbrProfile.metalRing = pbrProfile.solved.metalRing;
      pbrProfile.brightness = pbrProfile.solved.brightness;
      setChamberTaps(spec);
    }
    roomSize = pbrProfile.roomSize;
    roomSoft = pbrProfile.absorb;
    hasLiveProbe = pbrProfile.taps.length > 0 || pbrProfile.solved != null;
  }

  // Round-robin state per cue so consecutive footsteps, shots, clicks NEVER repeat the same variant
  const rrMap = new Map();
  let footSide = 1;
  let rungSide = 1;
  function nextRR(key, count = 6) {
    const prev = rrMap.get(key) ?? -1;
    let idx = (prev + 1 + Math.floor(rng() * Math.max(1, count - 2))) % count;
    if (idx === prev) idx = (prev + 1) % count;
    rrMap.set(key, idx);
    return idx;
  }

  // Immersion controls the air/water boundary. Hydrostatic pressure uses actual depth in metres.
  let underwaterDepth = 0, waterDepthM = 0, submerged = false;
  function setUnderwater(depth = 0, depthM = 0) {
    if (disposed) return;
    if (!Number.isFinite(Number(depth))) return;
    const d = clamp(Number(depth), 0, 1);
    waterDepthM = d > 0 ? clamp(Number(depthM), 0, 100) : 0;
    // Hysteresis avoids repeatedly gasping when bobbing around the surface.
    const diving = !submerged && d >= 0.65;
    const surfacing = submerged && d <= 0.15;
    if (!diving && !surfacing && (d === underwaterDepth ||
        (d > 0 && d < 1 && Math.abs(d - underwaterDepth) < 0.008))) return;
    underwaterDepth = d;
    const now = safeT(ctx.currentTime);
    for (const f of uwFilters) {
      const targetCut = safeF(underwaterCutoffHz(d, f._baseCut));
      const targetQ = 0.68 + d * 0.95;
      if (f.frequency.setTargetAtTime) {
        f.frequency.setTargetAtTime(targetCut, now, 0.09);
        f.Q.setTargetAtTime(targetQ, now, 0.09);
      } else {
        f.frequency.value = targetCut;
        f.Q.value = targetQ;
      }
    }
    if (diving || surfacing) {
      submerged = diving;
      if (options.waterCues !== false) play(diving ? 'underwater_bubbles' : 'breath_gasp');
    }
  }

  // --- Bounded Priority Voice Manager ---
  const activeVoices = new Set();
  const lastPlayedAt = new Map();
  let nextVoiceId = 1;

  function pruneExpired(now) {
    for (const v of activeVoices) {
      if (v.ended || now > v.endAt + 0.05) {
        v.cleanup();
      }
    }
  }

  function stealVoice(now, priority) {
    // Sets iterate in insertion order, so equal-priority ties evict the oldest.
    let victim = null;
    for (const v of activeVoices) {
      if (v.priority <= priority && (!victim || v.priority < victim.priority)) victim = v;
    }
    if (!victim) return false;
    victim.steal(now);
    return true;
  }

  function allocateVoice(priority, now, approxEnd) {
    pruneExpired(now);
    if (activeVoices.size >= maxVoices && !stealVoice(now, priority)) return null;

    const voice = {
      id: nextVoiceId++,
      priority,
      startedAt: now,
      endAt: approxEnd,
      ended: false,
      nodes: [],
      sources: [],
      steal(t) {
        if (this.ended) return;
        const stopAt = safeT(t) + 0.006;
        for (const s of this.sources) {
          try { s.stop(stopAt); } catch {}
        }
        this.cleanup();
      },
      cleanup() {
        if (this.ended) return;
        this.ended = true;
        activeVoices.delete(this);
        for (const n of this.nodes) {
          try { n.disconnect(); } catch {}
        }
        this.nodes.length = 0;
        this.sources.length = 0;
      },
      finish() {
        let left = this.sources.length;
        if (!left) { this.cleanup(); return; }
        const onEnd = () => {
          if (--left <= 0) this.cleanup();
        };
        for (const s of this.sources) {
          s.onended = onEnd;
        }
      },
    };
    activeVoices.add(voice);
    return voice;
  }

  // --- Core Synthesis Primitives (Safari-safe ramps, zero NaN/Inf) ---
  function envAR(g, t, atk, dec, peak, exp = true) {
    const t0 = safeT(t);
    const a = Math.max(0.002, Number.isFinite(atk) ? atk : 0.003);
    const d = Math.max(0.008, Number.isFinite(dec) ? dec : 0.08);
    const p = clamp(Number.isFinite(peak) ? peak : 0.3, 0.0004, 1.5);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(p, t0 + a);
    if (exp) {
      g.gain.exponentialRampToValueAtTime(EXP_FLOOR, t0 + a + d);
      g.gain.linearRampToValueAtTime(0, t0 + a + d + 0.004);
      return t0 + a + d + 0.005;
    }
    g.gain.linearRampToValueAtTime(0, t0 + a + d);
    return t0 + a + d + 0.002;
  }

  function envShape(g, t, pts) {
    const t0 = safeT(t);
    g.gain.setValueAtTime(0, t0);
    let last = 0;
    for (let i = 0; i < pts.length; i++) {
      const dt = Math.max(last + 0.001, Number.isFinite(pts[i][0]) ? pts[i][0] : last + 0.01);
      const val = safeG(pts[i][1]);
      g.gain.linearRampToValueAtTime(val, t0 + dt);
      last = dt;
    }
    g.gain.linearRampToValueAtTime(0, t0 + last + 0.005);
    return t0 + last + 0.006;
  }

  function rampFreq(param, t, baseF, opts, fallbackDur) {
    const t0 = safeT(t);
    param.setValueAtTime(safeF(baseF), t0);
    if (opts.freqPts && opts.freqPts.length) {
      let last = 0;
      for (let i = 0; i < opts.freqPts.length; i++) {
        const dt = Math.max(last + 0.002, Number.isFinite(opts.freqPts[i][0]) ? opts.freqPts[i][0] : last + 0.01);
        param.exponentialRampToValueAtTime(safeF(opts.freqPts[i][1]), t0 + dt);
        last = dt;
      }
    } else if (opts.freqEnd != null) {
      const fDur = Math.max(0.005, Number.isFinite(opts.freqDur) ? opts.freqDur : fallbackDur);
      param.exponentialRampToValueAtTime(safeF(opts.freqEnd), t0 + fDur);
    }
  }

  let listenerPos = null;
  let listenerRight = [1, 0];
  function setListener(pos, right) {
    const p = vec3Of(pos);
    if (p) listenerPos = p;
    if (right) listenerRight = right;
  }
  function computeSpatial(sourcePos, opts = {}) {
    return computeSpatialFromListener(sourcePos, listenerPos, listenerRight, opts);
  }

  let spatialAt = null; // [pan, lowpassCutoff, roomBoost?, occlusionObj?]
  const routingStats = {
    totalPlayed: 0,
    reverbRoutedCount: 0,
    minRoomSendObserved: 1.0,
    lastRoomSend: 0,
  };
  // makeBus supports:
  //   - proportional roomSend (0..1): guaranteed >= 0.24 ray-traced PBR room send on ALL sounds (incl. UI/wrist/breath!)
  //   - opts { directGain, roomGain }: independent close punch + hot chamber reverb send (for loud realistic weapons!)
  function makeBus(t, vol, voice, roomSend = null, opts = null) {
    const bus = ctx.createGain();
    bus.gain.setValueAtTime(clamp(vol, 0, 1.6), safeT(t));
    let tail = bus;
    let roomBoost = 0;
    if (spatialAt && Array.isArray(spatialAt)) {
      const occ = spatialAt[3];
      let lpCut = spatialAt[1];
      if (occ && occ.occluded) {
        lpCut = lpCut != null && Number.isFinite(Number(lpCut))
          ? Math.min(Number(lpCut), occ.lowpassHz)
          : occ.lowpassHz;
        if (Math.abs(occ.lowShelfDb) > 0.25) {
          const ls = ctx.createBiquadFilter();
          ls.type = 'lowshelf';
          ls.frequency.setValueAtTime(safeF(occ.lowShelfHz || 220), safeT(t));
          ls.gain.setValueAtTime(clamp(occ.lowShelfDb, -12, 12), safeT(t));
          tail.connect(ls);
          tail = ls;
          voice.nodes.push(ls);
        }
      }
      if (lpCut != null && Number.isFinite(Number(lpCut))) {
        const f = ctx.createBiquadFilter();
        f.type = 'lowpass';
        f.frequency.setValueAtTime(safeF(Number(lpCut)), safeT(t));
        if (occ && occ.lowpassQ) f.Q.setValueAtTime(clamp(occ.lowpassQ, 0.5, 2.2), safeT(t));
        tail.connect(f);
        tail = f;
        voice.nodes.push(f);
      }
      if (ctx.createStereoPanner) {
        const p = ctx.createStereoPanner();
        p.pan.setValueAtTime(clamp(Number(spatialAt[0]) || 0, -1, 1), safeT(t));
        tail.connect(p);
        tail = p;
        voice.nodes.push(p);
      }
      if (Number.isFinite(Number(spatialAt[2]))) {
        roomBoost = clamp(Number(spatialAt[2]), 0, 0.48);
      }
    }
    let effectiveRoomSend = 1.0;
    if (opts && (opts.directGain != null || opts.roomGain != null) && directDest) {
      const loc = ctx.createGain();
      const rm = ctx.createGain();
      const rawRm = opts.roomGain ?? 0.72;
      effectiveRoomSend = clamp(Math.max(0.28, rawRm * 1.18) + roomBoost, 0.28, 2.0);
      loc.gain.value = clamp(opts.directGain ?? 1.0, 0, 2.0);
      rm.gain.value = effectiveRoomSend;
      tail.connect(loc);
      loc.connect(closeBus);
      tail.connect(rm);
      rm.connect(roomBus);
      voice.nodes.push(loc, rm);
    } else if (roomSend == null || !directDest) {
      effectiveRoomSend = 1.0;
      tail.connect(roomBus);
    } else {
      // Every sound in the world reflects off the room's ray-traced PBR walls (>= 0.24 send even for wrist clicks/breathing!)
      const boosted = Math.max(0.24, roomSend * 1.24 + 0.10);
      const send = clamp(boosted + roomBoost, 0.24, 1.0);
      effectiveRoomSend = send;
      const loc = ctx.createGain();
      const rm = ctx.createGain();
      loc.gain.value = clamp(1 - send * 0.58, 0.22, 0.92);
      rm.gain.value = send;
      tail.connect(loc);
      loc.connect(closeBus);
      tail.connect(rm);
      rm.connect(roomBus);
      voice.nodes.push(loc, rm);
    }
    // Automatic casing bounces have a separate room-only bus but share the gun voice.
    if (!voice.routed) {
      voice.routed = true;
      routingStats.totalPlayed++;
      if (effectiveRoomSend > 0) {
        routingStats.reverbRoutedCount++;
        routingStats.minRoomSendObserved = Math.min(effectiveRoomSend, routingStats.minRoomSendObserved);
      }
      routingStats.lastRoomSend = effectiveRoomSend;
    }
    voice.nodes.push(bus);
    return bus;
  }

  // Optional stereo micro-panner helper for realistic stereo width (gracefully bypasses on Safari w/o StereoPanner)
  function connectMaybePan(node, bus, pan, t, voice) {
    if (pan != null && Math.abs(pan) > 0.005 && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.setValueAtTime(clamp(pan, -0.95, 0.95), safeT(t));
      node.connect(p);
      p.connect(bus);
      voice.nodes.push(p);
    } else {
      node.connect(bus);
    }
  }

  function playNoise(buf, t, opts, bus, voice) {
    const t0 = safeT(t);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.playbackRate.setValueAtTime(clamp(opts.rate ?? 1, 0.25, 4), t0);

    const g = ctx.createGain();
    const end = opts.pts
      ? envShape(g, t0, opts.pts)
      : envAR(g, t0, opts.atk ?? 0.004, opts.dec ?? 0.1, opts.gain ?? 0.3, opts.exp !== false);

    const f = ctx.createBiquadFilter();
    f.type = opts.filter || 'bandpass';
    rampFreq(f.frequency, t0, opts.freq || 600, opts, Math.max(0.01, end - t0));
    if (opts.q != null) f.Q.setValueAtTime(clamp(opts.q, 0.2, 20), t0);

    let tail = f;
    if (opts.filter2) {
      const f2 = ctx.createBiquadFilter();
      f2.type = opts.filter2;
      f2.frequency.setValueAtTime(safeF(opts.freq2 || 1000), t0);
      if (opts.q2 != null) f2.Q.setValueAtTime(clamp(opts.q2, 0.2, 20), t0);
      f.connect(f2);
      voice.nodes.push(f2);
      tail = f2;
    }

    src.connect(f);
    tail.connect(g);
    connectMaybePan(g, bus, opts.pan, t0, voice);

    const dur = buf.duration || 1;
    const off = rng() * Math.max(0.01, dur - 0.12);
    src.start(t0, off);
    src.stop(end + 0.015);
    voice.nodes.push(src, f, g);
    voice.sources.push(src);
    if (end + 0.02 > voice.endAt) voice.endAt = end + 0.02;
    return end;
  }

  function playTone(t, opts, bus, voice) {
    const t0 = safeT(t);
    const osc = ctx.createOscillator();
    osc.type = opts.type || 'sine';

    const g = ctx.createGain();
    const end = opts.pts
      ? envShape(g, t0, opts.pts)
      : envAR(g, t0, opts.atk ?? 0.003, opts.dec ?? 0.08, opts.gain ?? 0.3, opts.exp !== false);

    rampFreq(osc.frequency, t0, opts.freq || 120, opts, Math.max(0.01, end - t0));

    if (opts.filter) {
      const f = ctx.createBiquadFilter();
      f.type = opts.filter;
      f.frequency.setValueAtTime(safeF(opts.filterFreq || 900), t0);
      if (opts.filterFreqEnd != null) {
        f.frequency.exponentialRampToValueAtTime(safeF(opts.filterFreqEnd), t0 + Math.max(0.01, opts.filterDur || (end - t0)));
      }
      if (opts.filterQ != null) f.Q.setValueAtTime(clamp(opts.filterQ, 0.2, 20), t0);
      osc.connect(f);
      f.connect(g);
      voice.nodes.push(f);
    } else {
      osc.connect(g);
    }

    connectMaybePan(g, bus, opts.pan, t0, voice);
    osc.start(t0);
    osc.stop(end + 0.015);
    voice.nodes.push(osc, g);
    voice.sources.push(osc);
    if (end + 0.02 > voice.endAt) voice.endAt = end + 0.02;
    return end;
  }

  function playFM(t, opts, bus, voice) {
    const t0 = safeT(t);
    const car = ctx.createOscillator();
    car.type = opts.type || 'sine';
    const mod = ctx.createOscillator();
    mod.type = 'sine';

    const g = ctx.createGain();
    const end = opts.pts
      ? envShape(g, t0, opts.pts)
      : envAR(g, t0, opts.atk ?? 0.002, opts.dec ?? 0.14, opts.gain ?? 0.28, opts.exp !== false);

    const dur = Math.max(0.01, end - t0);
    const cFreq = safeF(opts.freq || 240);
    rampFreq(car.frequency, t0, cFreq, opts, dur);

    const mFreq = safeF(opts.modFreq || cFreq * (opts.ratio || 2.76));
    mod.frequency.setValueAtTime(mFreq, t0);
    if (opts.modFreqEnd != null) {
      mod.frequency.exponentialRampToValueAtTime(safeF(opts.modFreqEnd), t0 + dur);
    }

    const modG = ctx.createGain();
    const idx = Math.max(1, opts.index ?? cFreq * 1.4);
    const idxEnd = Math.max(0.1, opts.indexEnd ?? 1);
    const idxDur = Math.max(0.008, opts.indexDur ?? Math.min(dur, (opts.dec || 0.14) * 0.42));
    modG.gain.setValueAtTime(idx, t0);
    modG.gain.exponentialRampToValueAtTime(idxEnd, t0 + idxDur);

    mod.connect(modG);
    modG.connect(car.frequency);
    car.connect(g);
    connectMaybePan(g, bus, opts.pan, t0, voice);

    car.start(t0);
    mod.start(t0);
    car.stop(end + 0.015);
    mod.stop(end + 0.015);
    voice.nodes.push(car, mod, modG, g);
    voice.sources.push(car, mod);
    if (end + 0.02 > voice.endAt) voice.endAt = end + 0.02;
    return end;
  }

  function playModal(t, modes, bus, voice) {
    let maxEnd = safeT(t);
    for (let i = 0; i < modes.length; i++) {
      const m = modes[i];
      const end = playTone(t + (m.delay || 0), {
        type: m.type || 'sine',
        freq: m.f,
        freqEnd: m.fEnd,
        freqDur: m.fDur,
        atk: m.atk ?? 0.002,
        dec: m.dec,
        gain: m.g,
        pan: m.pan,
        exp: m.exp !== false,
      }, bus, voice);
      if (end > maxEnd) maxEnd = end;
    }
    return maxEnd;
  }

  // Real-life physically-based ray-traced PBR wall-reflection slapbacks + tiled chamber bloom tail!
  // Uses live ray-traced wall distances (dt = 2d/343), stereo wall directions, and per-wall PBR material
  // brightness (glazed tile = crisp 10 kHz slap; steel = metallic modal shimmer; wood = warm; carpet = soft!).
  function playChamberEcho(t, opts, bus, voice) {
    const refl = clamp(1 - roomSoft * 0.72, 0.20, 1.0);
    const scale = clamp(Math.pow(roomSize / 16, 0.52), 0.45, 2.35);
    const level = (opts.gain ?? 0.36) * refl;
    if (level < 0.02) return;
    const tapsWanted = Math.min(opts.taps ?? 4, compact ? 2 : 5);
    const baseCut = Math.min(opts.cut ?? 4400, pbrProfile.hfCutHz);
    const baseDec = (opts.dec ?? 0.18) * (0.72 + 0.48 * scale);
    const side0 = rng() < 0.5 ? -1 : 1;
    const buf = opts.buf || bufs.pink;

    if (pbrProfile.solved) {
      if (!pbrProfile.taps.length) return;
      const n = Math.min(tapsWanted, pbrProfile.taps.length);
      for (let i = 0; i < n; i++) {
        const tap = pbrProfile.taps[i];
        const dt = tap.dt;
        const g = level * clamp(tap.gain * 1.45, 0, 1.15) * Math.pow(0.76, i);
        const cut = safeF(Math.min(opts.cut ?? 6400, tap.hfCut) * Math.pow(0.72, i));
        const dec = baseDec * (0.85 + i * 0.36);
        playNoise(buf, t + dt, {
          filter: 'bandpass',
          freq: cut,
          freqEnd: Math.max(180, cut * 0.34),
          freqDur: dec,
          q: 0.72 + (tap.metal || 0) * 1.4 + i * 0.12,
          atk: 0.003 + i * 0.003,
          dec,
          gain: g,
          pan: tap.pan,
        }, bus, voice);
      }
      // Subtle metallic wall modal ring if ray-traced walls are brushed steel/grate
      if (pbrProfile.metalRing > 0.22 && level > 0.18) {
        playFM(t + 0.026, {
          freq: jit(920, 0.09),
          ratio: 2.42,
          index: 280,
          indexDur: 0.055,
          atk: 0.006,
          dec: 0.14,
          gain: level * pbrProfile.metalRing * 0.16,
          pan: side0 * 0.42,
        }, bus, voice);
      }
    } else {
      const times = [0.026, 0.062, 0.118, 0.194, 0.295];
      const pans = [0.62, -0.68, 0.48, -0.54, 0.32];
      for (let i = 0; i < Math.min(tapsWanted, times.length); i++) {
        const dt = times[i] * scale * r(0.92, 1.10);
        const g = level * Math.pow(0.66, i) * r(0.90, 1.10);
        const cut = safeF(baseCut * Math.pow(0.62, i) * (1 - roomSoft * 0.42));
        const dec = baseDec * (1 + i * 0.40);
        playNoise(buf, t + dt, {
          filter: 'bandpass',
          freq: cut,
          freqEnd: Math.max(170, cut * 0.36),
          freqDur: dec,
          q: 0.72 + i * 0.14,
          atk: 0.003 + i * 0.004,
          dec,
          gain: g,
          pan: side0 * pans[i],
        }, bus, voice);
      }
    }
    // Deep reverberant chamber tail swell (stereo-spread across opposite walls)
    if (opts.hallTail) {
      const tailDur = clamp((opts.tailDur ?? 0.65) * (0.72 + 0.44 * scale) * (1 - roomSoft * 0.38), 0.26, 1.55);
      const tailCut = safeF(Math.min(opts.tailCut ?? 1150, pbrProfile.hfCutHz * 0.45));
      playNoise(bufs.brown, t + 0.042 * scale, {
        filter: 'lowpass',
        freq: tailCut,
        freqEnd: 135,
        freqDur: tailDur,
        q: 0.65,
        atk: 0.022,
        dec: tailDur,
        gain: level * (opts.hallTailGain ?? 0.72),
        pan: -side0 * 0.34,
      }, bus, voice);
      playNoise(bufs.pink, t + 0.058 * scale, {
        filter: 'bandpass',
        freq: safeF(tailCut * 1.45),
        freqEnd: 260,
        freqDur: tailDur * 0.85,
        q: 0.85,
        atk: 0.030,
        dec: tailDur * 0.88,
        gain: level * (opts.hallTailGain ?? 0.72) * 0.52 * pbrProfile.brightness,
        pan: side0 * 0.38,
      }, bus, voice);
    }
  }

  // Dual-formant glottal + breath + false-cord vocal synthesizer (monsters, bosses, groans, pain)
  function playVoice(t, opts, bus, voice) {
    const t0 = safeT(t);
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    const dur = Math.max(0.05, opts.dur || 0.5);
    if (opts.fPts && opts.fPts.length) {
      osc.frequency.setValueAtTime(safeF(opts.f0), t0);
      let last = 0;
      for (let i = 0; i < opts.fPts.length; i++) {
        const dt = Math.max(last + 0.005, opts.fPts[i][0]);
        osc.frequency.exponentialRampToValueAtTime(safeF(opts.fPts[i][1]), t0 + dt);
        last = dt;
      }
    } else {
      osc.frequency.setValueAtTime(safeF(opts.f0), t0);
      if (opts.f1 != null) osc.frequency.exponentialRampToValueAtTime(safeF(opts.f1), t0 + dur);
    }

    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(Math.max(0.2, opts.vibRate || 4.5), t0);
    const lfoG = ctx.createGain();
    lfoG.gain.setValueAtTime(opts.vibDepth || 3, t0);
    lfo.connect(lfoG);
    lfoG.connect(osc.frequency);

    const sawG = ctx.createGain();
    sawG.gain.setValueAtTime(clamp(opts.sawGain ?? 0.52, 0, 1.2), t0);
    osc.connect(sawG);

    const breath = ctx.createBufferSource();
    breath.buffer = bufs.pink;
    breath.loop = true;
    const breathG = ctx.createGain();
    breathG.gain.setValueAtTime(clamp(opts.breath ?? 0.28, 0, 1.2), t0);
    breath.connect(breathG);

    const f1 = ctx.createBiquadFilter();
    f1.type = 'bandpass';
    rampFreq(f1.frequency, t0, opts.F1 || 360, { freqPts: opts.F1Pts, freqEnd: opts.F1End, freqDur: dur }, dur);
    f1.Q.setValueAtTime(clamp(opts.Q1 || 4.2, 0.5, 16), t0);

    const f2 = ctx.createBiquadFilter();
    f2.type = 'bandpass';
    rampFreq(f2.frequency, t0, opts.F2 || 820, { freqPts: opts.F2Pts, freqEnd: opts.F2End, freqDur: dur }, dur);
    f2.Q.setValueAtTime(clamp(opts.Q2 || 5.2, 0.5, 16), t0);

    const f1G = ctx.createGain();
    f1G.gain.setValueAtTime(opts.g1 ?? 0.72, t0);
    const f2G = ctx.createGain();
    f2G.gain.setValueAtTime(opts.g2 ?? 0.34, t0);

    sawG.connect(f1); sawG.connect(f2);
    breathG.connect(f1); breathG.connect(f2);
    f1.connect(f1G); f2.connect(f2G);

    const vGain = ctx.createGain();
    const end = opts.pts
      ? envShape(vGain, t0, opts.pts)
      : envAR(vGain, t0, opts.atk ?? 0.04, opts.dec ?? dur, opts.gain ?? 0.45, opts.exp !== false);

    f1G.connect(vGain); f2G.connect(vGain);
    if (opts.F3) {
      const f3 = ctx.createBiquadFilter();
      f3.type = 'bandpass';
      rampFreq(f3.frequency, t0, opts.F3, { freqPts: opts.F3Pts, freqEnd: opts.F3End, freqDur: dur }, dur);
      f3.Q.setValueAtTime(clamp(opts.Q3 || 5.0, 0.5, 16), t0);
      const f3G = ctx.createGain();
      f3G.gain.setValueAtTime(opts.g3 ?? 0.24, t0);
      sawG.connect(f3); breathG.connect(f3);
      f3.connect(f3G); f3G.connect(vGain);
      voice.nodes.push(f3, f3G);
    }
    connectMaybePan(vGain, bus, opts.pan, t0, voice);

    if (opts.rattleDepth) {
      const rat = ctx.createOscillator();
      rat.type = 'sine';
      rat.frequency.setValueAtTime(Math.max(4, opts.rattleRate || 22), t0);
      const ratG = ctx.createGain();
      ratG.gain.setValueAtTime(opts.rattleDepth, t0);
      rat.connect(ratG);
      ratG.connect(osc.frequency);
      rat.start(t0);
      rat.stop(end + 0.015);
      voice.nodes.push(rat, ratG);
      voice.sources.push(rat);
    }

    osc.start(t0);
    lfo.start(t0);
    breath.start(t0, rng() * Math.max(0.01, (bufs.pink.duration || 2) - 0.2));
    osc.stop(end + 0.015);
    lfo.stop(end + 0.015);
    breath.stop(end + 0.015);
    voice.nodes.push(osc, lfo, lfoG, sawG, breath, breathG, f1, f2, f1G, f2G, vGain);
    voice.sources.push(osc, lfo, breath);
    if (end + 0.02 > voice.endAt) voice.endAt = end + 0.02;
    return end;
  }

  // Physically modeled multi-bubble Minnaert chirp cluster (ascending f(t) = f0*(1 + k*t) with Poisson timing & stereo spread)
  function playBubbles(t, count, fLo, fHi, span, gain, bus, voice, stereoSpread = 0.48) {
    const n = clamp(count | 0, 1, compact ? 4 : 10);
    const minRadius = minnaertRadiusMm(fHi);
    const maxRadius = minnaertRadiusMm(fLo);
    let cursor = t + r(0.006, 0.018);
    const meanGap = span / (n + 0.5);
    for (let i = 0; i < n; i++) {
      if (i > 0) {
        // Exponential / Poisson inter-arrival timing for natural irregular bubble bursts
        cursor += Math.min(span * 0.55, -Math.log(Math.max(0.05, rng())) * meanGap * 0.72);
      }
      const f0 = minnaertFrequency(r(minRadius, maxRadius), waterDepthM);
      const d = r(0.022, 0.058);
      const pan = stereoSpread > 0 ? r(-stereoSpread, stereoSpread) : 0;
      playTone(cursor, {
        type: 'sine',
        freq: f0,
        freqEnd: Math.min(3400, f0 * r(1.42, 1.88)),
        freqDur: d * 1.35,
        atk: 0.002,
        dec: d,
        gain: gain * r(0.55, 1.10),
        pan,
      }, bus, voice);
    }
  }

  // Natural heel-to-toe dual-envelope sole roll scaled by walking/running pace
  function sole(t, vol, buf, freq, q, gain, roll, bus, voice) {
    const pace = clamp((vol - 0.15) / 0.31, 0, 1);
    const toe = r(0.052, 0.078) * (1.22 - 0.55 * pace);
    const peak = gain * r(0.86, 1.06);
    const f = jit(freq, 0.13) * (0.78 + pace * 0.30);
    playNoise(buf, t, {
      filter: 'bandpass', freq: f, q,
      freqPts: [[toe * 0.68, f * 0.58], [toe, f * r(0.86, 1.32)], [toe + roll, f * 0.42]],
      pts: [[0.003, peak], [0.012, peak * 0.28], [toe * 0.8, peak * 0.05],
            [toe, peak * r(0.28, 0.58)], [toe + roll * 0.38, peak * 0.12], [toe + roll, 0]],
    }, bus, voice);
  }

  // Physically decaying bouncing debris/shell casing with stereo spread
  function scatter(t, freq, gain, bus, voice, pan = 0, impact = null) {
    const pts = [];
    let dt = 0, flight = r(0.064, 0.098), level = gain;
    const rebound = r(0.55, 0.70) * (impact ? impact.hardness : 1);
    for (let i = 0; i < 4 && flight >= 0.009; i++) {
      const end = dt + Math.min(0.042, flight * 0.92);
      pts.push([dt + 0.002, level], [dt + 0.007, level * 0.30], [end, 0]);
      dt += flight;
      flight *= rebound;
      level *= rebound * r(0.84, 1.04);
    }
    const p = pan || r(-0.42, 0.42);
    playNoise(bufs.crackle, t, { filter: 'bandpass', freq, q: 2.8, pts, pan: p }, bus, voice);
    playTone(t, { freq: freq * r(0.68, 0.84), pts: pts.map(([s, g]) => [s, g * 0.28]), pan: p }, bus, voice);
    if (!compact) playTone(t, { freq: freq * r(1.18, 1.38), pts: pts.map(([s, g]) => [s, g * 0.14]), pan: p * 0.8 }, bus, voice);
  }

  // A falling shell excites the brass and the floor separately. Softer surfaces
  // shorten the intervals between bounces, water arrests the shell on impact.
  function casingImpact(t, vol, voice, pan) {
    const floor = resolvePbrMaterial(voice.floorMaterial ?? pbrProfile.floorMaterial);
    const hit = floor.impactTimbre ?? resolvePbrMaterial('concrete').impactTimbre;
    const bus = makeBus(t, vol, voice);
    if (hit.family === 'water') {
      playNoise(bufs.water, t, { freq: 1820, freqEnd: 480, q: 0.9, dec: 0.12, gain: 0.82, pan }, bus, voice);
      playTone(t, { freq: hit.resonantHz, freqEnd: 160, freqDur: 0.035, dec: 0.08, gain: 0.32, pan }, bus, voice);
      playBubbles(t + 0.008, 3, 620, 1600, 0.11, 0.20, bus, voice, 0.18);
      return;
    }
    const brass = jit(3950, 0.08);
    scatter(t, brass, 0.60 * hit.brightness, bus, voice, pan, hit);
    playTone(t, { freq: hit.resonantHz, dec: hit.decayMs / 1000, gain: 0.34 * hit.hardness, pan }, bus, voice);
    if (!compact) {
      playTone(t, { freq: brass * 0.82, dec: 0.072 * hit.hardness, gain: 0.23 * hit.brightness, pan }, bus, voice);
    }
  }

  let nextBrass = 0;
  function brassCasing(t, vol, voice) {
    if (vol < 0.65 || t < nextBrass) return;
    nextBrass = t + 0.22;
    casingImpact(t + r(0.28, 0.42), vol * 0.64, voice, r(0.28, 0.56));
  }

  // --- Weapons: VERY, VERY LOUD, CLOSE, VISCERAL & REALISTIC + PBR RAY-TRACED CHAMBER ECHOES ---
  // Uses independent close direct punch (1.40..1.65x) + hot chamber reverb send (1.10..1.45x) +
  // 4-5 discrete stereo wall-reflection slapbacks so firing inside a tiled hall or stone cavern BOOMS like real life!
  function discharge(t, vol, kind, voice) {
    const vIdx = nextRR(`gun${kind}`, 4);
    const toneShift = [0.96, 1.0, 1.05, 0.92][vIdx];
    if (kind === 0) {
      // Pistol: razor 2.5ms supersonic gunpowder crack + chest sub-punch + hot barrel bark + 3-mode metallic slide clack + PBR chamber echo + brass
      const bus = makeBus(t, vol, voice, null, { directGain: 1.48, roomGain: 1.15 });
      // 1. Razor 2.5ms gunpowder impulse snap (present & crisp on laptop/iPad/headphones)
      playNoise(bufs.gunpowder, t, { filter: 'bandpass', freq: jit(2650 * toneShift, 0.07), freqEnd: 820, freqDur: 0.032, q: 0.72, atk: 0.001, dec: 0.036, gain: 1.12 }, bus, voice);
      playNoise(bufs.white, t, { filter: 'highpass', freq: jit(1850, 0.07), atk: 0.001, dec: 0.014, gain: 0.72 }, bus, voice);
      // 2. Heavy chest-thumping low-end punch (135 -> 40 Hz) + saturated barrel bark
      playTone(t, { type: 'triangle', freq: jit(138 * toneShift, 0.05), freqEnd: 38, freqDur: 0.068, atk: 0.001, dec: 0.095, gain: 0.96 }, bus, voice);
      playTone(t, { type: 'sawtooth', freq: jit(370 * toneShift, 0.05), freqEnd: 112, freqDur: 0.042, filter: 'bandpass', filterFreq: jit(1180, 0.07), filterQ: 1.35, atk: 0.001, dec: 0.052, gain: 0.56 }, bus, voice);
      // 3. Muzzle pressure blast wave
      playNoise(bufs.pink, t + 0.002, { filter: 'lowpass', freq: jit(2800, 0.07), freqEnd: 290, freqDur: 0.14, atk: 0.002, dec: 0.16, gain: 0.92 }, bus, voice);
      // 4. Crisp 3-mode metallic slide/chamber clack (1.4 kHz / 3.1 kHz / 5.6 kHz)
      const slideT = t + r(0.026, 0.038);
      playModal(slideT, [
        { f: jit(1440, 0.05), dec: 0.028, g: 0.28, pan: 0.12 },
        { f: jit(3140, 0.05), dec: 0.020, g: 0.22, pan: 0.16 },
        { f: jit(5580, 0.05), dec: 0.012, g: 0.14, pan: 0.18 },
      ], bus, voice);
      playFM(slideT, { freq: jit(740, 0.06), ratio: 2.74, index: 780, indexDur: 0.016, atk: 0.001, dec: 0.030, gain: 0.26, pan: 0.14 }, bus, voice);
      // 5. Real-life stereo PBR wall slapbacks + cavernous hall bloom
      playChamberEcho(t, { gain: 0.56, taps: 4, cut: 4800, dec: 0.19, hallTail: true, tailDur: 0.64, tailCut: 1350, hallTailGain: 0.76, buf: bufs.pink }, bus, voice);
      brassCasing(t, vol, voice);
    } else if (kind === 1) {
      // Heavy Rifle / Shotgun: THUNDEROUS DOOM/Half-Life close cannon slam + wide supersonic blast + bolt/pump rack + massive chamber echoes!
      const bus = makeBus(t, vol, voice, null, { directGain: 1.62, roomGain: 1.40 });
      // 1. Blistering 3ms gunpowder shockwave crack
      playNoise(bufs.gunpowder, t, { filter: 'bandpass', freq: jit(2200 * toneShift, 0.07), freqEnd: 540, freqDur: 0.055, q: 0.65, atk: 0.001, dec: 0.062, gain: 1.25 }, bus, voice);
      playNoise(bufs.white, t, { filter: 'highpass', freq: jit(1500, 0.07), atk: 0.001, dec: 0.022, gain: 0.82 }, bus, voice);
      // 2. Massive chest-slamming sub punch (124 -> 26 Hz) + hot harmonic barrel roar
      playTone(t, { type: 'sine', freq: jit(124 * toneShift, 0.05), freqEnd: 26, freqDur: 0.16, atk: 0.001, dec: 0.24, gain: 1.15 }, bus, voice);
      playTone(t, { type: 'sawtooth', freq: jit(295 * toneShift, 0.05), freqEnd: 74, freqDur: 0.078, filter: 'lowpass', filterFreq: 1450, filterQ: 1.2, atk: 0.001, dec: 0.095, gain: 0.64 }, bus, voice);
      // 3. Stereo-widened muzzle boom wave
      playNoise(bufs.pink, t, { filter: 'lowpass', freq: jit(3200, 0.07), freqEnd: 210, freqDur: 0.28, atk: 0.002, dec: 0.34, gain: 1.08, pan: -0.10 }, bus, voice);
      playNoise(bufs.gunpowder, t + 0.003, { filter: 'bandpass', freq: jit(1420, 0.08), freqEnd: 340, freqDur: 0.14, q: 0.72, atk: 0.002, dec: 0.15, gain: 0.78, pan: 0.10 }, bus, voice);
      // 4. Heavy steel chamber bolt / pump action rack (distinct metallic modes)
      const p1 = t + r(0.24, 0.28);
      const p2 = p1 + r(0.11, 0.14);
      playNoise(bufs.crackle, p1, { filter: 'bandpass', freq: jit(1620, 0.07), q: 2.2, atk: 0.002, dec: 0.042, gain: 0.36, pan: 0.15 }, bus, voice);
      playModal(p2, [
        { f: jit(1380, 0.05), dec: 0.036, g: 0.32, pan: 0.18 },
        { f: jit(3080, 0.05), dec: 0.024, g: 0.24, pan: 0.20 },
        { f: jit(5420, 0.05), dec: 0.014, g: 0.16, pan: 0.22 },
      ], bus, voice);
      playFM(p2, { freq: jit(540, 0.06), ratio: 2.66, index: 620, indexDur: 0.022, atk: 0.002, dec: 0.045, gain: 0.30, pan: 0.16 }, bus, voice);
      // 5. Huge 5-tap PBR chamber echo blast bouncing down tiled halls
      playChamberEcho(t, { gain: 0.74, taps: 5, cut: 5200, dec: 0.24, hallTail: true, tailDur: 0.88, tailCut: 1500, hallTailGain: 0.90, buf: bufs.pink }, bus, voice);
      brassCasing(t + 0.10, vol, voice);
    } else if (kind === 2) {
      // Old Pistol / Rapid Auto: vicious tight gunpowder bark + crisp mechanical action + snappy chamber slapback
      const bus = makeBus(t, vol, voice, null, { directGain: 1.44, roomGain: 1.05 });
      playNoise(bufs.gunpowder, t, { filter: 'bandpass', freq: jit(2450 * toneShift, 0.08), freqEnd: 680, freqDur: 0.038, q: 0.78, atk: 0.001, dec: 0.044, gain: 1.08 }, bus, voice);
      playNoise(bufs.white, t, { filter: 'highpass', freq: jit(1950, 0.08), atk: 0.001, dec: 0.014, gain: 0.68 }, bus, voice);
      playTone(t, { type: 'triangle', freq: jit(156 * toneShift, 0.06), freqEnd: 46, freqDur: 0.052, atk: 0.001, dec: 0.072, gain: 0.92 }, bus, voice);
      playTone(t, { type: 'sawtooth', freq: jit(420 * toneShift, 0.06), freqEnd: 128, freqDur: 0.032, filter: 'bandpass', filterFreq: 1320, filterQ: 1.4, atk: 0.001, dec: 0.040, gain: 0.48 }, bus, voice);
      playModal(t + 0.022, [
        { f: jit(1520, 0.06), dec: 0.022, g: 0.24, pan: 0.12 },
        { f: jit(3280, 0.06), dec: 0.015, g: 0.18, pan: 0.16 },
      ], bus, voice);
      playChamberEcho(t, { gain: 0.48, taps: 4, cut: 4400, dec: 0.16, hallTail: true, tailDur: 0.52, tailCut: 1200, hallTailGain: 0.65 }, bus, voice);
      brassCasing(t, vol, voice);
    } else {
      // Stick Grenade Launch / Heavy Cannon: steel pin/breech clank + deep chest mortar thump + pressurized launch + chamber boom
      const bus = makeBus(t, vol, voice, null, { directGain: 1.54, roomGain: 1.32 });
      playModal(t, [
        { f: jit(1460, 0.05), dec: 0.035, g: 0.28 },
        { f: jit(3120, 0.05), dec: 0.022, g: 0.20 },
      ], bus, voice);
      playFM(t, { freq: jit(215 * toneShift, 0.06), ratio: 2.74, index: 420, indexDur: 0.038, atk: 0.002, dec: 0.075, gain: 0.42 }, bus, voice);
      playTone(t + 0.003, { type: 'sine', freq: jit(106 * toneShift, 0.05), freqEnd: 23, freqDur: 0.26, atk: 0.002, dec: 0.34, gain: 1.12 }, bus, voice);
      playNoise(bufs.gunpowder, t + 0.003, { filter: 'lowpass', freq: jit(1650, 0.08), freqEnd: 160, freqDur: 0.32, atk: 0.003, dec: 0.38, gain: 1.05 }, bus, voice);
      playNoise(bufs.pink, t + 0.012, {
        filter: 'bandpass', freq: jit(640, 0.08),
        freqPts: [[0.06, jit(1420, 0.08)], [0.34, jit(260, 0.08)]],
        q: 1.35, pts: [[0.016, 0.54], [0.09, 0.62], [0.36, 0]],
      }, bus, voice);
      playChamberEcho(t, { gain: 0.66, taps: 4, cut: 3600, dec: 0.24, hallTail: true, tailDur: 0.80, tailCut: 1100, hallTailGain: 0.84 }, bus, voice);
    }
  }

  function shatter(t, vol, voice, glass) {
    const bus = makeBus(t, vol * 1.28, voice);
    const { modalProfile: modes, impactTimbre: hit } = resolvePbrMaterial(glass ? 'glass' : 'planks');
    // Break the panel first, then let individual fragments scatter and settle.
    playNoise(bufs.gunpowder, t, {
      filter: 'lowpass', freq: hit.resonantHz * 4, freqEnd: hit.resonantHz, dec: 0.12, gain: 0.88,
    }, bus, voice);
    playNoise(bufs.crackle, t + 0.008, {
      freq: hit.resonantHz * 2, q: 1.2, pts: [[0.008, 1.1], [0.052, 0.7], [0.19, 0]],
    }, bus, voice);
    const fundamental = jit(modes.baseHz, 0.06);
    for (let i = 0; i < (compact ? 2 : 3); i++) {
      playTone(t, {
        freq: fundamental * modes.ratios[i], dec: hit.decayMs * 0.0016 / (1 + i * 0.4),
        gain: 0.48 / (i + 1), pan: r(-0.2, 0.2),
      }, bus, voice);
    }
    for (let i = 0; i < (compact ? 1 : 3); i++) {
      const fall = r(0.055, 0.11) + 0.072 * i;
      scatter(t + fall, hit.resonantHz * r(1.4, 2.4), 0.58 / (i + 1), bus, voice, r(-0.6, 0.6), hit);
    }
  }

  // --- Complete Studio-Grade SFX Registry ---
  const sounds = {
    // ── Weapons & Combat ──
    gun0(t, vol, v) { discharge(t, vol, 0, v); },
    gun1(t, vol, v) { discharge(t, vol, 1, v); },
    gun2(t, vol, v) { discharge(t, vol, 2, v); },
    gun3(t, vol, v) { discharge(t, vol, 3, v); },

    shell_casing(t, vol, v) { casingImpact(t, vol, v, r(-0.18, 0.18)); },
    crate_shatter(t, vol, v) { shatter(t, vol, v, false); },
    target_shatter(t, vol, v) { shatter(t, vol, v, true); },

    secret_cache(t, vol, v) {
      const bus = makeBus(t, vol * 1.12, v);
      // The spring latch strikes the crystal. Close modes beat against each
      // other as a single decaying strike, without a sequence of notes.
      playFM(t, { freq: jit(310), ratio: 2.57, index: 680, indexDur: 0.025, dec: 0.12, gain: 0.48 }, bus, v);
      playNoise(bufs.crackle, t, { freq: 1540, dec: 0.11, gain: 0.54 }, bus, v);
      const modes = resolvePbrMaterial('crystal').modalProfile;
      const f = jit(modes.baseHz * 0.5, 0.018);
      const strike = t + r(0.027, 0.045);
      playModal(strike, [
        { f, dec: 1.34, g: 0.33, pan: -0.16 },
        { f: f + 3.6, dec: 1.06, g: 0.20, pan: 0.16 },
        { f: f * modes.ratios[1], dec: 0.72, g: 0.16 },
        { f: f * modes.ratios[2], dec: 0.38, g: 0.09 },
      ], bus, v);
    },

    waypoint_ping(t, vol, v, kind) {
      // Distance, occlusion and azimuth are applied before the room send.
      // A sonar transducer rings briefly after each swept pulse.
      const [freq, end, count, gap] = WAYPOINTS[kind];
      const bus = makeBus(t, vol, v);
      const arrival = t + v.distance / (pbrProfile.solved?.speedOfSound ?? 343.42);
      for (let i = 0; i < count; i++) {
        const start = arrival + gap * i;
        playTone(start, { freq, freqEnd: end, freqDur: 0.065, atk: 0.006, dec: 0.24, gain: 0.46 }, bus, v);
        playTone(start, { freq: freq * 2.07, atk: 0.003, dec: 0.068, gain: 0.12 }, bus, v);
      }
    },

    grenade_pin(t, vol, v) {
      const bus = makeBus(t, vol, v, null, { directGain: 1.15, roomGain: 0.32 });
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(2650, 0.08), q: 3.0, atk: 0.002, dec: 0.032, gain: 0.36 }, bus, v);
      playFM(t + 0.016, { freq: jit(1520, 0.07), ratio: 2.38, index: 920, indexDur: 0.025, atk: 0.002, dec: 0.095, gain: 0.38 }, bus, v);
      playModal(t + 0.072, [
        { f: jit(2480, 0.06), dec: 0.11, g: 0.24, pan: 0.14 },
        { f: jit(3860, 0.06), dec: 0.065, g: 0.14, pan: 0.18 },
      ], bus, v);
    },

    grenade_bounce(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.50);
      playTone(t, { type: 'sine', freq: jit(178, 0.09), freqEnd: 80, freqDur: 0.032, atk: 0.002, dec: 0.044, gain: 0.42 }, bus, v);
      playFM(t, { freq: jit(560, 0.09), ratio: 2.46, index: 520, indexDur: 0.024, atk: 0.002, dec: 0.068, gain: 0.36 }, bus, v);
      scatter(t + 0.045, jit(1480, 0.12), 0.24, bus, v);
    },

    boom(t, vol, v) {
      // SEISMIC 4-STAGE GRENADE DETONATION: razor shockwave + sub-45 Hz earth drop + wide mid crunch + stereo stone debris + massive hall tail!
      const bus = makeBus(t, vol, v, null, { directGain: 1.65, roomGain: 1.55 });
      // Stage 1: Supersonic pressure wave crack
      playNoise(bufs.gunpowder, t, { filter: 'bandpass', freq: jit(1950, 0.08), freqEnd: 420, freqDur: 0.085, q: 0.65, atk: 0.001, dec: 0.095, gain: 1.28 }, bus, v);
      playNoise(bufs.white, t, { filter: 'highpass', freq: jit(1350, 0.08), atk: 0.001, dec: 0.032, gain: 0.88 }, bus, v);
      // Stage 2: Sub-45 Hz seismic shockwave drop
      playTone(t, { type: 'sine', freq: jit(84, 0.06), freqEnd: 19, freqDur: 0.44, atk: 0.002, dec: 0.56, gain: 1.22 }, bus, v);
      playTone(t + 0.004, { type: 'sawtooth', freq: jit(168, 0.06), freqEnd: 42, freqDur: 0.18, filter: 'lowpass', filterFreq: 680, atk: 0.002, dec: 0.22, gain: 0.56 }, bus, v);
      // Stage 3: Wide stereo fireball & concrete crunch
      playNoise(bufs.brown, t, { filter: 'lowpass', freq: jit(1450, 0.08), freqEnd: 115, freqDur: 0.88, atk: 0.003, dec: 0.98, gain: 1.15, pan: -0.18 }, bus, v);
      playNoise(bufs.pink, t + 0.008, { filter: 'bandpass', freq: jit(1180, 0.09), freqEnd: 240, freqDur: 0.64, q: 0.72, atk: 0.004, dec: 0.72, gain: 0.88, pan: 0.20 }, bus, v);
      playNoise(bufs.crackle, t + 0.018, { filter: 'bandpass', freq: jit(1680, 0.10), freqEnd: 380, freqDur: 0.56, q: 0.88, atk: 0.004, dec: 0.64, gain: 0.76, pan: -0.26 }, bus, v);
      // Stage 4: Cascading stereo masonry debris + huge 5-tap PBR chamber roar
      scatter(t + r(0.14, 0.24), jit(1720, 0.14), 0.34, bus, v, -0.52);
      scatter(t + r(0.24, 0.38), jit(1380, 0.14), 0.28, bus, v, 0.56);
      playChamberEcho(t, { gain: 0.86, taps: 5, cut: 4200, dec: 0.30, hallTail: true, tailDur: 1.25, tailCut: 1250, hallTailGain: 1.0 }, bus, v);
    },

    melee(t, vol, v) {
      // Tactile sweeping air-cut Doppler whoosh + subtle steel air-shear
      const bus = makeBus(t, vol, v, null, { directGain: 1.15, roomGain: 0.42 });
      const dur = r(0.19, 0.25);
      playNoise(bufs.pink, t, {
        filter: 'bandpass', freq: jit(280, 0.08),
        freqPts: [[dur * 0.36, jit(1480, 0.08)], [dur, jit(290, 0.08)]],
        q: 1.75, pts: [[dur * 0.20, 0.46], [dur * 0.44, 0.72], [dur, 0]],
        pan: -0.18,
      }, bus, v);
      playNoise(bufs.white, t + 0.015, {
        filter: 'bandpass', freq: jit(2150, 0.1), freqEnd: 640, freqDur: dur * 0.8,
        q: 1.35, pts: [[dur * 0.30, 0.38], [dur * 0.85, 0]],
        pan: 0.18,
      }, bus, v);
      playTone(t + 0.01, { type: 'sine', freq: jit(152, 0.08), freqEnd: 64, freqDur: dur * 0.7, atk: 0.012, dec: dur * 0.7, gain: 0.34 }, bus, v);
    },

    axe_swing(t, vol, v) {
      // Heavy forged-axe cleave whoosh with steel edge whistle & stereo sweep
      const bus = makeBus(t, vol, v, null, { directGain: 1.22, roomGain: 0.48 });
      const dur = r(0.24, 0.30);
      playNoise(bufs.pink, t, {
        filter: 'bandpass', freq: jit(220, 0.08),
        freqPts: [[dur * 0.40, jit(1180, 0.08)], [dur, jit(240, 0.08)]],
        q: 1.85, pts: [[dur * 0.22, 0.52], [dur * 0.46, 0.78], [dur, 0]],
        pan: -0.22,
      }, bus, v);
      playFM(t + 0.025, {
        freq: jit(820, 0.08), freqEnd: jit(440, 0.08), freqDur: dur * 0.7,
        ratio: 2.32, index: 220, indexDur: 0.06,
        pts: [[dur * 0.34, 0.18], [dur * 0.8, 0]],
        pan: 0.22,
      }, bus, v);
      playTone(t + 0.01, { type: 'sine', freq: jit(128, 0.08), freqEnd: 50, freqDur: dur * 0.8, atk: 0.018, dec: dur * 0.8, gain: 0.42 }, bus, v);
    },

    melee_hit(t, vol, v) {
      // VISCERAL heavy cleaving impact: chest sub punch + meaty low-mid crunch + forged steel resonance + chamber slap
      const bus = makeBus(t, vol, v, null, { directGain: 1.48, roomGain: 0.85 });
      playTone(t, { type: 'triangle', freq: jit(152, 0.07), freqEnd: 34, freqDur: 0.095, atk: 0.001, dec: 0.13, gain: 0.96 }, bus, v);
      playNoise(bufs.gunpowder, t, { filter: 'bandpass', freq: jit(1650, 0.09), freqEnd: 320, freqDur: 0.085, q: 0.9, atk: 0.001, dec: 0.095, gain: 0.86 }, bus, v);
      playNoise(bufs.crackle, t + 0.002, { filter: 'bandpass', freq: jit(2250, 0.1), q: 1.6, atk: 0.002, dec: 0.055, gain: 0.58, pan: 0.14 }, bus, v);
      playFM(t, { freq: jit(440, 0.08), ratio: 2.68, index: 580, indexDur: 0.026, atk: 0.002, dec: 0.072, gain: 0.34, pan: -0.14 }, bus, v);
      playChamberEcho(t, { gain: 0.36, taps: 3, cut: 3400, dec: 0.14 }, bus, v);
    },

    hit(t, vol, v) {
      // Crisp, punchy visceral hitmarker confirmation (zero arcade beep!)
      const bus = makeBus(t, vol, v, null, { directGain: 1.24, roomGain: 0.22 });
      playTone(t, { type: 'triangle', freq: jit(176, 0.06), freqEnd: 46, freqDur: 0.048, atk: 0.001, dec: 0.062, gain: 0.68 }, bus, v);
      playNoise(bufs.pink, t, { filter: 'lowpass', freq: jit(1520, 0.08), freqEnd: 320, freqDur: 0.052, atk: 0.001, dec: 0.060, gain: 0.62 }, bus, v);
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(2250, 0.08), q: 1.8, atk: 0.001, dec: 0.022, gain: 0.44 }, bus, v);
    },

    crit(t, vol, v) {
      // Devastating critical strike / headshot: heavy bone-thump + razor crunch + stereo harmonic confirmation ring
      const bus = makeBus(t, vol, v, null, { directGain: 1.38, roomGain: 0.42 });
      playTone(t, { type: 'sine', freq: jit(146, 0.06), freqEnd: 36, freqDur: 0.080, atk: 0.001, dec: 0.105, gain: 0.84 }, bus, v);
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(2550, 0.08), q: 1.7, atk: 0.001, dec: 0.046, gain: 0.62 }, bus, v);
      playModal(t + 0.003, [
        { f: jit(1560, 0.04), dec: 0.085, g: 0.34, pan: -0.22 },
        { f: jit(2340, 0.04), dec: 0.068, g: 0.26, pan: 0.22 },
        { f: jit(3120, 0.04), dec: 0.045, g: 0.14, pan: 0.0 },
      ], bus, v);
    },

    // Tactile multi-stage magazine & bolt reload suite (individually callable OR full 3-stage `reload`)
    reload_mag_out(t, vol, v) {
      const bus = makeBus(t, vol, v, null, { directGain: 1.18, roomGain: 0.24 });
      // Thumb catch click + metallic magazine rail slide-out
      playFM(t, { freq: jit(860, 0.06), ratio: 2.62, index: 620, indexDur: 0.015, atk: 0.001, dec: 0.026, gain: 0.32, pan: -0.10 }, bus, v);
      playNoise(bufs.crackle, t + 0.012, { filter: 'bandpass', freq: jit(2150, 0.08), freqEnd: 1180, freqDur: 0.085, q: 2.6, atk: 0.006, dec: 0.090, gain: 0.28, pan: -0.14 }, bus, v);
      playTone(t + 0.018, { type: 'sine', freq: jit(290, 0.07), freqEnd: 165, freqDur: 0.065, atk: 0.005, dec: 0.072, gain: 0.20 }, bus, v);
    },

    reload_mag_in(t, vol, v) {
      const bus = makeBus(t, vol, v, null, { directGain: 1.22, roomGain: 0.28 });
      // Magwell friction guide -> solid palm seat thump + decisive latch lock snap
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(1420, 0.08), freqEnd: 2200, freqDur: 0.055, q: 2.2, atk: 0.004, dec: 0.058, gain: 0.24 }, bus, v);
      playTone(t + 0.048, { type: 'sine', freq: jit(162, 0.06), freqEnd: 62, freqDur: 0.040, atk: 0.001, dec: 0.056, gain: 0.56 }, bus, v);
      playModal(t + 0.052, [
        { f: jit(1180, 0.05), dec: 0.032, g: 0.30, pan: 0.10 },
        { f: jit(2640, 0.05), dec: 0.020, g: 0.20, pan: 0.14 },
      ], bus, v);
    },

    reload_rack(t, vol, v) {
      const bus = makeBus(t, vol, v, null, { directGain: 1.26, roomGain: 0.34 });
      // Spring-loaded steel slide/bolt pull back -> crisp slam home forward
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(1850, 0.07), freqEnd: 2600, freqDur: 0.055, q: 2.5, atk: 0.002, dec: 0.058, gain: 0.34, pan: -0.10 }, bus, v);
      playFM(t + 0.008, { freq: jit(640, 0.06), ratio: 2.74, index: 580, indexDur: 0.022, atk: 0.002, dec: 0.038, gain: 0.24, pan: -0.08 }, bus, v);
      const fwd = t + r(0.078, 0.098);
      playTone(fwd, { type: 'sine', freq: jit(185, 0.06), freqEnd: 74, freqDur: 0.028, atk: 0.001, dec: 0.038, gain: 0.42 }, bus, v);
      playModal(fwd, [
        { f: jit(1480, 0.05), dec: 0.034, g: 0.34, pan: 0.14 },
        { f: jit(3220, 0.05), dec: 0.022, g: 0.24, pan: 0.18 },
        { f: jit(5450, 0.05), dec: 0.012, g: 0.14, pan: 0.20 },
      ], bus, v);
      playChamberEcho(fwd, { gain: 0.18, taps: 2, cut: 3600, dec: 0.09 }, bus, v);
    },

    reload(t, vol, v) {
      // Full tactile 3-stage reload: mag catch eject -> firm mag seat -> crisp steel slide/bolt rack
      sounds.reload_mag_out(t, vol, v);
      const seat = t + r(0.18, 0.22);
      sounds.reload_mag_in(seat, vol, v);
      const rack = seat + r(0.18, 0.22);
      sounds.reload_rack(rack, vol, v);
    },

    empty(t, vol, v) {
      // Crisp dry firing-pin click on an empty steel chamber (round-robin variation)
      const vi = nextRR('empty', 4);
      const bus = makeBus(t, vol, v, null, { directGain: 1.15, roomGain: 0.18 });
      const sh = [0.96, 1.0, 1.05, 0.93][vi];
      playFM(t, { freq: jit(1380 * sh, 0.05), ratio: 2.85, index: 920, indexDur: 0.012, atk: 0.001, dec: 0.022, gain: 0.38 }, bus, v);
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(2950 * sh, 0.07), q: 2.6, atk: 0.001, dec: 0.014, gain: 0.32 }, bus, v);
      playTone(t, { type: 'sine', freq: jit(320 * sh, 0.06), freqEnd: 140, freqDur: 0.014, atk: 0.001, dec: 0.018, gain: 0.20 }, bus, v);
    },
    empty_click(t, vol, v) { sounds.empty(t, vol, v); },

    puff(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.32);
      playTone(t, { type: 'sine', freq: jit(142), freqEnd: 58, freqDur: 0.05, atk: 0.003, dec: 0.062, gain: 0.42 }, bus, v);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(940), freqEnd: 320, freqDur: 0.088, q: 1.4, atk: 0.004, dec: 0.098, gain: 0.46 }, bus, v);
      playNoise(bufs.crackle, t + 0.008, { filter: 'bandpass', freq: jit(1420), q: 1.8, atk: 0.004, dec: 0.075, gain: 0.28 }, bus, v);
    },

    // ── Water, Swimming & Hydro-Slides (stereo Minnaert bubble physics + warm displacement — zero harsh hiss) ──
    underwater_bubbles(t, vol, v) {
      const bus = makeBus(t, vol, v);
      playBubbles(t, 7, 240, 680, 0.46, 0.32, bus, v, 0.52);
    },
    splash(t, vol, v) {
      // Multi-stage pool plunge: buoyant cavity thump + stereo water sheet + Poisson Minnaert bubble chorus + tiled reflections
      const vi = nextRR('splash', 4);
      const bus = makeBus(t, vol, v, null, { directGain: 1.15, roomGain: 0.85 });
      const sh = [0.92, 1.0, 1.09, 0.96][vi];
      // 1. Warm buoyant water displacement plunge (55..118 Hz)
      playTone(t + r(0, 0.003), { type: 'sine', freq: jit(118 * sh, 0.08), freqEnd: 42, freqDur: 0.14, atk: 0.004, dec: 0.18, gain: 0.62 }, bus, v);
      // 2. Stereo-widened silky water curtain (left/right decorrelated water bands, smooth < 3.4 kHz)
      playNoise(bufs.water, t, {
        filter: 'bandpass', freq: jit(1480 * sh, 0.10), freqEnd: 340, freqDur: 0.50,
        q: 0.85, atk: 0.007, dec: 0.56, gain: 0.64, pan: -0.34,
      }, bus, v);
      playNoise(bufs.water, t + r(0.008, 0.018), {
        filter: 'bandpass', freq: jit(1780 / sh, 0.10), freqEnd: 410, freqDur: 0.46,
        q: 0.95, atk: 0.010, dec: 0.52, gain: 0.56, pan: 0.36,
      }, bus, v);
      playNoise(bufs.pink, t + 0.010, {
        filter: 'lowpass', freq: jit(680, 0.09), freqEnd: 210, freqDur: 0.44,
        q: 0.9, atk: 0.014, dec: 0.48, gain: 0.44,
      }, bus, v);
      // 3. Physically modeled Poisson Minnaert rising bubble chorus spread L/R
      playBubbles(t + 0.018, 6, 320, 1180, 0.42, 0.24, bus, v, 0.58);
      playChamberEcho(t, { gain: 0.28, taps: 3, cut: 3600, dec: 0.18 }, bus, v);
    },

    swim_stroke(t, vol, v) {
      // Organic breaststroke pull: warm low-mid underwater water sweep + rhythmic Minnaert bubble trail + gentle surface break
      const vi = nextRR('swim_stroke', 4);
      const side = (vi & 1) ? 0.28 : -0.28;
      const bus = makeBus(t, vol, v, null, { directGain: 1.05, roomGain: 0.62 });
      const dur = r(0.38, 0.50);
      // 1. Warm fluid arm-pull displacement (120 -> 440 -> 180 Hz)
      playNoise(bufs.brown, t, {
        filter: 'bandpass', freq: jit(145, 0.09),
        freqPts: [[dur * 0.38, jit(340, 0.09)], [dur, jit(135, 0.09)]],
        q: 1.15, pts: [[dur * 0.24, 0.44], [dur * 0.56, 0.38], [dur, 0]],
        pan: side,
      }, bus, v);
      // 2. Silky surface water shear (strictly band-limited so zero white-noise fizz!)
      playNoise(bufs.water, t + 0.025, {
        filter: 'bandpass', freq: jit(780, 0.10),
        freqPts: [[dur * 0.45, jit(1420, 0.10)], [dur, jit(460, 0.10)]],
        q: 1.05, pts: [[dur * 0.28, 0.42], [dur * 0.60, 0.34], [dur, 0]],
        pan: -side * 0.7,
      }, bus, v);
      // 3. Rhythmic trailing Minnaert bubble cascade off hands
      playBubbles(t + 0.05, 5, 340, 1080, dur * 0.85, 0.18, bus, v, 0.52);
    },

    tread_water(t, vol, v) {
      // Soft rhythmic buoyant water slosh & gentle ripples while treading
      const vi = nextRR('tread_water', 4);
      const side = (vi & 1) ? 0.24 : -0.24;
      const bus = makeBus(t, vol, v, 0.42);
      const dur = r(0.28, 0.38);
      playNoise(bufs.water, t, {
        filter: 'bandpass', freq: jit(540, 0.12), freqEnd: jit(260, 0.12), freqDur: dur,
        q: 1.2, pts: [[dur * 0.32, 0.30], [dur * 0.68, 0.20], [dur, 0]],
        pan: side,
      }, bus, v);
      playBubbles(t + 0.03, 3, 380, 920, dur * 0.75, 0.12, bus, v, 0.44);
    },

    slide_enter(t, vol, v) {
      // Lush water-slide entry: smooth angled plunge + stereo fiberglass/ceramic hydro-tube formants + Minnaert bubbles
      const bus = makeBus(t, vol, v, null, { directGain: 1.18, roomGain: 0.72 });
      playTone(t, { type: 'sine', freq: jit(124, 0.07), freqEnd: 50, freqDur: 0.15, atk: 0.006, dec: 0.20, gain: 0.54 }, bus, v);
      playNoise(bufs.water, t, {
        filter: 'bandpass', freq: jit(420, 0.09),
        freqPts: [[0.09, jit(1520, 0.08)], [0.48, jit(640, 0.08)]],
        q: 1.0, pts: [[0.018, 0.56], [0.12, 0.64], [0.50, 0]],
        pan: -0.28,
      }, bus, v);
      playNoise(bufs.water, t + 0.012, {
        filter: 'bandpass', freq: jit(560, 0.09),
        freqPts: [[0.11, jit(1740, 0.08)], [0.46, jit(580, 0.08)]],
        q: 1.1, pts: [[0.022, 0.48], [0.14, 0.54], [0.48, 0]],
        pan: 0.30,
      }, bus, v);
      // Dual ceramic/fiberglass hydro-tube tunnel formants (185 Hz & 390 Hz)
      playNoise(bufs.pink, t + 0.02, {
        filter: 'bandpass', freq: jit(195, 0.07), freqEnd: jit(295, 0.07), freqDur: 0.40,
        q: 3.4, pts: [[0.05, 0.34], [0.22, 0.38], [0.46, 0]],
        pan: -0.18,
      }, bus, v);
      playNoise(bufs.pink, t + 0.025, {
        filter: 'bandpass', freq: jit(385, 0.07), freqEnd: jit(540, 0.07), freqDur: 0.38,
        q: 3.8, pts: [[0.06, 0.26], [0.24, 0.30], [0.44, 0]],
        pan: 0.20,
      }, bus, v);
      playBubbles(t + 0.022, 6, 360, 1180, 0.38, 0.20, bus, v, 0.54);
    },

    slide_exit(t, vol, v) {
      // Dramatic water-slide splashdown: heavy 50..115 Hz plunge + upwelling stereo surge + lush Minnaert cascade + tiled chamber echo
      const bus = makeBus(t, vol, v, null, { directGain: 1.28, roomGain: 1.05 });
      playTone(t, { type: 'sine', freq: jit(114, 0.07), freqEnd: 32, freqDur: 0.24, atk: 0.004, dec: 0.30, gain: 0.78 }, bus, v);
      playNoise(bufs.water, t, {
        filter: 'bandpass', freq: jit(1780, 0.09), freqEnd: 310, freqDur: 0.72,
        q: 0.80, atk: 0.006, dec: 0.76, gain: 0.78, pan: -0.36,
      }, bus, v);
      playNoise(bufs.water, t + 0.014, {
        filter: 'bandpass', freq: jit(2100, 0.09), freqEnd: 380, freqDur: 0.66,
        q: 0.88, atk: 0.010, dec: 0.70, gain: 0.68, pan: 0.38,
      }, bus, v);
      playNoise(bufs.brown, t + 0.01, {
        filter: 'lowpass', freq: jit(520, 0.09), freqEnd: 140, freqDur: 0.60,
        atk: 0.012, dec: 0.68, gain: 0.62,
      }, bus, v);
      playBubbles(t + 0.025, 9, 250, 1280, 0.62, 0.24, bus, v, 0.64);
      playChamberEcho(t, { gain: 0.42, taps: 4, cut: 3800, dec: 0.22, hallTail: true, tailDur: 0.68 }, bus, v);
    },

    submerge(t, vol, v) {
      // Plunging under water: warm sub cocoon plunge + sweeping lowpass + rising trapped bubbles in stereo
      const bus = makeBus(t, vol, v, null, { directGain: 1.15, roomGain: 0.45 });
      playTone(t, { type: 'sine', freq: jit(104, 0.07), freqEnd: 34, freqDur: 0.26, atk: 0.008, dec: 0.32, gain: 0.68 }, bus, v);
      playNoise(bufs.pink, t, {
        filter: 'lowpass', freq: jit(1480, 0.08), freqEnd: 165, freqDur: 0.40,
        q: 1.4, pts: [[0.03, 0.56], [0.18, 0.48], [0.48, 0]],
        pan: -0.22,
      }, bus, v);
      playNoise(bufs.brown, t + 0.015, {
        filter: 'lowpass', freq: jit(420, 0.08), freqEnd: 115, freqDur: 0.44,
        q: 1.1, pts: [[0.04, 0.46], [0.22, 0.40], [0.52, 0]],
        pan: 0.22,
      }, bus, v);
      playBubbles(t + 0.045, 7, 210, 680, 0.48, 0.26, bus, v, 0.56);
    },

    emerge(t, vol, v) {
      // Breaking back through water surface: smooth opening fluid wash + water shedding droplets (zero static!)
      const bus = makeBus(t, vol, v, null, { directGain: 1.10, roomGain: 0.65 });
      playNoise(bufs.water, t, {
        filter: 'bandpass', freq: jit(340, 0.08), freqEnd: jit(1850, 0.08), freqDur: 0.24,
        q: 1.1, pts: [[0.04, 0.48], [0.16, 0.52], [0.42, 0]],
        pan: -0.26,
      }, bus, v);
      playNoise(bufs.water, t + 0.018, {
        filter: 'bandpass', freq: jit(420, 0.08), freqEnd: jit(1520, 0.08), freqDur: 0.26,
        q: 1.2, pts: [[0.05, 0.40], [0.18, 0.44], [0.44, 0]],
        pan: 0.28,
      }, bus, v);
      playBubbles(t + 0.02, 5, 480, 1380, 0.32, 0.18, bus, v, 0.52);
    },

    wade(t, vol, v) {
      // Deep pool wading: heavy fluid push + stereo trailing swirl + Minnaert bubbles (round-robin!)
      const vi = nextRR('wade', 4);
      const side = (vi & 1) ? 0.22 : -0.22;
      const bus = makeBus(t, vol, v, 0.50);
      playTone(t + r(0, 0.004), { type: 'sine', freq: jit(102, 0.10), freqEnd: 44, freqDur: 0.085, atk: 0.008, dec: 0.11, gain: 0.34, pan: side * 0.5 }, bus, v);
      playNoise(bufs.water, t, {
        filter: 'bandpass', freq: jit(1180, 0.12), freqEnd: 340, freqDur: 0.26,
        q: 1.0, atk: 0.014, dec: 0.28, gain: 0.46, pan: side,
      }, bus, v);
      playBubbles(t + 0.02, 4, 340, 920, 0.22, 0.14, bus, v, 0.46);
    },

    drip(t, vol, v) {
      // Iconic poolroom water drop: micro surface click + true Minnaert bubble chirp + stereo tiled-wall reflections
      const bus = makeBus(t, vol, v, 0.85);
      const f0 = r(520, 1180);
      const fUp = Math.min(2850, f0 * r(1.42, 1.76));
      const d = r(0.024, 0.044);
      const p0 = r(-0.35, 0.35);
      playNoise(bufs.white, t, { filter: 'bandpass', freq: jit(1900, 0.12), q: 2.2, atk: 0.002, dec: 0.008, gain: 0.12, pan: p0 }, bus, v);
      playTone(t + 0.003, { type: 'sine', freq: f0, freqEnd: fUp, freqDur: d * 1.38, atk: 0.002, dec: d, gain: 0.38, pan: p0 }, bus, v);
      const e1 = r(0.030, 0.048);
      const e2 = e1 + r(0.046, 0.072);
      playTone(t + e1, { type: 'sine', freq: f0 * 1.03, freqEnd: fUp * 0.96, freqDur: d * 1.4, atk: 0.004, dec: d * 1.35, gain: 0.15, pan: -p0 * 0.85 + 0.25 }, bus, v);
      playTone(t + e2, { type: 'sine', freq: f0 * 1.07, freqEnd: fUp * 0.91, freqDur: d * 1.5, atk: 0.006, dec: d * 1.65, gain: 0.08, pan: p0 * 0.7 - 0.32 }, bus, v);
    },

    sizzle(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.26);
      playNoise(bufs.white, t, { filter: 'bandpass', freq: jit(2350), freqEnd: jit(1320), freqDur: 0.30, q: 0.9, atk: 0.004, dec: 0.32, gain: 0.46 }, bus, v);
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(1080), q: 1.2, rate: 0.82, atk: 0.005, dec: 0.34, gain: 0.48 }, bus, v);
      playTone(t, { type: 'sine', freq: jit(105), freqEnd: 48, freqDur: 0.12, atk: 0.006, dec: 0.14, gain: 0.28 }, bus, v);
    },

    lava_hiss(t, vol, v) {
      // Boiling lava crust crackle + viscous magma bubble pop + scalding steam sweep
      const bus = makeBus(t, vol, v, 0.48);
      const dur = r(0.42, 0.62);
      playTone(t, { type: 'sine', freq: jit(94, 0.09), freqEnd: 162, freqDur: 0.055, atk: 0.004, dec: 0.075, gain: 0.34 }, bus, v);
      playNoise(bufs.white, t + 0.01, {
        filter: 'bandpass', freq: jit(3200, 0.1), freqEnd: jit(1180, 0.1), freqDur: dur,
        q: 1.15, pts: [[0.025, 0.38], [dur * 0.45, 0.30], [dur, 0]],
      }, bus, v);
      playNoise(bufs.crackle, t, {
        filter: 'bandpass', freq: jit(1560, 0.12), q: 1.5, rate: 0.9,
        pts: [[0.015, 0.42], [dur * 0.65, 0.28], [dur, 0]],
      }, bus, v);
    },

    steam_burst(t, vol, v) {
      // High-pressure thermal steam vent blast + resonant pipe hiss + lingering decay
      const bus = makeBus(t, vol, v, 0.56);
      const dur = r(0.58, 0.82);
      playNoise(bufs.white, t, {
        filter: 'highpass', freq: jit(1450, 0.09),
        pts: [[0.018, 0.48], [0.12, 0.44], [dur * 0.62, 0.22], [dur, 0]],
      }, bus, v);
      playNoise(bufs.pink, t, {
        filter: 'bandpass', freq: jit(2600, 0.08), freqEnd: jit(860, 0.08), freqDur: dur,
        q: 1.8, pts: [[0.025, 0.40], [dur * 0.45, 0.28], [dur, 0]],
      }, bus, v);
      playTone(t + 0.006, { type: 'sine', freq: jit(1180, 0.08), freqEnd: jit(760, 0.08), freqDur: dur * 0.55, atk: 0.012, dec: dur * 0.5, gain: 0.09 }, bus, v);
    },

    ricochet(t, vol, v) {
      // Authentic bullet ricochet off stone/steel: stone spark impact + Doppler metallic whine
      const bus = makeBus(t, vol, v, 0.52);
      const fStart = r(2250, 3250);
      const fMid = fStart * r(0.52, 0.68);
      const fEnd = fStart * r(0.28, 0.42);
      const dur = r(0.18, 0.28);
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(2600, 0.1), q: 2.2, atk: 0.001, dec: 0.026, gain: 0.36 }, bus, v);
      playFM(t + 0.004, {
        freq: fStart,
        freqPts: [[dur * 0.35, fMid], [dur, fEnd]],
        ratio: r(1.92, 2.28),
        index: fStart * 0.45,
        indexEnd: 12,
        indexDur: dur * 0.65,
        atk: 0.003,
        dec: dur,
        gain: 0.26,
      }, bus, v);
    },

    bullet_water(t, vol, v) {
      // High-velocity round slapping water surface: sharp hydro-slap + damped cavity thump + Minnaert bubbles
      const bus = makeBus(t, vol, v, 0.48);
      playNoise(bufs.white, t, { filter: 'bandpass', freq: jit(2400, 0.1), q: 1.4, atk: 0.001, dec: 0.018, gain: 0.34 }, bus, v);
      playTone(t, { type: 'sine', freq: jit(210, 0.08), freqEnd: 62, freqDur: 0.075, atk: 0.002, dec: 0.095, gain: 0.42 }, bus, v);
      playNoise(bufs.water, t + 0.004, {
        filter: 'bandpass', freq: jit(1850, 0.1), freqEnd: 460, freqDur: 0.26,
        q: 1.0, atk: 0.004, dec: 0.28, gain: 0.48,
      }, bus, v);
      playBubbles(t + 0.012, 3, 460, 1240, 0.20, 0.14, bus, v);
    },

    dash(t, vol, v) {
      // Kinetic forward dash burst: low impulse + sweeping Doppler air whoosh + crisp sheen
      const bus = makeBus(t, vol, v, 0.24);
      const dur = r(0.20, 0.26);
      playTone(t, { type: 'sine', freq: jit(168, 0.07), freqEnd: 54, freqDur: 0.085, atk: 0.003, dec: 0.11, gain: 0.44 }, bus, v);
      playNoise(bufs.pink, t, {
        filter: 'bandpass', freq: jit(340, 0.08),
        freqPts: [[dur * 0.35, jit(1780, 0.08)], [dur, jit(420, 0.08)]],
        q: 1.6, pts: [[0.016, 0.42], [dur * 0.42, 0.46], [dur, 0]],
      }, bus, v);
      playModal(t + 0.01, [
        { f: jit(440, 0.05), fEnd: jit(660, 0.05), fDur: 0.14, dec: 0.15, g: 0.11 },
      ], bus, v);
    },

    portal_hum(t, vol, v) {
      // Liminal threshold portal resonance: warm beating Dorian fifth/ninth + sweeping bandpass shimmer
      const bus = makeBus(t, vol, v, 0.78);
      const dur = r(0.85, 1.15);
      const f0 = jit(146.83, 0.02); // D3 key-coherent with game-music
      playTone(t, { type: 'sine', freq: f0, atk: 0.08, dec: dur, gain: 0.22 }, bus, v);
      playTone(t, { type: 'sine', freq: f0 * 1.503, atk: 0.10, dec: dur * 0.95, gain: 0.18 }, bus, v);
      playTone(t, { type: 'triangle', freq: f0 * 2.25, filter: 'lowpass', filterFreq: 1400, atk: 0.12, dec: dur * 0.85, gain: 0.11 }, bus, v);
      playNoise(bufs.pink, t, {
        filter: 'bandpass', freq: jit(440, 0.08),
        freqPts: [[dur * 0.48, jit(1320, 0.08)], [dur, jit(520, 0.08)]],
        q: 3.4, pts: [[0.14, 0.18], [dur * 0.55, 0.22], [dur, 0]],
      }, bus, v);
    },

    ability_unlock(t, vol, v) {
      // Triumphant ability unlock: mechanical lock + luminous stereo Harmony D-Lydian harmonic arpeggio bloom
      const bus = makeBus(t, vol, v, 0.68);
      const f0 = jit(293.66, 0.015); // D4 key-coherent with Harmony game-music
      playTone(t, { type: 'sine', freq: f0 * 0.5, atk: 0.008, dec: 0.78, gain: 0.30 }, bus, v);
      playFM(t, { freq: jit(587.33, 0.03), ratio: 2.0, index: 340, indexDur: 0.035, atk: 0.002, dec: 0.09, gain: 0.22, pan: -0.18 }, bus, v);
      playModal(t + 0.028, [
        { f: f0, atk: 0.006, dec: 0.68, g: 0.24, pan: -0.36 },
        { f: f0 * 1.004, atk: 0.008, dec: 0.66, g: 0.16, pan: 0.36 },
        { f: f0 * 1.25, delay: 0.062, atk: 0.006, dec: 0.70, g: 0.22, pan: 0.28 },
        { f: f0 * 1.5, delay: 0.125, atk: 0.008, dec: 0.76, g: 0.21, pan: -0.28 },
        { f: f0 * 2.0, delay: 0.192, atk: 0.010, dec: 0.88, g: 0.19, pan: 0.38 },
        { f: f0 * 2.5, delay: 0.258, atk: 0.012, dec: 0.74, g: 0.13, pan: -0.38 },
      ], bus, v);
    },

    // ── Movement & Parkour ──
    jump(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.22);
      playTone(t, { type: 'sine', freq: jit(132, 0.08), freqEnd: 78, freqDur: 0.038, atk: 0.003, dec: 0.042, gain: 0.26 }, bus, v);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(580, 0.1), freqEnd: jit(1140, 0.1), freqDur: 0.062, q: 1.4, atk: 0.004, dec: 0.068, gain: 0.26 }, bus, v);
      playNoise(bufs.pink, t + 0.012, { filter: 'bandpass', freq: jit(420, 0.1), freqEnd: jit(720, 0.1), freqDur: 0.095, q: 1.2, atk: 0.008, dec: 0.105, gain: 0.19 }, bus, v);
    },

    double_jump(t, vol, v) {
      // Kinetic mid-air burst + rising airy lift
      const bus = makeBus(t, vol, v, 0.26);
      playTone(t, { type: 'sine', freq: jit(165, 0.07), freqEnd: jit(320, 0.07), freqDur: 0.11, atk: 0.004, dec: 0.13, gain: 0.26 }, bus, v);
      playNoise(bufs.white, t, {
        filter: 'bandpass', freq: jit(760, 0.09), freqEnd: jit(2200, 0.09), freqDur: 0.14,
        q: 1.3, atk: 0.005, dec: 0.16, gain: 0.34,
      }, bus, v);
      playTone(t + 0.015, { type: 'sine', freq: jit(520, 0.06), freqEnd: jit(780, 0.06), freqDur: 0.12, atk: 0.006, dec: 0.14, gain: 0.12 }, bus, v);
    },

    land(t, vol, v) {
      // Dynamic soft/hard landing thud scaled cleanly by impact velocity (vol)
      const heavy = clamp((vol - 0.35) / 0.65, 0, 1);
      const bus = makeBus(t, vol, v, 0.36);
      playTone(t, { type: 'sine', freq: jit(146 - heavy * 26, 0.08), freqEnd: 40 - heavy * 10, freqDur: 0.072 + heavy * 0.045, atk: 0.002, dec: 0.085 + heavy * 0.06, gain: 0.50 + heavy * 0.24 }, bus, v);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(860 - heavy * 140, 0.1), freqEnd: 320, freqDur: 0.06 + heavy * 0.04, q: 1.2, atk: 0.002, dec: 0.07 + heavy * 0.05, gain: 0.40 + heavy * 0.14 }, bus, v);
      playNoise(bufs.crackle, t + 0.004, { filter: 'bandpass', freq: jit(1520, 0.12), q: 1.6, atk: 0.003, dec: 0.08, gain: 0.22 + heavy * 0.12 }, bus, v);
    },

    crouch_slide(t, vol, v) {
      // Kinetic crouch-slide floor friction + fabric rush
      const bus = makeBus(t, vol, v, 0.26);
      const dur = r(0.32, 0.42);
      playNoise(bufs.pink, t, {
        filter: 'bandpass', freq: jit(920, 0.1), freqEnd: jit(340, 0.1), freqDur: dur,
        q: 1.35, pts: [[0.03, 0.42], [dur * 0.45, 0.36], [dur, 0]],
      }, bus, v);
      playNoise(bufs.crackle, t + 0.01, {
        filter: 'bandpass', freq: jit(1750, 0.12), freqEnd: jit(780, 0.12), freqDur: dur * 0.9,
        q: 1.8, pts: [[0.03, 0.24], [dur * 0.5, 0.18], [dur * 0.92, 0]],
      }, bus, v);
      playTone(t, { type: 'sine', freq: jit(115, 0.08), freqEnd: 52, freqDur: 0.09, atk: 0.004, dec: 0.11, gain: 0.24 }, bus, v);
    },

    mantle(t, vol, v) {
      // Ledge grab: firm palm slap + stone/concrete scrape + hoist fabric pull
      const bus = makeBus(t, vol, v, 0.24);
      playTone(t, { type: 'sine', freq: jit(152, 0.09), freqEnd: 68, freqDur: 0.038, atk: 0.002, dec: 0.046, gain: 0.34 }, bus, v);
      playNoise(bufs.crackle, t + 0.012, { filter: 'bandpass', freq: jit(1350, 0.12), freqEnd: 780, freqDur: 0.12, q: 1.9, atk: 0.006, dec: 0.13, gain: 0.30 }, bus, v);
      playNoise(bufs.pink, t + 0.06, { filter: 'bandpass', freq: jit(540, 0.1), freqEnd: jit(860, 0.1), freqDur: 0.14, q: 1.3, atk: 0.015, dec: 0.15, gain: 0.24 }, bus, v);
    },

    climb(t, vol, v) {
      // Tactile climbing grip: alternating hand/boot rung grab + subtle metallic/stone friction
      sounds.ladder_climb(t, vol, v);
    },

    ladder_climb(t, vol, v) {
      // 1:1 realistic metal/steel ladder rung climb: alternating L/R rung clank + rubber boot grip + hollow rail ring
      const vi = nextRR('ladder_climb', 6);
      rungSide *= -1;
      const side = rungSide * 0.22;
      const rungScale = 2 ** ((rungSide * 24 + r(-7, 7)) / 1200);
      const jt = r(0, 0.003);
      const bus = makeBus(t, vol * 1.28, v);
      // 1. Rubber boot sole / gloved palm thump onto steel rung
      playNoise(bufs.brown, t + jt, { filter: 'lowpass', freq: jit(260 * rungScale, 0.10), atk: 0.002, dec: 0.044, gain: 0.42, pan: side * 0.6 }, bus, v);
      playTone(t + jt, { type: 'sine', freq: jit(128 * rungScale, 0.09), freqEnd: 56, freqDur: 0.036, atk: 0.002, dec: 0.048, gain: 0.34, pan: side * 0.5 }, bus, v);
      // 2. Crisp steel rung clank + faint hollow rail modal resonance
      playFM(t + jt + 0.004, {
        freq: 440 * rungScale,
        ratio: [2.36, 2.52, 2.24, 2.46, 2.60, 2.30][vi],
        index: 380, indexEnd: 2, indexDur: 0.028,
        atk: 0.002, dec: r(0.12, 0.18), gain: 0.38, pan: side,
      }, bus, v);
      playModal(t + jt + 0.002, [
        { f: 1180 * rungScale, dec: 0.098, g: 0.20, pan: side * 1.1 },
        { f: 2420 * rungScale, dec: 0.044, g: 0.09, pan: side * 1.2 },
      ], bus, v);
      // 3. Boot rubber grip scuff
      playNoise(bufs.crackle, t + jt + 0.008, { filter: 'bandpass', freq: jit(1560 * rungScale, 0.12), q: 1.9, atk: 0.003, dec: 0.046, gain: 0.24, pan: -side * 0.4 }, bus, v);
      playChamberEcho(t, { gain: 0.20, taps: compact ? 1 : 2, cut: 3200, dec: 0.12 }, bus, v);
    },

    air_kick(t, vol, v) {
      // Wall-kick / mid-air dash kinetic whip-snap
      const bus = makeBus(t, vol, v, 0.26);
      playTone(t, { type: 'triangle', freq: jit(195, 0.08), freqEnd: 56, freqDur: 0.06, atk: 0.002, dec: 0.075, gain: 0.44 }, bus, v);
      playNoise(bufs.white, t, {
        filter: 'bandpass', freq: jit(680, 0.09), freqPts: [[0.035, jit(2100, 0.09)], [0.14, jit(440, 0.09)]],
        q: 1.5, pts: [[0.012, 0.42], [0.05, 0.48], [0.15, 0]],
      }, bus, v);
    },

    // ── Surface-Aware 6-Variant Round-Robin Footsteps (ZERO identical clones, natural heel-toe roll, PBR floor reflection) ──
    st_tile(t, vol, v) {
      const vi = nextRR('st_tile', 6);
      footSide = -footSide;
      const pan = footSide * r(0.07, 0.14);
      const jt = r(0.0005, 0.0045);
      const pf = [0.88, 0.96, 1.05, 0.92, 1.12, 1.01][vi];
      const roll = [0.016, 0.022, 0.027, 0.019, 0.025, 0.021][vi];
      const bus = makeBus(t, vol * 0.72, v, 0.42);
      // 1. Soft sole rubber heel thump (band-limited brown noise + subtle damped sub body — never drum-machine sine!)
      playNoise(bufs.brown, t + jt, { filter: 'lowpass', freq: jit(230 * pf, 0.14), atk: 0.002, dec: r(0.032, 0.048), gain: 0.36, pan }, bus, v);
      playTone(t + jt + r(0.001, 0.004), { type: 'sine', freq: jit(118 * pf, 0.14), freqEnd: 54 * pf, freqDur: 0.026, atk: 0.003, dec: 0.032, gain: 0.18, pan }, bus, v);
      // 2. Heel-to-toe glazed ceramic scuff & crisp contact transient (16..27 ms heel-toe roll)
      sole(t + jt, vol, bufs.pink, 1480 * pf, 1.7, 0.34, roll + 0.020, bus, v);
      playNoise(bufs.crackle, t + jt + 0.002, { filter: 'bandpass', freq: jit(2450 * pf, 0.15), q: 2.0, atk: 0.002, dec: 0.018, gain: 0.24, pan: pan * 1.2 }, bus, v);
      // 3. Subtle glazed ceramic tile micro-ring + short tiled hall reflection
      playTone(t + jt + roll, { type: 'sine', freq: jit(1080 * pf, 0.14), atk: 0.002, dec: 0.018, gain: 0.08, pan: -pan }, bus, v);
      playChamberEcho(t, { gain: 0.13, taps: 2, cut: 3600, dec: 0.08 }, bus, v);
    },
    st_wet(t, vol, v) {
      const vi = nextRR('st_wet', 6);
      footSide = -footSide;
      const pan = footSide * r(0.08, 0.16);
      const jt = r(0.0005, 0.0045);
      const pf = [0.89, 0.98, 1.07, 0.93, 1.13, 1.02][vi];
      const bus = makeBus(t, vol * 0.74, v, 0.50);
      playNoise(bufs.brown, t + jt, { filter: 'lowpass', freq: jit(195 * pf, 0.14), atk: 0.003, dec: 0.048, gain: 0.34, pan }, bus, v);
      playTone(t + jt + r(0.001, 0.004), { type: 'sine', freq: jit(104 * pf, 0.14), freqEnd: 44, freqDur: 0.036, atk: 0.003, dec: 0.044, gain: 0.16, pan }, bus, v);
      sole(t + jt, vol, bufs.water, 1720 * pf, 1.1, 0.42, r(0.085, 0.13), bus, v);
      playNoise(bufs.water, t + jt + 0.006, { filter: 'bandpass', freq: jit(1580 * pf, 0.14), freqEnd: 740, freqDur: 0.095, q: 1.3, atk: 0.006, dec: 0.11, gain: 0.28, pan: -pan }, bus, v);
      playBubbles(t + jt + 0.012, 3, 440, 1080, 0.075, 0.12, bus, v, 0.38);
      playChamberEcho(t, { gain: 0.15, taps: 2, cut: 3400, dec: 0.09 }, bus, v);
    },
    st_metal(t, vol, v) {
      const vi = nextRR('st_metal', 6);
      footSide = -footSide;
      const pan = footSide * r(0.08, 0.15);
      const jt = r(0.0005, 0.0045);
      const pf = [0.87, 0.96, 1.06, 0.91, 1.14, 1.02][vi];
      const bus = makeBus(t, vol * 0.74, v, 0.48);
      playNoise(bufs.brown, t + jt, { filter: 'lowpass', freq: jit(220 * pf, 0.14), atk: 0.002, dec: 0.052, gain: 0.36, pan }, bus, v);
      playTone(t + jt + r(0.001, 0.004), { type: 'sine', freq: jit(112 * pf, 0.14), freqEnd: 46, freqDur: 0.040, atk: 0.002, dec: 0.048, gain: 0.20, pan }, bus, v);
      playFM(t + jt + 0.003, {
        freq: jit(340 * pf, 0.14),
        ratio: [2.32, 2.48, 2.22, 2.54, 2.38, 2.18][vi],
        index: 340, indexEnd: 2, indexDur: 0.032,
        atk: 0.002, dec: r(0.075, 0.125), gain: 0.24, pan: -pan * 0.8,
      }, bus, v);
      sole(t + jt, vol, bufs.pink, 1480 * pf, 1.6, 0.28, 0.054, bus, v);
      playChamberEcho(t, { gain: 0.16, taps: 2, cut: 3800, dec: 0.10 }, bus, v);
    },
    st_carpet(t, vol, v) {
      const vi = nextRR('st_carpet', 6);
      footSide = -footSide;
      const pan = footSide * r(0.06, 0.12);
      const jt = r(0.001, 0.005);
      const pf = [0.88, 0.97, 1.06, 0.92, 1.11, 1.01][vi];
      const bus = makeBus(t, vol * 0.68, v, 0.14);
      playNoise(bufs.brown, t + jt, { filter: 'lowpass', freq: jit(180 * pf, 0.14), atk: 0.006, dec: 0.062, gain: 0.38, pan }, bus, v);
      playNoise(bufs.pink, t + jt + 0.004, { filter: 'lowpass', freq: jit(480 * pf, 0.14), freqEnd: 195, freqDur: 0.068, atk: 0.008, dec: 0.076, gain: 0.30, pan: -pan * 0.5 }, bus, v);
      sole(t + jt, vol, bufs.pink, 740 * pf, 1.05, 0.20, 0.088, bus, v);
    },
    st_stone(t, vol, v) {
      const vi = nextRR('st_stone', 6);
      footSide = -footSide;
      const pan = footSide * r(0.08, 0.15);
      const jt = r(0.001, 0.007);
      const pf = [0.83, 0.94, 1.09, 0.89, 1.17, 1.02][vi];
      const roll = [0.014, 0.021, 0.028, 0.017, 0.025, 0.020][vi];
      const bus = makeBus(t, vol * 0.76, v, 0.38);
      // 1. Weighted rubber-on-stone thump (rich brown impact + randomized short body — never drum-machine sine!)
      playNoise(bufs.brown, t + jt, { filter: 'lowpass', freq: jit(255 * pf, 0.16), atk: 0.002, dec: r(0.032, 0.056), gain: 0.44, pan }, bus, v);
      playTone(t + jt + r(0.003, 0.009), { type: 'sine', freq: jit(110 * pf, 0.18), freqEnd: 46 * pf, freqDur: 0.030, atk: 0.003, dec: 0.036, gain: 0.12, pan }, bus, v);
      // 2. Crisp mineral grit heel-toe scuff + pebble micro-crunch
      sole(t + jt, vol, bufs.pink, 980 * pf, 1.25, 0.40, roll + 0.036, bus, v);
      playNoise(bufs.crackle, t + jt + 0.004, { filter: 'bandpass', freq: jit(1880 * pf, 0.18), q: 1.5, atk: 0.003, dec: r(0.036, 0.062), gain: 0.34, pan: -pan }, bus, v);
      playChamberEcho(t, { gain: 0.13, taps: 2, cut: 3000, dec: 0.08 }, bus, v);
    },
    st_wood(t, vol, v) {
      const vi = nextRR('st_wood', 6);
      footSide = -footSide;
      const pan = footSide * r(0.07, 0.14);
      const jt = r(0.0005, 0.0045);
      const pf = [0.89, 0.97, 1.06, 0.93, 1.12, 1.01][vi];
      const bus = makeBus(t, vol * 0.72, v, 0.32);
      playNoise(bufs.brown, t + jt, { filter: 'lowpass', freq: jit(250 * pf, 0.13), atk: 0.002, dec: 0.052, gain: 0.38, pan }, bus, v);
      playTone(t + jt + r(0.001, 0.004), { type: 'sine', freq: jit(148 * pf, 0.12), freqEnd: 74 * pf, freqDur: 0.042, atk: 0.002, dec: 0.056, gain: 0.24, pan }, bus, v);
      playTone(t + jt + 0.003, { type: 'triangle', freq: jit(298 * pf, 0.12), atk: 0.002, dec: 0.038, gain: 0.14, pan: -pan * 0.6 }, bus, v);
      sole(t + jt, vol, bufs.pink, 720 * pf, 1.4, 0.28, 0.058, bus, v);
      if (vi === 1 || vi === 4) {
        playNoise(bufs.pink, t + r(0.018, 0.036), { filter: 'bandpass', freq: jit(540 * pf, 0.12), freqEnd: jit(700 * pf, 0.12), freqDur: 0.058, q: 4.8, atk: 0.008, dec: 0.058, gain: 0.11, pan }, bus, v);
      }
    },
    st_grass(t, vol, v) {
      const vi = nextRR('st_grass', 6);
      footSide = -footSide;
      const pan = footSide * r(0.08, 0.16);
      const jt = r(0.001, 0.006);
      const pf = [0.87, 0.96, 1.08, 0.92, 1.14, 1.01][vi];
      const bus = makeBus(t, vol * 0.88, v, 0.18);
      playNoise(bufs.brown, t + jt, { filter: 'lowpass', freq: jit(195 * pf, 0.14), atk: 0.005, dec: 0.060, gain: 0.48, pan }, bus, v);
      playTone(t + jt + r(0.002, 0.007), { type: 'sine', freq: jit(92 * pf, 0.15), freqEnd: 42, freqDur: 0.036, atk: 0.005, dec: 0.044, gain: 0.16, pan }, bus, v);
      sole(t + jt, vol, bufs.pink, 1520 * pf, 1.05, 0.44, 0.11, bus, v);
      playNoise(bufs.crackle, t + jt + 0.006, { filter: 'bandpass', freq: jit(2120 * pf, 0.15), q: 1.4, atk: 0.006, dec: 0.082, gain: 0.34, pan: -pan }, bus, v);
    },
    step(t, vol, v) {
      const vi = nextRR('step', 6);
      footSide = -footSide;
      const pan = footSide * r(0.07, 0.13);
      const jt = r(0.0005, 0.004);
      const pf = [0.88, 0.97, 1.06, 0.92, 1.12, 1.01][vi];
      const bus = makeBus(t, vol * 0.72, v, 0.30);
      playNoise(bufs.brown, t + jt, { filter: 'lowpass', freq: jit(220 * pf, 0.14), atk: 0.002, dec: 0.044, gain: 0.34, pan }, bus, v);
      playTone(t + jt + r(0.001, 0.004), { type: 'sine', freq: jit(112 * pf, 0.14), freqEnd: 50, freqDur: 0.035, atk: 0.002, dec: 0.042, gain: 0.16, pan }, bus, v);
      sole(t + jt, vol, bufs.pink, 920 * pf, 1.3, 0.28, 0.044, bus, v);
      playNoise(bufs.crackle, t + jt + 0.003, { filter: 'bandpass', freq: jit(1520 * pf, 0.14), q: 1.6, atk: 0.002, dec: 0.034, gain: 0.18, pan: -pan }, bus, v);
    },

    // ── Loot & Pickups (lush stereo organic harmonic bell/marimba/felt-harp — ZERO cheap arcade square beeps!) ──
    gold(t, vol, v) {
      // Dense real gold coins clinking with warm stereo metallic shimmer
      const bus = makeBus(t, vol, v, 0.32);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(680, 0.1), q: 1.3, atk: 0.004, dec: 0.068, gain: 0.16 }, bus, v);
      const hits = [0, r(0.036, 0.054), r(0.084, 0.114)];
      const pans = [-0.28, 0.24, -0.14];
      const base = r(1180, 1380);
      for (let i = 0; i < hits.length; i++) {
        const dt = t + hits[i];
        const f = jit(base * [1, 1.125, 1.25][i], 0.04);
        playFM(dt, { freq: f, ratio: 1.74 + i * 0.03, index: f * 0.52, indexEnd: 2, indexDur: 0.022, atk: 0.002, dec: 0.13 + i * 0.032, gain: 0.28 - i * 0.02, pan: pans[i] }, bus, v);
        playTone(dt + 0.002, { type: 'sine', freq: f * 2.004, atk: 0.003, dec: 0.09, gain: 0.08, pan: -pans[i] }, bus, v);
      }
      playNoise(bufs.crackle, t + 0.002, { filter: 'bandpass', freq: jit(2450, 0.08), q: 2.0, atk: 0.002, dec: 0.052, gain: 0.14, pan: 0.18 }, bus, v);
    },

    emerald(t, vol, v) {
      // Cut emerald crystal facets + singing stereo chorus harmonic fifth halo
      const bus = makeBus(t, vol, v, 0.44);
      playNoise(bufs.white, t, { filter: 'bandpass', freq: jit(2850, 0.08), q: 2.4, atk: 0.002, dec: 0.012, gain: 0.18 }, bus, v);
      const root = r(1318, 1520);
      playModal(t, [
        { f: root, atk: 0.002, dec: 0.34, g: 0.24, pan: -0.32 },
        { f: root * 1.005, atk: 0.004, dec: 0.32, g: 0.18, pan: 0.32 },
        { f: root * 1.5, delay: 0.032, atk: 0.002, dec: 0.30, g: 0.20, pan: 0.26 },
        { f: Math.min(3950, root * 2.0), delay: 0.068, atk: 0.003, dec: 0.26, g: 0.13, pan: -0.24 },
      ], bus, v);
    },

    ammo(t, vol, v) {
      // Heavy brass magazine & shell box: firm mechanical latch + metallic shells + crisp rack seat
      const bus = makeBus(t, vol, v, 0.22);
      playTone(t, { type: 'sine', freq: jit(154, 0.07), freqEnd: 62, freqDur: 0.045, atk: 0.002, dec: 0.060, gain: 0.44 }, bus, v);
      playFM(t + 0.012, { freq: jit(440, 0.07), ratio: 2.48, index: 440, indexDur: 0.020, atk: 0.002, dec: 0.048, gain: 0.26, pan: -0.18 }, bus, v);
      playFM(t + r(0.068, 0.088), { freq: jit(660, 0.07), ratio: 2.72, index: 520, indexDur: 0.022, atk: 0.002, dec: 0.062, gain: 0.28, pan: 0.20 }, bus, v);
      playNoise(bufs.crackle, t + 0.02, { filter: 'bandpass', freq: jit(2450, 0.1), q: 2.1, atk: 0.002, dec: 0.068, gain: 0.22 }, bus, v);
    },

    armor(t, vol, v) {
      // Heavy steel/ceramic plate locking onto chest + strap buckle click
      const bus = makeBus(t, vol, v, 0.30);
      playTone(t, { type: 'sine', freq: jit(120, 0.07), freqEnd: 46, freqDur: 0.075, atk: 0.003, dec: 0.115, gain: 0.52 }, bus, v);
      playModal(t + 0.014, [
        { f: jit(265, 0.06), dec: 0.20, g: 0.28, pan: -0.22 },
        { f: jit(540, 0.06), dec: 0.14, g: 0.19, pan: 0.22 },
        { f: jit(1080, 0.07), dec: 0.09, g: 0.12, pan: 0.0 },
      ], bus, v);
      playFM(t + 0.09, { freq: jit(840, 0.07), ratio: 2.62, index: 500, indexDur: 0.018, atk: 0.002, dec: 0.036, gain: 0.22, pan: 0.16 }, bus, v);
    },

    heal(t, vol, v) {
      // Warm soothing organic felt-harp / marimba major-9th stereo chorus bloom
      const bus = makeBus(t, vol, v, 0.50);
      const f0 = jit(293.66, 0.015); // D4 warm tonic
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: 580, freqEnd: 1180, freqDur: 0.36, q: 1.8, pts: [[0.08, 0.16], [0.24, 0.11], [0.40, 0]] }, bus, v);
      playModal(t, [
        { f: f0, atk: 0.018, dec: 0.54, g: 0.26, pan: -0.34 },
        { f: f0 * 1.004, atk: 0.022, dec: 0.52, g: 0.18, pan: 0.34 },
        { f: f0 * 1.25, delay: 0.042, atk: 0.018, dec: 0.50, g: 0.22, pan: 0.26 },
        { f: f0 * 1.5, delay: 0.086, atk: 0.020, dec: 0.56, g: 0.21, pan: -0.26 },
        { f: f0 * 2.25, delay: 0.130, atk: 0.022, dec: 0.48, g: 0.13, pan: 0.38 },
      ], bus, v);
    },

    upgrade(t, vol, v) {
      // Tactile mechanism lock + ascending warm stereo felt-harp harmonic chime
      const bus = makeBus(t, vol, v, 0.52);
      playTone(t, { type: 'sine', freq: jit(146, 0.06), freqEnd: 60, freqDur: 0.055, atk: 0.002, dec: 0.072, gain: 0.42 }, bus, v);
      playFM(t + 0.012, { freq: jit(520, 0.05), ratio: 2.45, index: 420, indexDur: 0.024, atk: 0.002, dec: 0.062, gain: 0.24 }, bus, v);
      const f0 = jit(440, 0.015);
      playModal(t + 0.038, [
        { f: f0, atk: 0.004, dec: 0.40, g: 0.24, pan: -0.34 },
        { f: f0 * 1.004, atk: 0.006, dec: 0.38, g: 0.16, pan: 0.34 },
        { f: f0 * 1.5, delay: 0.055, atk: 0.004, dec: 0.46, g: 0.22, pan: 0.28 },
        { f: f0 * 2.0, delay: 0.112, atk: 0.005, dec: 0.56, g: 0.20, pan: -0.28 },
        { f: f0 * 3.0, delay: 0.162, atk: 0.005, dec: 0.42, g: 0.11, pan: 0.40 },
      ], bus, v);
    },

    relic(t, vol, v) {
      // Rare liminal cathedral relic: resonant bronze-crystal bell + wide stereo shimmer halo
      const bus = makeBus(t, vol, v, 0.84);
      const f0 = jit(220, 0.015);
      playTone(t, { type: 'sine', freq: f0 * 0.5, atk: 0.02, dec: 1.35, gain: 0.32 }, bus, v);
      playModal(t, [
        { f: f0, atk: 0.008, dec: 1.40, g: 0.28, pan: -0.36 },
        { f: f0 * 1.003, atk: 0.010, dec: 1.36, g: 0.22, pan: 0.36 },
        { f: f0 * 1.5, delay: 0.04, atk: 0.012, dec: 1.24, g: 0.22, pan: 0.28 },
        { f: f0 * 2.0, delay: 0.09, atk: 0.014, dec: 1.10, g: 0.18, pan: -0.28 },
        { f: f0 * 2.5, delay: 0.15, atk: 0.016, dec: 0.96, g: 0.14, pan: 0.42 },
        { f: f0 * 3.008, delay: 0.21, atk: 0.018, dec: 0.88, g: 0.10, pan: -0.42 },
      ], bus, v);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: 1850, freqEnd: 2950, freqDur: 0.65, q: 2.2, pts: [[0.08, 0.14], [0.45, 0.09], [0.85, 0]] }, bus, v);
    },

    item(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.24);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(540, 0.1), freqEnd: jit(880, 0.1), freqDur: 0.085, q: 1.3, atk: 0.005, dec: 0.095, gain: 0.28 }, bus, v);
      playTone(t + 0.008, { type: 'sine', freq: jit(148, 0.08), freqEnd: 62, freqDur: 0.05, atk: 0.002, dec: 0.062, gain: 0.36 }, bus, v);
      playFM(t + r(0.014, 0.022), { freq: jit(410, 0.08), ratio: 2.58, index: 420, indexDur: 0.016, atk: 0.002, dec: 0.036, gain: 0.19, pan: -0.15 }, bus, v);
      playFM(t + r(0.062, 0.082), { freq: jit(315, 0.07), ratio: 2.34, index: 460, indexDur: 0.022, atk: 0.002, dec: 0.062, gain: 0.26, pan: 0.15 }, bus, v);
    },

    chip(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.44);
      const base = jit(1080, 0.1);
      playModal(t, [
        { f: base, dec: 0.075, g: 0.26, pan: -0.18 },
        { f: base * 1.54, dec: 0.055, g: 0.18, pan: 0.18 },
        { f: Math.min(2050, base * 1.89), dec: 0.04, g: 0.12, pan: 0 },
      ], bus, v);
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(1750), q: 1.2, atk: 0.002, dec: 0.065, gain: 0.36 }, bus, v);
      playTone(t + r(0.038, 0.055), { freq: jit(1320), dec: 0.035, gain: 0.12, atk: 0.002, pan: 0.22 }, bus, v);
    },

    // ── Upgraded Architectural Doors, Levers, Chests & 3D-UI Tactile Microswitches ──
    creak(t, vol, v) { sounds.door_open(t, vol, v); },
    door(t, vol, v) { sounds.door_open(t, vol, v); },

    metal_gate(t, vol, v) {
      const bus = makeBus(t, vol * 1.42, v);
      const travel = r(0.49, 0.63);
      const seat = t + travel;
      const rt60 = clamp(pbrProfile.solved?.rt60Mid ?? 1.6, 0.1, 8);
      const lowTail = clamp(pbrProfile.solved?.rt60Low ?? rt60, 0.1, 8);
      // Hydraulic valve opens, pressure falls and the rollers coast to a stop.
      playNoise(bufs.pink, t, {
        freq: 2850, freqEnd: 720, freqDur: travel, q: 1.1,
        pts: [[0.014, 1.15], [0.12, 0.88], [travel * 0.84, 0.36], [travel + 0.045, 0]], pan: -0.16,
      }, bus, v);
      playNoise(bufs.brown, t + 0.016, {
        filter: 'lowpass', freq: 185, freqEnd: 420, freqDur: travel,
        pts: [[0.065, 0.62], [travel * 0.85, 0.85], [travel, 0]], pan: 0.12,
      }, bus, v);
      // The track takes the weight while an inharmonic steel plate rings.
      playTone(seat, {
        freq: 91, freqEnd: 34, freqDur: 0.12, dec: 0.28 + 0.072 * lowTail,
        gain: 0.76 + 0.045 * lowTail,
      }, bus, v);
      playFM(seat, { freq: jit(288, 0.04), ratio: 2.61, index: 890, indexDur: 0.065, dec: 0.28 + 0.08 * rt60, gain: 0.68 }, bus, v);
      const plate = resolvePbrMaterial('metal').modalProfile;
      const base = jit(plate.baseHz, 0.04);
      for (let i = 0; i < (compact ? 2 : plate.ratios.length); i++) {
        playTone(seat, {
          freq: base * plate.ratios[i], dec: (0.44 + 0.15 * rt60) / (1 + 0.42 * i),
          gain: 0.42 / (1 + 0.65 * i), pan: i % 2 ? -0.24 : 0.24,
        }, bus, v);
      }
      playChamberEcho(seat, {
        gain: 0.48, taps: 4, cut: 3400, dec: 0.21, hallTail: !compact, tailDur: 0.32 + rt60 * 0.22,
      }, bus, v);
    },

    door_open(t, vol, v) {
      // Heavy multi-stage architectural door opening: steel latch unclick -> pneumatic release -> stone/steel rail slide + iron groan -> cushioned frame stop + PBR chamber echo!
      const bus = makeBus(t, vol, v, null, { directGain: 1.18, roomGain: 0.95 });
      const travel = r(0.62, 0.78);
      // 1. Crisp steel deadbolt latch unclick + pneumatic release
      playModal(t, [
        { f: jit(1420, 0.06), dec: 0.028, g: 0.24, pan: -0.12 },
        { f: jit(2960, 0.06), dec: 0.016, g: 0.16, pan: -0.16 },
      ], bus, v);
      playFM(t, { freq: jit(255, 0.08), ratio: 2.82, index: 480, indexDur: 0.026, atk: 0.002, dec: 0.058, gain: 0.36, pan: -0.10 }, bus, v);
      playNoise(bufs.pink, t + 0.018, { filter: 'bandpass', freq: jit(1950, 0.08), freqEnd: jit(820, 0.08), freqDur: 0.18, q: 2.2, atk: 0.008, dec: 0.20, gain: 0.22, pan: 0.14 }, bus, v);
      // 2. Massive stone/hydraulic slab rumble + gritty rail friction + realistic metal/hinge groan
      playNoise(bufs.brown, t + 0.024, {
        filter: 'lowpass', freq: jit(320, 0.08), freqEnd: jit(155, 0.08), freqDur: travel,
        pts: [[0.06, 0.72], [travel * 0.55, 0.66], [travel * 0.88, 0.48], [travel, 0]],
        pan: -0.16,
      }, bus, v);
      playNoise(bufs.crackle, t + 0.030, {
        filter: 'bandpass', freq: jit(680, 0.09),
        freqPts: [[travel * 0.45, jit(1080, 0.09)], [travel, jit(520, 0.09)]],
        q: 2.2, pts: [[0.07, 0.30], [travel * 0.62, 0.26], [travel * 0.95, 0]],
        pan: 0.18,
      }, bus, v);
      playTone(t + 0.045, {
        type: 'sawtooth', freq: jit(118, 0.09),
        freqPts: [[travel * 0.45, jit(96, 0.08)], [travel * 0.90, jit(112, 0.08)]],
        filter: 'bandpass', filterFreq: jit(340, 0.1), filterQ: 4.0,
        pts: [[0.09, 0.18], [travel * 0.55, 0.20], [travel * 0.92, 0]],
      }, bus, v);
      // 3. Solid cushioned frame stop thud + bolt seat + real PBR chamber echo!
      const seat = t + travel * 0.92;
      playTone(seat, { type: 'sine', freq: jit(78, 0.07), freqEnd: 25, freqDur: 0.21, atk: 0.003, dec: 0.28, gain: 0.76 }, bus, v);
      playFM(seat, { freq: jit(116, 0.08), ratio: 2.58, index: 310, indexDur: 0.07, atk: 0.003, dec: 0.24, gain: 0.38, pan: 0.12 }, bus, v);
      playChamberEcho(seat, { gain: 0.38, taps: 4, cut: 2800, dec: 0.22, hallTail: true, tailDur: 0.62 }, bus, v);
    },

    door_close(t, vol, v) {
      // Heavy architectural door closing: accelerating slab slide -> solid cushioned frame slam -> decisive deadbolt lock + chamber boom!
      const bus = makeBus(t, vol, v, null, { directGain: 1.24, roomGain: 1.05 });
      const travel = r(0.36, 0.46);
      playNoise(bufs.brown, t, {
        filter: 'lowpass', freq: jit(220, 0.08), freqEnd: jit(380, 0.08), freqDur: travel,
        pts: [[0.08, 0.42], [travel * 0.85, 0.68], [travel, 0]],
      }, bus, v);
      playNoise(bufs.crackle, t + 0.02, {
        filter: 'bandpass', freq: jit(620, 0.09), freqEnd: jit(1080, 0.09), freqDur: travel,
        q: 2.2, pts: [[0.08, 0.20], [travel * 0.88, 0.32], [travel, 0]],
        pan: -0.14,
      }, bus, v);
      const slamT = t + travel * 0.94;
      playTone(slamT, { type: 'sine', freq: jit(74, 0.06), freqEnd: 22, freqDur: 0.24, atk: 0.002, dec: 0.32, gain: 0.88 }, bus, v);
      playNoise(bufs.pink, slamT, { filter: 'lowpass', freq: jit(1250, 0.08), freqEnd: 180, freqDur: 0.16, atk: 0.002, dec: 0.18, gain: 0.56 }, bus, v);
      playModal(slamT + 0.028, [
        { f: jit(1120, 0.06), dec: 0.036, g: 0.24, pan: 0.14 },
        { f: jit(2480, 0.06), dec: 0.020, g: 0.16, pan: 0.18 },
      ], bus, v);
      playChamberEcho(slamT, { gain: 0.46, taps: 4, cut: 3000, dec: 0.24, hallTail: true, tailDur: 0.72 }, bus, v);
    },

    lever(t, vol, v) {
      // Heavy industrial switch / iron lever throw + detent click + linkage clunk
      const bus = makeBus(t, vol, v, null, { directGain: 1.15, roomGain: 0.52 });
      playFM(t, { freq: jit(315, 0.07), ratio: 2.68, index: 480, indexDur: 0.025, atk: 0.002, dec: 0.062, gain: 0.38, pan: -0.12 }, bus, v);
      playNoise(bufs.crackle, t + 0.02, { filter: 'bandpass', freq: jit(1180, 0.09), q: 2.2, atk: 0.004, dec: 0.092, gain: 0.30 }, bus, v);
      playTone(t + 0.108, { type: 'sine', freq: jit(138, 0.07), freqEnd: 50, freqDur: 0.07, atk: 0.002, dec: 0.098, gain: 0.54 }, bus, v);
      playModal(t + 0.110, [
        { f: jit(1360, 0.05), dec: 0.032, g: 0.24, pan: 0.14 },
        { f: jit(2880, 0.05), dec: 0.018, g: 0.15, pan: 0.18 },
      ], bus, v);
      playChamberEcho(t + 0.11, { gain: 0.22, taps: 3, cut: 3200, dec: 0.12 }, bus, v);
    },

    locked(t, vol, v) {
      // Heavy iron handle rattle + rigid deadbolt metallic knock + chamber ring
      const bus = makeBus(t, vol, v, null, { directGain: 1.12, roomGain: 0.72 });
      for (const [d, g, p] of [[0, 1, -0.14], [0.13, 0.66, 0.12], [0.28, 0.88, -0.10], [0.40, 0.44, 0.14]]) {
        playTone(t + d, { type: 'sine', freq: jit(92), freqEnd: 44, freqDur: 0.05, atk: 0.002, dec: 0.16, gain: 0.52 * g, pan: p }, bus, v);
        playModal(t + d, [
          { f: jit(152), dec: 0.30, g: 0.30 * g, pan: p },
          { f: jit(328), dec: 0.20, g: 0.18 * g, pan: -p * 0.5 },
          { f: jit(780), dec: 0.11, g: 0.10 * g, pan: p },
          { f: jit(1720), dec: 0.045, g: 0.07 * g, pan: p },
        ], bus, v);
      }
      playChamberEcho(t, { gain: 0.26, taps: 3, cut: 2800, dec: 0.14 }, bus, v);
    },

    chest(t, vol, v) {
      const bus = makeBus(t, vol, v, null, { directGain: 1.12, roomGain: 0.60 });
      const lift = r(0.36, 0.44);
      playFM(t, { freq: jit(340, 0.08), ratio: 2.74, index: 480, indexDur: 0.025, atk: 0.002, dec: 0.062, gain: 0.34, pan: -0.12 }, bus, v);
      playTone(t + 0.005, { type: 'sine', freq: jit(142, 0.07), freqEnd: 62, freqDur: 0.045, atk: 0.002, dec: 0.055, gain: 0.32 }, bus, v);
      playTone(t + 0.045, {
        type: 'sawtooth', freq: jit(185, 0.09),
        freqPts: [[lift * 0.45, jit(258, 0.09)], [lift * 0.88, jit(205, 0.09)]],
        filter: 'bandpass', filterFreq: jit(680, 0.1), filterFreqEnd: jit(940, 0.1), filterDur: lift, filterQ: 4.5,
        pts: [[0.06, 0.18], [lift * 0.5, 0.20], [lift * 0.9, 0]],
      }, bus, v);
      playNoise(bufs.crackle, t + 0.05, {
        filter: 'bandpass', freq: jit(740, 0.1), freqEnd: jit(1120, 0.1), freqDur: lift, q: 3.2,
        pts: [[0.05, 0.20], [lift * 0.65, 0.17], [lift, 0]],
      }, bus, v);
      const stopT = t + lift;
      playTone(stopT, { type: 'sine', freq: jit(118, 0.07), freqEnd: 50, freqDur: 0.065, atk: 0.003, dec: 0.088, gain: 0.46 }, bus, v);
      playFM(stopT + 0.015, { freq: jit(1080, 0.06), ratio: 1.76, index: 520, indexEnd: 2, indexDur: 0.028, atk: 0.002, dec: 0.17, gain: 0.20, pan: -0.26 }, bus, v);
      playFM(stopT + r(0.065, 0.095), { freq: jit(1350, 0.06), ratio: 1.84, index: 580, indexEnd: 2, indexDur: 0.028, atk: 0.002, dec: 0.21, gain: 0.18, pan: 0.28 }, bus, v);
    },

    // Tactile 3D-UI physical mechanical microswitch (2ms crisp snap + 14ms damped spring body — round-robin, ZERO shrill beep!)
    key(t, vol, v) {
      const vi = nextRR('key', 6);
      const sh = [0.92, 0.98, 1.05, 0.95, 1.09, 1.01][vi];
      const jt = r(0.0002, 0.0022);
      const pan = (vi & 1) ? 0.06 : -0.06;
      const bus = makeBus(t, vol, v, 0.24);
      // 1. 2ms crisp microswitch dome snap
      playNoise(bufs.crackle, t + jt, { filter: 'bandpass', freq: jit(2850 * sh, 0.08), q: 2.2, atk: 0.001, dec: 0.009, gain: 0.36, pan }, bus, v);
      // 2. 14ms damped spring & aluminum housing thock
      playNoise(bufs.brown, t + jt, { filter: 'lowpass', freq: jit(420 * sh, 0.10), atk: 0.001, dec: 0.018, gain: 0.34, pan }, bus, v);
      playTone(t + jt + 0.001, { type: 'triangle', freq: jit(230 * sh, 0.08), freqEnd: 92 * sh, freqDur: 0.016, atk: 0.001, dec: 0.022, gain: 0.26, pan }, bus, v);
      playModal(t + jt + 0.002, [
        { f: jit(1480 * sh, 0.06), dec: 0.016, g: 0.20, pan: -pan },
        { f: jit(2580 * sh, 0.06), dec: 0.010, g: 0.12, pan },
      ], bus, v);
    },
    keyup(t, vol, v) {
      const vi = nextRR('keyup', 4);
      const sh = [0.94, 1.0, 1.06, 0.97][vi];
      const jt = r(0.0002, 0.0018);
      const bus = makeBus(t, vol, v, 0.24);
      playNoise(bufs.crackle, t + jt, { filter: 'bandpass', freq: jit(3200 * sh, 0.08), q: 2.5, atk: 0.001, dec: 0.007, gain: 0.22 }, bus, v);
      playModal(t + jt, [
        { f: jit(1880 * sh, 0.06), dec: 0.014, g: 0.15 },
        { f: jit(940 * sh, 0.06), dec: 0.018, g: 0.09 },
      ], bus, v);
    },
    tick(t, vol, v) {
      const vi = nextRR('tick', 6);
      const sh = [0.91, 0.97, 1.04, 0.94, 1.09, 1.01][vi];
      const jt = r(0.0002, 0.0024);
      const bus = makeBus(t, vol, v, 0.24);
      playNoise(bufs.crackle, t + jt, { filter: 'bandpass', freq: jit(2550 * sh, 0.09), q: 2.4, atk: 0.001, dec: 0.008, gain: 0.20 }, bus, v);
      playModal(t + jt, [
        { f: jit(1920 * sh, 0.07), dec: 0.010, g: 0.11 },
        { f: jit(1080 * sh, 0.07), dec: 0.014, g: 0.07 },
      ], bus, v);
    },
    raise(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.18);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(680, 0.08), freqEnd: jit(1120, 0.08), freqDur: 0.15, q: 1.5, atk: 0.03, dec: 0.14, gain: 0.18 }, bus, v);
      playTone(t, { type: 'sine', freq: jit(130), freqEnd: 190, freqDur: 0.16, atk: 0.05, dec: 0.16, gain: 0.18 }, bus, v);
      playModal(t + 0.11, [{ f: jit(960), dec: 0.05, g: 0.09 }, { f: jit(2140), dec: 0.03, g: 0.05 }], bus, v);
    },
    no(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.12);
      playTone(t, { type: 'sine', freq: jit(115), freqEnd: 56, freqDur: 0.032, atk: 0.002, dec: 0.042, gain: 0.34 }, bus, v);
      playModal(t, [{ f: jit(178), dec: 0.048, g: 0.26 }, { f: jit(345), dec: 0.032, g: 0.14 }], bus, v);
    },
    buy(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.28);
      playModal(t, [{ f: jit(188), dec: 0.055, g: 0.26 }, { f: jit(372), dec: 0.035, g: 0.14 }], bus, v);
      const hits = [0.012, r(0.042, 0.054), r(0.078, 0.098)];
      const pans = [-0.22, 0.18, -0.10];
      for (let i = 0; i < hits.length; i++) {
        const f = jit(1040 + i * 115, 0.06);
        playModal(t + hits[i], [
          { f, dec: 0.058, g: 0.20, pan: pans[i] },
          { f: Math.min(2400, f * 1.5), dec: 0.040, g: 0.13, pan: -pans[i] },
        ], bus, v);
      }
    },

    // ── Spine-Chilling Nightmare Monsters & Cinematic Bosses (strictly Nightmare / Boss encounters!) ──
    roar(t, vol, v) {
      // TERRIFYING CINEMATIC BOSS ROAR: balanced sub-quake + FM chest growl + cutting triple-formant throat snarl + stereo hall echo!
      const bus = makeBus(t, vol, v, null, { directGain: 1.12, roomGain: 1.15 });
      // 1. Controlled infrasonic sub-quake (supports weight without drowning vocal formants or squashing crest!)
      playTone(t, { type: 'sine', freq: jit(48, 0.05), freqEnd: 24, freqDur: 1.48, pts: [[0.14, 0.26], [0.68, 0.22], [1.56, 0]] }, bus, v);
      // 2. Nonlinear FM mid-chest growl (adds terrifying grit that translates on laptop & iPad speakers!)
      playFM(t + 0.02, {
        freq: jit(92, 0.06), freqEnd: 48, freqDur: 1.38,
        ratio: 1.62, index: 165, indexEnd: 35, indexDur: 1.15,
        pts: [[0.10, 0.28], [0.46, 0.34], [1.44, 0]],
        pan: -0.22,
      }, bus, v);
      // 3. Primary deep triple-formant throat roar (215->145 Hz, 590->380 Hz, 1420->860 Hz — huge presence!)
      playVoice(t + 0.015, {
        f0: jit(66, 0.06), f1: jit(38, 0.06), dur: 1.50,
        F1: 215, F1End: 145, F2: 590, F2End: 380, F3: 1420, F3End: 860,
        Q1: 3.2, Q2: 3.8, Q3: 4.4, g1: 0.72, g2: 0.62, g3: 0.44,
        vibRate: 3.6, vibDepth: 4.6, rattleRate: 19, rattleDepth: 18,
        breath: 0.56, sawGain: 0.76,
        pts: [[0.12, 0.64], [0.48, 0.72], [1.54, 0]],
        pan: -0.16,
      }, bus, v);
      // 4. Secondary raspy upper-throat false-cord snarl (cuts cleanly through mix in stereo!)
      playVoice(t + 0.04, {
        f0: jit(132, 0.06), f1: jit(72, 0.06), dur: 1.30,
        F1: 480, F1End: 300, F2: 1240, F2End: 740, F3: 2280, F3End: 1380,
        Q1: 2.8, Q2: 3.4, Q3: 4.2, g1: 0.64, g2: 0.56, g3: 0.36,
        vibRate: 7.2, vibDepth: 10.0, rattleRate: 28, rattleDepth: 26,
        breath: 0.64, sawGain: 0.58,
        pts: [[0.14, 0.48], [0.46, 0.56], [1.34, 0]],
        pan: 0.26,
      }, bus, v);
      // 5. Gravelly vocal roar air + huge reverberant chamber echo tail
      playNoise(bufs.pink, t + 0.03, { filter: 'bandpass', freq: 860, freqEnd: 290, freqDur: 1.44, q: 0.95, pts: [[0.12, 0.46], [0.54, 0.40], [1.48, 0]] }, bus, v);
      playChamberEcho(t + 0.08, { gain: 0.54, taps: 5, cut: 3400, dec: 0.34, hallTail: true, tailDur: 1.32, tailCut: 1150, hallTailGain: 0.80 }, bus, v);
    },

    boss_telegraph(t, vol, v) {
      // Dreadful attack windup: infrasonic intake + dark warhorn brass swell + grinding structural tension
      const bus = makeBus(t, vol, v, null, { directGain: 1.06, roomGain: 0.98 });
      const dur = 0.88;
      playTone(t, { type: 'sine', freq: jit(38, 0.05), freqEnd: jit(74, 0.05), freqDur: dur * 0.84, pts: [[dur * 0.72, 0.34], [dur, 0]] }, bus, v);
      playTone(t + 0.03, {
        type: 'sawtooth', freq: jit(65.4, 0.03), freqEnd: jit(61.7, 0.03), freqDur: dur,
        filter: 'lowpass', filterFreq: 240, filterFreqEnd: 1240, filterDur: dur * 0.82, filterQ: 2.4,
        pts: [[dur * 0.76, 0.44], [dur, 0]], pan: -0.24,
      }, bus, v);
      playTone(t + 0.04, {
        type: 'sawtooth', freq: jit(98.0, 0.03), freqEnd: jit(92.5, 0.03), freqDur: dur,
        filter: 'bandpass', filterFreq: 420, filterFreqEnd: 1520, filterDur: dur * 0.82, filterQ: 2.0,
        pts: [[dur * 0.76, 0.34], [dur, 0]], pan: 0.26,
      }, bus, v);
      playNoise(bufs.pink, t, {
        filter: 'bandpass', freq: jit(280, 0.08), freqEnd: jit(1080, 0.08), freqDur: dur * 0.85,
        q: 2.0, pts: [[dur * 0.65, 0.36], [dur, 0]],
      }, bus, v);
    },

    growl(t, vol, v) {
      // Menacing chest dread + nonlinear FM vocal-tract predator growl + chamber tail
      const bus = makeBus(t, vol, v, null, { directGain: 1.04, roomGain: 0.84 });
      playTone(t, { type: 'sine', freq: jit(42, 0.05), freqEnd: 31, freqDur: 0.90, pts: [[0.14, 0.24], [0.52, 0.20], [0.94, 0]] }, bus, v);
      playFM(t + 0.02, {
        freq: jit(72, 0.06), freqEnd: 48, freqDur: 0.88,
        ratio: 1.58, index: 118, indexEnd: 26, indexDur: 0.75,
        pts: [[0.12, 0.26], [0.46, 0.32], [0.90, 0]], pan: -0.20,
      }, bus, v);
      playVoice(t, {
        f0: jit(62, 0.06), f1: jit(42, 0.06), dur: 0.92,
        F1: 250, F2: 640, F3: 1460, Q1: 3.2, Q2: 3.8, Q3: 4.5, g1: 0.74, g2: 0.56, g3: 0.34,
        vibRate: 4.4, vibDepth: 4.2, rattleRate: 20, rattleDepth: 18,
        breath: 0.44, sawGain: 0.72,
        pts: [[0.12, 0.48], [0.46, 0.58], [0.94, 0]], pan: 0.18,
      }, bus, v);
      playNoise(bufs.brown, t, { filter: 'lowpass', freq: 480, pts: [[0.16, 0.28], [0.52, 0.30], [0.94, 0]] }, bus, v);
      playChamberEcho(t + 0.08, { gain: 0.30, taps: 3, cut: 2400, dec: 0.24, hallTail: true, tailDur: 0.68 }, bus, v);
    },

    slam(t, vol, v) {
      // EARTH-SHAKING BOSS SLAM: sub-bass shock drop + stone/masonry fracture + stereo rubble + massive chamber slapback!
      const bus = makeBus(t, vol, v, null, { directGain: 1.56, roomGain: 1.42 });
      playTone(t, { type: 'sine', freq: jit(74, 0.06), freqEnd: 18, freqDur: 0.42, atk: 0.002, dec: 0.50, gain: 1.12 }, bus, v);
      playNoise(bufs.gunpowder, t, { filter: 'bandpass', freq: jit(1180, 0.08), freqEnd: 240, freqDur: 0.16, q: 0.85, atk: 0.002, dec: 0.18, gain: 0.86 }, bus, v);
      playModal(t, [
        { f: jit(96), dec: 0.20, g: 0.36, pan: -0.18 },
        { f: jit(195), dec: 0.14, g: 0.24, pan: 0.18 },
        { f: jit(360), dec: 0.09, g: 0.16, pan: -0.10 },
      ], bus, v);
      playNoise(bufs.pink, t, { filter: 'lowpass', freq: jit(1680), freqEnd: 210, freqDur: 0.34, atk: 0.003, dec: 0.38, gain: 0.76 }, bus, v);
      playNoise(bufs.crackle, t + 0.012, { filter: 'bandpass', freq: jit(1480), q: 1.4, atk: 0.004, dec: 0.28, gain: 0.52, pan: 0.24 }, bus, v);
      scatter(t + 0.08, jit(1420, 0.14), 0.26, bus, v, -0.45);
      playChamberEcho(t, { gain: 0.74, taps: 5, cut: 3400, dec: 0.28, hallTail: true, tailDur: 1.05, hallTailGain: 0.92 }, bus, v);
    },

    hstep(t, vol, v) {
      // Heavy irregular stalking hunter footstep echoing down dark tiled corridors!
      const vi = nextRR('hstep', 4);
      const side = (vi & 1) ? 0.18 : -0.18;
      const bus = makeBus(t, vol, v, null, { directGain: 1.18, roomGain: 1.10 });
      playTone(t, { type: 'sine', freq: jit(66, 0.08), freqEnd: 24, freqDur: 0.16, atk: 0.003, dec: 0.24, gain: 0.84, pan: side * 0.5 }, bus, v);
      playNoise(bufs.brown, t, { filter: 'lowpass', freq: jit(340, 0.1), freqEnd: 115, freqDur: 0.11, atk: 0.002, dec: 0.12, gain: 0.52, pan: side }, bus, v);
      playTone(t + 0.004, { type: 'triangle', freq: jit(118, 0.09), freqEnd: 46, freqDur: 0.075, atk: 0.003, dec: 0.10, gain: 0.28 }, bus, v);
      const claws = rng() < 0.5 ? 3 : 2;
      const cPts = [];
      let dt = r(0.048, 0.078);
      for (let i = 0; i < claws; i++) {
        cPts.push([dt, 0], [dt + 0.003, r(0.18, 0.26)], [dt + r(0.018, 0.026), 0]);
        dt += r(0.026, 0.042);
      }
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(2250, 0.12), freqEnd: jit(2750, 0.12), freqDur: dt, q: 2.8, pts: cPts, pan: -side }, bus, v);
      playChamberEcho(t, { gain: 0.36, taps: 4, cut: 2800, dec: 0.18, hallTail: true, tailDur: 0.48 }, bus, v);
    },

    hbreath(t, vol, v) {
      // Uncanny close-proximity wet guttural predator rasp (completely distinct from human `pant` — zero harsh white static!)
      const bus = makeBus(t, vol, v, null, { directGain: 1.05, roomGain: 0.85 });
      const inDur = r(0.70, 0.92);
      const pause = r(0.09, 0.17);
      const exStart = t + inDur + pause;
      const exDur = r(0.95, 1.24);
      // 1. Slow hollow nasal/throat predator inhale (two warm low-mid formants, strictly LP < 2.2 kHz)
      playNoise(bufs.brown, t, {
        filter: 'bandpass', freq: jit(340, 0.08), freqEnd: jit(540, 0.08), freqDur: inDur, q: 3.4,
        filter2: 'lowpass', freq2: 1900,
        pts: [[inDur * 0.22, 0.26], [inDur * 0.52, 0.42], [inDur * 0.78, 0.28], [inDur, 0]],
        pan: -0.14,
      }, bus, v);
      playNoise(bufs.pink, t + 0.04, {
        filter: 'bandpass', freq: jit(920, 0.09), freqEnd: jit(1280, 0.09), freqDur: inDur * 0.88, q: 4.6,
        filter2: 'lowpass', freq2: 2100,
        pts: [[inDur * 0.26, 0.16], [inDur * 0.54, 0.26], [inDur * 0.88, 0]],
        pan: 0.14,
      }, bus, v);
      // 2. Wet guttural triple-formant predator exhale with low false-cord rattle
      playVoice(exStart, {
        f0: jit(44, 0.08), f1: jit(26, 0.08), dur: exDur,
        F1: jit(245, 0.08), F1End: jit(180, 0.08), F2: jit(610, 0.08), F2End: jit(420, 0.08), F3: jit(1180, 0.08), F3End: jit(820, 0.08),
        Q1: 4.0, Q2: 4.8, Q3: 5.4, g1: 0.76, g2: 0.44, g3: 0.22,
        vibRate: r(2.4, 3.8), vibDepth: r(2.8, 4.8),
        rattleRate: r(18, 26), rattleDepth: r(15, 22), breath: 0.62, sawGain: 0.48,
        pts: [[0.14, 0.54], [exDur * 0.46, 0.48], [exDur * 0.78, 0.26], [exDur, 0]],
      }, bus, v);
    },

    hscream(t, vol, v) {
      // BLOOD-CURDLING NIGHTMARE PREDATOR/BANSHEE SHRIEK: multi-formant shriek + dissonant pitch-bent metallic scrape + huge cavernous chamber echo!
      const bus = makeBus(t, vol, v, null, { directGain: 1.14, roomGain: 1.20 });
      const dur = r(1.30, 1.54);
      // 1. Shock impact sub-punch
      playTone(t, { type: 'sine', freq: jit(82, 0.07), freqEnd: 28, freqDur: 0.26, atk: 0.004, dec: 0.34, gain: 0.56 }, bus, v);
      // 2. Dissonant pitch-bent metallic predator scrape (tritone/inharmonic FM screech panned wide!)
      playFM(t + 0.03, {
        freq: jit(940, 0.07),
        freqPts: [[0.16, jit(1480, 0.07)], [0.58, jit(1120, 0.07)], [dur * 0.92, jit(620, 0.08)]],
        ratio: 1.414,
        index: 620, indexEnd: 85, indexDur: dur * 0.85,
        pts: [[0.08, 0.24], [0.42, 0.28], [dur * 0.92, 0]],
        pan: 0.38,
      }, bus, v);
      // 3. Primary banshee vocal-tract shriek (3 formants, wild vibrato + false-cord tear)
      const peakF = jit(690, 0.08);
      playVoice(t + 0.02, {
        f0: jit(320, 0.08), dur,
        fPts: [[0.11, peakF], [0.34, peakF * r(1.08, 1.18)], [0.52, peakF * r(0.74, 0.84)], [0.78, peakF * r(0.96, 1.10)], [dur, jit(310, 0.1)]],
        F1: jit(760, 0.08), F1Pts: [[0.18, jit(1180, 0.08)], [dur, jit(720, 0.08)]],
        F2: jit(1620, 0.08), F2Pts: [[0.22, jit(2350, 0.06)], [dur, jit(1350, 0.08)]],
        F3: jit(2650, 0.06), F3End: jit(1850, 0.08),
        Q1: 3.2, Q2: 3.8, Q3: 4.5, g1: 0.72, g2: 0.44, g3: 0.24,
        vibRate: r(10.0, 14.0), vibDepth: r(26, 42), rattleRate: r(28, 40), rattleDepth: r(44, 64),
        breath: 0.64, sawGain: 0.56,
        pts: [[0.06, 0.62], [0.42, 0.56], [0.85, 0.44], [dur, 0]],
        pan: -0.24,
      }, bus, v);
      // 4. Abyssal guttural under-roar layer
      playVoice(t + 0.015, {
        f0: jit(102, 0.08), f1: jit(46, 0.08), dur: dur + 0.10,
        F1: jit(320, 0.08), F1End: jit(195, 0.08), F2: jit(760, 0.08), F2End: jit(460, 0.08),
        Q1: 3.2, Q2: 4.0, vibRate: r(5, 7.5), vibDepth: r(8, 14), rattleRate: r(20, 28), rattleDepth: r(18, 26),
        breath: 0.46, sawGain: 0.58,
        pts: [[0.08, 0.48], [0.55, 0.42], [dur + 0.08, 0]],
        pan: 0.18,
      }, bus, v);
      // 5. Huge cavernous tiled-hall scream echo tail!
      playChamberEcho(t + 0.06, { gain: 0.56, taps: 5, cut: 4200, dec: 0.34, hallTail: true, tailDur: 1.40, tailCut: 1450, hallTailGain: 0.80 }, bus, v);
    },

    hurt(t, vol, v) {
      const bus = makeBus(t, vol, v, null, { directGain: 1.24, roomGain: 0.28 });
      playTone(t, { type: 'sine', freq: jit(118), freqEnd: 42, freqDur: 0.075, atk: 0.002, dec: 0.095, gain: 0.68 }, bus, v);
      playVoice(t + 0.01, {
        f0: jit(114), f1: jit(74), dur: 0.17, F1: 420, F2: 920, Q1: 4.2, Q2: 5.2,
        vibRate: 5.5, vibDepth: 4, breath: 0.34, sawGain: 0.54,
        pts: [[0.018, 0.48], [0.065, 0.34], [0.18, 0]],
      }, bus, v);
    },

    die(t, vol, v) {
      const bus = makeBus(t, vol, v, null, { directGain: 1.20, roomGain: 0.55 });
      playTone(t, { type: 'sine', freq: jit(98), freqEnd: 42, freqDur: 0.065, atk: 0.003, dec: 0.08, gain: 0.44 }, bus, v);
      playTone(t + 0.13, { type: 'sine', freq: jit(110), freqEnd: 32, freqDur: 0.12, atk: 0.003, dec: 0.145, gain: 0.68 }, bus, v);
      playNoise(bufs.pink, t + 0.13, { filter: 'bandpass', freq: jit(680), freqEnd: 240, freqDur: 0.095, q: 1.4, atk: 0.004, dec: 0.105, gain: 0.36 }, bus, v);
      playVoice(t + 0.03, {
        f0: jit(104), f1: jit(50), dur: 0.65, F1: 430, F1End: 260, F2: 880, F2End: 580,
        vibRate: 4.2, vibDepth: 3.5, breath: 0.44, sawGain: 0.46,
        pts: [[0.05, 0.46], [0.28, 0.30], [0.78, 0]],
      }, bus, v);
    },

    mdie(t, vol, v) {
      const bus = makeBus(t, vol, v, null, { directGain: 1.18, roomGain: 0.65 });
      playModal(t, [{ f: jit(370), dec: 0.045, g: 0.30, type: 'triangle', pan: -0.16 }], bus, v);
      playModal(t + r(0.08, 0.105), [{ f: jit(740), dec: 0.040, g: 0.22, pan: 0.16 }], bus, v);
      playNoise(bufs.crackle, t + 0.02, { filter: 'bandpass', freq: jit(960), freqEnd: 310, freqDur: 0.36, q: 1.7, atk: 0.015, dec: 0.38, gain: 0.48 }, bus, v);
      playVoice(t + 0.015, {
        f0: jit(138), f1: jit(44), dur: 0.58, F1: 350, F1End: 220, F2: 800, F2End: 510,
        vibRate: 5, vibDepth: 4.5, rattleRate: 24, rattleDepth: 18, breath: 0.38, sawGain: 0.62,
        pts: [[0.04, 0.54], [0.26, 0.34], [0.60, 0]],
      }, bus, v);
      playChamberEcho(t + 0.04, { gain: 0.28, taps: 3, cut: 2600, dec: 0.18 }, bus, v);
    },

    // ── Completely Revamped Organic Human Breathing (ZERO harsh white-noise / static gasps!) ──
    pant(t, vol, v) {
      // Subtle, 1:1 realistic human exertion breath: smooth slow asymmetric inhale/exhale arc,
      // warm dual vocal-tract formants (chest/throat 410..500 Hz + open mouth 1180..1460 Hz)
      // with strict 2.4 kHz high-cut ceiling so zero static/hiss ever enters the mix!
      const vi = nextRR('pant', 4);
      const sh = [0.95, 1.0, 1.05, 0.97][vi];
      const bus = makeBus(t, vol * 0.88, v, 0.08);
      const inDur = r(0.20, 0.26);
      const pause = r(0.055, 0.085);
      const exStart = t + inDur + pause;
      const exDur = r(0.28, 0.38);

      // Soft inhale: warm chest/throat formant (420->490 Hz) + gentle mouth air (1240->1480 Hz), strict LP 2.4 kHz
      playNoise(bufs.brown, t, {
        filter: 'bandpass', freq: jit(415 * sh, 0.06), freqEnd: jit(495 * sh, 0.06), freqDur: inDur, q: 2.3,
        filter2: 'lowpass', freq2: 2200,
        pts: [[inDur * 0.32, 0.28], [inDur * 0.62, 0.42], [inDur * 0.88, 0.20], [inDur, 0]],
      }, bus, v);
      playNoise(bufs.pink, t + 0.015, {
        filter: 'bandpass', freq: jit(1240 * sh, 0.06), freqEnd: jit(1480 * sh, 0.06), freqDur: inDur * 0.9, q: 3.0,
        filter2: 'lowpass', freq2: 2450,
        pts: [[inDur * 0.35, 0.16], [inDur * 0.65, 0.24], [inDur * 0.90, 0]],
      }, bus, v);

      // Gentle warm exhale: relaxed throat resonance (460->370 Hz) + soft mouth breath (1180->920 Hz), strict LP 2.3 kHz
      playNoise(bufs.brown, exStart, {
        filter: 'bandpass', freq: jit(465 * sh, 0.06), freqEnd: jit(365 * sh, 0.06), freqDur: exDur, q: 2.2,
        filter2: 'lowpass', freq2: 2100,
        pts: [[exDur * 0.22, 0.46], [exDur * 0.52, 0.38], [exDur * 0.82, 0.18], [exDur, 0]],
      }, bus, v);
      playNoise(bufs.pink, exStart + 0.01, {
        filter: 'bandpass', freq: jit(1180 * sh, 0.06), freqEnd: jit(910 * sh, 0.06), freqDur: exDur * 0.92, q: 2.8,
        filter2: 'lowpass', freq2: 2350,
        pts: [[exDur * 0.20, 0.24], [exDur * 0.48, 0.18], [exDur * 0.86, 0]],
      }, bus, v);
    },

    swim_breath(t, vol, v) { sounds.breath_gasp(t, vol * 0.72, v); },

    breath_gasp(t, vol, v) {
      // Crisp realistic surface-break recovery gasp after being underwater: warm vocal-tract intake + water droplets shedding
      const bus = makeBus(t, vol, v);
      const inDur = r(0.24, 0.32);
      const exStart = t + inDur + 0.08;
      const exDur = r(0.32, 0.42);
      // Fresh organic air intake (throat + mouth vocal-tract formants, LP < 2.6 kHz — zero static!)
      playNoise(bufs.brown, t, {
        filter: 'bandpass', freq: jit(450, 0.06), freqEnd: jit(580, 0.06), freqDur: inDur, q: 2.2,
        filter2: 'lowpass', freq2: 2400,
        pts: [[inDur * 0.20, 0.34], [inDur * 0.55, 0.38], [inDur, 0]],
      }, bus, v);
      playNoise(bufs.pink, t + 0.01, {
        filter: 'bandpass', freq: jit(1340, 0.06), freqEnd: jit(1620, 0.06), freqDur: inDur * 0.9, q: 2.9,
        filter2: 'lowpass', freq2: 2600,
        pts: [[inDur * 0.22, 0.18], [inDur * 0.55, 0.20], [inDur * 0.92, 0]],
      }, bus, v);
      // Soft recovery exhale
      playNoise(bufs.brown, exStart, {
        filter: 'bandpass', freq: jit(440, 0.06), freqEnd: jit(340, 0.06), freqDur: exDur, q: 2.2,
        filter2: 'lowpass', freq2: 2100,
        pts: [[exDur * 0.24, 0.22], [exDur * 0.62, 0.15], [exDur, 0]],
      }, bus, v);
      // Tiny droplets running off face into water
      playBubbles(t + 0.04, 3, 620, 1380, 0.28, 0.10, bus, v, 0.44);
    },

    beat(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.24);
      const gap = r(0.175, 0.215);
      playTone(t, { type: 'sine', freq: jit(58, 0.05), freqEnd: 30, freqDur: 0.085, atk: 0.008, dec: 0.135, gain: 0.78 }, bus, v);
      playNoise(bufs.brown, t, { filter: 'lowpass', freq: jit(135, 0.08), freqEnd: 62, freqDur: 0.095, atk: 0.006, dec: 0.10, gain: 0.42 }, bus, v);
      playTone(t + gap, { type: 'sine', freq: jit(70, 0.05), freqEnd: 37, freqDur: 0.065, atk: 0.005, dec: 0.095, gain: 0.56 }, bus, v);
      playNoise(bufs.brown, t + gap, { filter: 'lowpass', freq: jit(165, 0.08), freqEnd: 74, freqDur: 0.068, atk: 0.004, dec: 0.072, gain: 0.30 }, bus, v);
      playNoise(bufs.pink, t + 0.03, { filter: 'lowpass', freq: 210, pts: [[0.06, 0.08], [0.16, 0.05], [0.28, 0]] }, bus, v);
    },

    clunk(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.46);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(640), q: 1.8, atk: 0.003, dec: 0.042, gain: 0.26 }, bus, v);
      playModal(t + r(0.036, 0.048), [
        { f: jit(215), dec: 0.16, g: 0.28 }, { f: jit(465), dec: 0.12, g: 0.20 },
        { f: jit(890), dec: 0.08, g: 0.12 }, { f: jit(1340), dec: 0.055, g: 0.07 },
      ], bus, v);
    },

    dark(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.72);
      playModal(t, [{ f: jit(158), dec: 0.09, g: 0.26 }, { f: jit(385), dec: 0.06, g: 0.16 }, { f: jit(770), dec: 0.04, g: 0.09 }], bus, v);
      playNoise(bufs.crackle, t + 0.008, { filter: 'bandpass', freq: jit(1120), q: 2.0, atk: 0.003, dec: 0.085, gain: 0.28 }, bus, v);
      playTone(t, { type: 'sawtooth', freq: 60, freqEnd: 24, freqDur: 1.05, filter: 'lowpass', filterFreq: 380, pts: [[0.03, 0.18], [0.35, 0.14], [1.1, 0]] }, bus, v);
      playTone(t, { type: 'sine', freq: 120, freqEnd: 46, freqDur: 0.95, pts: [[0.02, 0.16], [0.28, 0.11], [0.98, 0]] }, bus, v);
      playTone(t, { type: 'sine', freq: 180, freqEnd: 68, freqDur: 0.75, pts: [[0.015, 0.09], [0.2, 0.05], [0.78, 0]] }, bus, v);
    },

    lvl(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.84);
      const f0 = jit(138, 0.03);
      playNoise(bufs.pink, t, { filter: 'lowpass', freq: 420, atk: 0.006, dec: 0.045, gain: 0.18 }, bus, v);
      playModal(t, [
        { f: f0, atk: 0.014, dec: 2.15, g: 0.30 },
        { f: f0 * 1.20, atk: 0.016, dec: 1.65, g: 0.18 },
        { f: f0 * 1.50, atk: 0.014, dec: 1.25, g: 0.13 },
        { f: f0 * 2.02, atk: 0.012, dec: 0.85, g: 0.08 },
      ], bus, v);
    },

    won(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.66);
      playTone(t, { type: 'sine', freq: jit(68), freqEnd: 24, freqDur: 0.24, atk: 0.006, dec: 0.28, gain: 0.44 }, bus, v);
      playNoise(bufs.brown, t + 0.02, { filter: 'lowpass', freq: 210, pts: [[0.08, 0.42], [0.55, 0.36], [1.05, 0]] }, bus, v);
      playNoise(bufs.pink, t + 0.22, { filter: 'bandpass', freq: jit(540), freqEnd: jit(860), freqDur: 1.4, q: 1.3, pts: [[0.45, 0.28], [1.15, 0.34], [2.45, 0]] }, bus, v);
      // Warm open-sky harmonic chord bloom
      playModal(t + 0.35, [
        { f: 220, atk: 0.25, dec: 2.1, g: 0.14 },
        { f: 330, atk: 0.30, dec: 2.0, g: 0.12 },
        { f: 440, atk: 0.35, dec: 1.9, g: 0.10 },
      ], bus, v);
    },

    saw(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.36);
      const t0 = safeT(t);
      const src = ctx.createBufferSource();
      src.buffer = bufs.pink;
      src.loop = true;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.setValueAtTime(1.5, t0);
      bp.frequency.setValueAtTime(safeF(jit(420)), t0);
      bp.frequency.exponentialRampToValueAtTime(safeF(jit(1380)), t0 + 0.18);
      bp.frequency.exponentialRampToValueAtTime(safeF(jit(340)), t0 + 0.44);

      const chopOsc = ctx.createOscillator();
      chopOsc.type = 'sine';
      chopOsc.frequency.setValueAtTime(jit(44, 0.08), t0);
      const chopDepth = ctx.createGain();
      chopDepth.gain.setValueAtTime(0.32, t0);
      const chopMod = ctx.createGain();
      chopMod.gain.setValueAtTime(0.65, t0);
      chopOsc.connect(chopDepth);
      chopDepth.connect(chopMod.gain);

      const envG = ctx.createGain();
      const end = envShape(envG, t0, [[0.14, 0.46], [0.22, 0.48], [0.46, 0]]);
      src.connect(bp); bp.connect(chopMod); chopMod.connect(envG); envG.connect(bus);

      src.start(t0, rng() * 1.2);
      chopOsc.start(t0);
      src.stop(end + 0.015);
      chopOsc.stop(end + 0.015);
      v.nodes.push(src, bp, chopOsc, chopDepth, chopMod, envG);
      v.sources.push(src, chopOsc);
      if (end + 0.02 > v.endAt) v.endAt = end + 0.02;

      playTone(t0, { type: 'sine', freq: jit(540), freqEnd: jit(440), freqDur: 0.44, pts: [[0.16, 0.07], [0.45, 0]] }, bus, v);
      playTone(t0, { type: 'sine', freq: jit(1160), freqEnd: jit(940), freqDur: 0.44, pts: [[0.16, 0.04], [0.45, 0]] }, bus, v);
    },

    // ── Distant Facility & Environmental Events ──
    tube(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.45);
      const humBase = rng() < 0.7 ? 100 : 120;
      const k1 = r(0.015, 0.035), k2 = k1 + r(0.095, 0.145), k3 = k2 + r(0.085, 0.135);
      const endT = Math.max(0.50, k3 + r(0.22, 0.28));
      const humPts = [
        [k1, 0.02], [k1 + 0.01, 0.24], [k1 + 0.06, 0.20], [k1 + 0.075, 0.01],
        [k2, 0.01], [k2 + 0.01, 0.28], [k2 + 0.055, 0.18], [k2 + 0.07, 0.02],
        [k3, 0.03], [k3 + 0.012, 0.34], [endT - 0.04, 0.26], [endT, 0],
      ];
      playTone(t, { type: 'sawtooth', freq: jit(humBase, 0.01), filter: 'lowpass', filterFreq: 560, filterQ: 1.2, pts: humPts }, bus, v);
      playTone(t, { type: 'sine', freq: jit(humBase * 2, 0.01), pts: humPts.map(([dt, g]) => [dt, g * 0.45]) }, bus, v);
      const snapPts = [];
      for (const kt of [k1, k2, k3]) snapPts.push([kt, 0], [kt + 0.003, 0.26], [kt + 0.022, 0]);
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(2250, 0.1), q: 2.2, pts: snapPts }, bus, v);
    },

    wind(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.72);
      const dur = r(1.90, 2.20), pk = dur * r(0.38, 0.48);
      playNoise(bufs.brown, t, {
        filter: 'lowpass', freq: jit(155, 0.1), freqPts: [[pk, jit(320, 0.1)], [dur, jit(125, 0.1)]],
        pts: [[pk * 0.55, 0.26], [pk, 0.46], [dur * 0.76, 0.24], [dur, 0]],
      }, bus, v);
      playNoise(bufs.pink, t + 0.04, {
        filter: 'bandpass', freq: jit(215, 0.1), freqPts: [[pk, jit(365, 0.1)], [dur * 0.95, jit(185, 0.1)]],
        q: r(3.0, 4.2), pts: [[pk * 0.6, 0.18], [pk * 1.05, 0.30], [dur * 0.78, 0.15], [dur * 0.96, 0]],
      }, bus, v);
    },

    far1(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.80);
      playTone(t, { type: 'sine', freq: jit(64, 0.09), freqEnd: 23, freqDur: 0.34, atk: 0.008, dec: 0.44, gain: 0.70 }, bus, v);
      playNoise(bufs.brown, t, { filter: 'lowpass', freq: jit(460, 0.12), freqEnd: 105, freqDur: 0.42, atk: 0.007, dec: 0.48, gain: 0.72 }, bus, v);
      playFM(t + 0.006, { freq: jit(112, 0.1), ratio: 2.48, index: 160, indexDur: 0.06, atk: 0.006, dec: 0.24, gain: 0.16 }, bus, v);
    },
    far2(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.70);
      const f = r(390, 680);
      playFM(t, { freq: f, freqEnd: f * r(0.985, 0.996), freqDur: 0.36, ratio: r(2.68, 2.86), index: f * 0.9, indexEnd: 2, indexDur: 0.038, atk: 0.003, dec: r(0.32, 0.52), gain: 0.24 }, bus, v);
      playTone(t, { type: 'sine', freq: f * r(0.42, 0.52), atk: 0.004, dec: r(0.34, 0.48), gain: 0.16 }, bus, v);
    },
    far3(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.72);
      const base = r(155, 225);
      const knocks = rng() < 0.55 ? 3 : 2;
      const thumpPts = [];
      let dt = 0;
      for (let i = 0; i < knocks; i++) {
        const g = 1 - i * 0.22;
        playFM(t + dt, { freq: jit(base, 0.04), ratio: 2.18, index: base * 1.1, indexEnd: 2, indexDur: 0.032, atk: 0.003, dec: r(0.14, 0.21), gain: 0.28 * g }, bus, v);
        thumpPts.push([dt + 0.004, 0.34 * g], [dt + 0.09, 0.10 * g]);
        dt += r(0.22, 0.35);
      }
      thumpPts.push([dt + 0.32, 0]);
      playNoise(bufs.brown, t, { filter: 'lowpass', freq: jit(260, 0.1), freqEnd: 155, freqDur: dt + 0.3, pts: thumpPts }, bus, v);
    },
    far4(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.74);
      const dur = r(1.15, 1.65), m1 = dur * 0.30, dip = dur * 0.50, m2 = dur * 0.76;
      playNoise(bufs.brown, t, { filter: 'lowpass', freq: jit(245, 0.1), freqEnd: jit(155, 0.1), freqDur: dur, pts: [[0.09, 0.36], [m1, 0.44], [dip, 0.22], [m2, 0.42], [dur, 0]] }, bus, v);
      playNoise(bufs.pink, t + 0.02, { filter: 'bandpass', freq: jit(430, 0.1), freqPts: [[m1, jit(660, 0.1)], [dip, jit(390, 0.1)], [m2, jit(580, 0.1)], [dur, jit(330, 0.1)]], q: 2.7, pts: [[0.08, 0.24], [m1, 0.34], [dip, 0.14], [m2, 0.31], [dur, 0]] }, bus, v);
      playTone(t + dur * 0.94, { type: 'sine', freq: jit(68, 0.09), freqEnd: 34, freqDur: 0.09, atk: 0.005, dec: 0.12, gain: 0.26 }, bus, v);
    },
    far5(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.82);
      const dur = r(1.85, 2.40), f0 = r(96, 146);
      playVoice(t, {
        f0, dur,
        fPts: [[dur * 0.34, f0 * 1.10], [dur * 0.72, f0 * 0.88], [dur, f0 * 0.75]],
        F1: jit(290, 0.09), F1Pts: [[dur * 0.42, jit(385, 0.09)], [dur, jit(225, 0.09)]],
        F2: jit(630, 0.09), F2Pts: [[dur * 0.42, jit(840, 0.09)], [dur, jit(490, 0.09)]],
        Q1: 5.5, Q2: 6.4, vibRate: r(2.6, 4.1), vibDepth: r(2.5, 5.0),
        breath: 0.66, sawGain: 0.28, g1: 0.74, g2: 0.30,
        pts: [[dur * 0.26, 0.28], [dur * 0.52, 0.36], [dur * 0.82, 0.18], [dur, 0]],
      }, bus, v);
    },
    far6(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.78);
      const dur = r(1.25, 1.65), f0 = r(78, 118), drift = rng() < 0.5 ? 1.10 : 0.91;
      playFM(t, { freq: f0, freqEnd: f0 * drift, freqDur: dur, ratio: 2.46, index: f0 * 1.1, indexEnd: 3, indexDur: dur * 0.55, pts: [[0.05, 0.26], [dur * 0.35, 0.24], [dur, 0]] }, bus, v);
      playTone(t + 0.01, { type: 'sine', freq: f0 * 2.018, freqEnd: f0 * 2.018 * drift, freqDur: dur, pts: [[0.06, 0.13], [dur * 0.45, 0.10], [dur * 0.9, 0]] }, bus, v);
    },

    // ── 1:1 Photorealistic Building, HVAC Ventilation & Subterranean Chamber Foley ──
    vent(t, vol, v) {
      // Realistic overhead HVAC ventilation duct rush + subtle 50/100/150 Hz blower hum + metallic duct resonance
      const bus = makeBus(t, vol, v, 0.62);
      const dur = r(1.4, 2.0);
      const mains = rng() < 0.5 ? 50 : 60;
      playTone(t, { type: 'sine', freq: mains, pts: [[0.25, 0.07], [dur * 0.65, 0.06], [dur, 0]] }, bus, v);
      playTone(t, { type: 'sine', freq: mains * 2, pts: [[0.25, 0.04], [dur * 0.65, 0.035], [dur, 0]] }, bus, v);
      playNoise(bufs.brown, t, {
        filter: 'bandpass', freq: jit(195, 0.08), freqEnd: jit(230, 0.08), freqDur: dur, q: 2.2,
        pts: [[0.25, 0.34], [dur * 0.60, 0.30], [dur, 0]], pan: -0.22,
      }, bus, v);
      playNoise(bufs.pink, t + 0.04, {
        filter: 'bandpass', freq: jit(380, 0.08), freqEnd: jit(310, 0.08), freqDur: dur, q: 1.8,
        filter2: 'lowpass', freq2: 1450,
        pts: [[0.30, 0.24], [dur * 0.65, 0.20], [dur, 0]], pan: 0.22,
      }, bus, v);
    },

    duct_hum(t, vol, v) {
      // Authentic air-handling unit transformer/blower hum (subtle 50/100/150/200 Hz ratios + smooth duct air)
      const bus = makeBus(t, vol, v, 0.54);
      const dur = r(1.3, 1.8);
      const base = rng() < 0.5 ? 50 : 60;
      playTone(t, { type: 'sine', freq: base, pts: [[0.22, 0.14], [dur * 0.72, 0.13], [dur, 0]] }, bus, v);
      playTone(t, { type: 'sine', freq: base * 2 + 0.18, pts: [[0.24, 0.08], [dur * 0.72, 0.075], [dur, 0]], pan: -0.18 }, bus, v);
      playTone(t, { type: 'sine', freq: base * 3, pts: [[0.26, 0.035], [dur * 0.70, 0.030], [dur, 0]], pan: 0.18 }, bus, v);
      playNoise(bufs.brown, t, { filter: 'lowpass', freq: 240, pts: [[0.24, 0.24], [dur * 0.72, 0.20], [dur, 0]] }, bus, v);
    },

    air_rush(t, vol, v) {
      // Turbulent louver pressure surge through large galvanized HVAC duct
      const bus = makeBus(t, vol, v, 0.66);
      const dur = r(1.1, 1.6);
      playNoise(bufs.brown, t, {
        filter: 'bandpass', freq: jit(220, 0.08), freqPts: [[dur * 0.42, jit(440, 0.08)], [dur, jit(190, 0.08)]],
        q: 1.5, pts: [[dur * 0.32, 0.36], [dur * 0.58, 0.42], [dur, 0]], pan: -0.26,
      }, bus, v);
      playNoise(bufs.pink, t + 0.03, {
        filter: 'bandpass', freq: jit(580, 0.09), freqPts: [[dur * 0.45, jit(1120, 0.09)], [dur, jit(420, 0.09)]],
        q: 1.8, filter2: 'lowpass', freq2: 2200,
        pts: [[dur * 0.34, 0.24], [dur * 0.60, 0.28], [dur, 0]], pan: 0.28,
      }, bus, v);
    },

    pipe_creak(t, vol, v) {
      // Realistic thermal expansion creak & groaning stress inside steel water/steam pipes
      const bus = makeBus(t, vol, v, 0.72);
      const dur = r(0.52, 0.84);
      const f0 = r(160, 290);
      playFM(t, {
        freq: f0, freqPts: [[dur * 0.45, f0 * r(1.06, 1.18)], [dur, f0 * r(0.88, 0.96)]],
        ratio: r(2.34, 2.78), index: f0 * 0.72, indexEnd: 12, indexDur: dur * 0.85,
        pts: [[dur * 0.22, 0.18], [dur * 0.56, 0.24], [dur, 0]], pan: r(-0.4, 0.4),
      }, bus, v);
      playNoise(bufs.crackle, t + 0.02, {
        filter: 'bandpass', freq: jit(880, 0.12), q: 4.5,
        pts: [[dur * 0.28, 0.16], [dur * 0.65, 0.12], [dur, 0]],
      }, bus, v);
      playChamberEcho(t, { gain: 0.24, taps: 3, cut: 2800, dec: 0.18 }, bus, v);
    },

    fluorescent_buzz(t, vol, v) {
      // Subtle realistic aging fluorescent / sodium lamp ballast hum + occasional soft starter tick
      const bus = makeBus(t, vol, v, 0.36);
      const dur = r(0.9, 1.4);
      const base = rng() < 0.5 ? 100 : 120;
      playTone(t, { type: 'sawtooth', freq: base, filter: 'bandpass', filterFreq: base * 2.5, filterQ: 2.2, pts: [[0.14, 0.12], [dur * 0.72, 0.10], [dur, 0]] }, bus, v);
      playTone(t, { type: 'sine', freq: base * 2 + 0.3, pts: [[0.14, 0.07], [dur * 0.72, 0.06], [dur, 0]] }, bus, v);
      if (rng() < 0.6) {
        playNoise(bufs.crackle, t + r(0.08, 0.25), { filter: 'bandpass', freq: jit(2400, 0.1), q: 3.0, atk: 0.001, dec: 0.015, gain: 0.16 }, bus, v);
      }
    },

    water_pipe_flow(t, vol, v) {
      // Distant pressurized plumbing water rushing inside concrete walls
      const bus = makeBus(t, vol, v, 0.64);
      const dur = r(1.1, 1.6);
      playNoise(bufs.brown, t, {
        filter: 'bandpass', freq: jit(260, 0.10), freqEnd: jit(190, 0.10), freqDur: dur, q: 1.6,
        pts: [[0.22, 0.32], [dur * 0.62, 0.28], [dur, 0]], pan: -0.24,
      }, bus, v);
      playNoise(bufs.water, t + 0.04, {
        filter: 'bandpass', freq: jit(680, 0.10), freqEnd: jit(460, 0.10), freqDur: dur, q: 1.9,
        filter2: 'lowpass', freq2: 1400,
        pts: [[0.26, 0.24], [dur * 0.64, 0.20], [dur, 0]], pan: 0.24,
      }, bus, v);
    },

    drain_gurgle(t, vol, v) {
      // Realistic pool overflow drain glugging & resonant air-pocket Minnaert bubbles
      const bus = makeBus(t, vol, v, 0.66);
      const dur = r(0.58, 0.85);
      playNoise(bufs.water, t, {
        filter: 'bandpass', freq: jit(540, 0.10), freqEnd: jit(260, 0.10), freqDur: dur, q: 2.4,
        pts: [[0.08, 0.26], [dur * 0.55, 0.24], [dur, 0]],
      }, bus, v);
      playBubbles(t + 0.02, 7, 190, 680, dur * 0.88, 0.22, bus, v, 0.42);
      playChamberEcho(t, { gain: 0.20, taps: 2, cut: 2400, dec: 0.14 }, bus, v);
    },

    metal_ping(t, vol, v) {
      // Crisp realistic thermal metal duct expansion ping echoing down a tiled hall
      const bus = makeBus(t, vol, v, 0.78);
      const f0 = r(520, 1180);
      const p0 = r(-0.55, 0.55);
      playFM(t, {
        freq: f0, ratio: r(2.42, 2.86), index: f0 * 0.85, indexEnd: 2, indexDur: 0.032,
        atk: 0.001, dec: r(0.24, 0.46), gain: 0.24, pan: p0,
      }, bus, v);
      playModal(t, [
        { f: f0 * 0.5, dec: 0.30, g: 0.14, pan: p0 },
        { f: f0 * 1.62, dec: 0.16, g: 0.10, pan: -p0 * 0.4 },
      ], bus, v);
      playChamberEcho(t, { gain: 0.30, taps: 3, cut: 3600, dec: 0.18 }, bus, v);
    },

    distant_door_thud(t, vol, v) {
      // Heavy distant steel/concrete door shutting somewhere far down the facility corridors
      const bus = makeBus(t, vol, v, 0.88);
      const p0 = r(-0.62, 0.62);
      playTone(t, { type: 'sine', freq: jit(62, 0.08), freqEnd: 23, freqDur: 0.26, atk: 0.006, dec: 0.36, gain: 0.64, pan: p0 }, bus, v);
      playNoise(bufs.brown, t, { filter: 'lowpass', freq: jit(340, 0.10), freqEnd: 95, freqDur: 0.42, atk: 0.008, dec: 0.48, gain: 0.58, pan: p0 }, bus, v);
      playChamberEcho(t + 0.02, { gain: 0.48, taps: 4, cut: 1450, dec: 0.32, hallTail: true, tailDur: 0.92, tailCut: 620 }, bus, v);
    },

    vent_rattle(t, vol, v) {
      // Brief sheet-metal louver rattle when air pressure shifts in an overhead vent
      const bus = makeBus(t, vol, v, 0.62);
      const p0 = r(-0.48, 0.48);
      const pts = [];
      let dt = 0, gap = r(0.032, 0.052), amp = 0.26;
      for (let i = 0; i < 5; i++) {
        pts.push([dt + 0.002, amp], [dt + 0.010, amp * 0.25], [dt + gap * 0.85, 0]);
        dt += gap;
        gap *= r(0.88, 1.12);
        amp *= r(0.68, 0.90);
      }
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(1350, 0.12), q: 3.4, pts, pan: p0 }, bus, v);
      playFM(t, { freq: jit(290, 0.10), ratio: 2.64, index: 320, indexDur: 0.04, pts: pts.map(([s, g]) => [s, g * 0.55]), pan: p0 }, bus, v);
    },
  };

  function play(name, volume = 1, from = null) {
    if (disposed || !ctx) return false;
    if (ctx.state && ctx.state !== 'running') return false;
    if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(PRIORITY, name)) return false;
    const waypoint = name === 'waypoint_ping' || name.startsWith('ping_');
    const kind = name === 'waypoint_ping' ? (from?.kind ?? 'look') : waypoint ? name.slice(5) : null;
    if (waypoint && (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(WAYPOINTS, kind))) return false;
    const fn = waypoint ? sounds.waypoint_ping : sounds[name];
    let vol = clamp(Number.isFinite(volume) ? volume : 1, 0, 1);
    let resolvedFrom = null;
    let distance = 0;

    // Support:
    //  1) Legacy 2-tuple [pan, lowpassCutoff]
    //  2) 3D world position [x, y, z] (computes pan, air-absorption lowpass & gain via setListener)
    //  3) Spatial descriptor { pos, pan, lp, gain, maxDist, occlusionLp, floorMaterial, kind }
    if (Array.isArray(from) || ArrayBuffer.isView(from)) {
      if (from.length >= 3 && listenerPos) {
        const sp = computeSpatialFromListener(from, listenerPos, listenerRight);
        distance = sp.dist;
        vol = clamp(vol * sp.gain, 0, 1);
        resolvedFrom = [sp.pan, sp.lp, sp.roomBoost];
      } else {
        resolvedFrom = from;
      }
    } else if (from && typeof from === 'object') {
      const occ = from.occlusion
        ? (from.occlusion.transmissionDb ? from.occlusion : computeOcclusion(from.occlusion))
        : null;
      if (occ && occ.occluded) {
        vol = clamp(vol * occ.gain, 0, 1);
      }
      if (from.pos && listenerPos) {
        const sp = computeSpatialFromListener(from.pos, listenerPos, listenerRight, from);
        distance = sp.dist;
        vol = clamp(vol * (from.applyDistanceGain === false ? 1 : sp.gain), 0, 1);
        resolvedFrom = [
          from.pan != null ? from.pan : sp.pan,
          from.lp != null ? Math.min(Number(from.lp), sp.lp ?? Number(from.lp)) : sp.lp,
          sp.roomBoost + (occ ? occ.wetLeak * 0.25 : 0),
          occ,
        ];
      } else {
        if (from.gain != null && Number.isFinite(Number(from.gain))) {
          vol = clamp(vol * Number(from.gain), 0, 1);
        }
        resolvedFrom = [from.pan ?? 0, from.lp ?? null, (from.roomBoost ?? 0) + (occ ? occ.wetLeak * 0.25 : 0), occ];
      }
    }

    if (vol <= 0.0005) return false;

    if (ownRoom && !ownRoom.getAcoustics()) ownRoom.update({});
    const now = safeT(ctx.currentTime);
    const trigger = waypoint ? 'ping_' + kind : name === 'swim_breath' ? 'breath_gasp' : name;
    const gap = MIN_GAP[trigger] || 0;
    if (gap > 0) {
      const prev = lastPlayedAt.get(trigger);
      if (prev != null && now - prev < gap) return false;
    }

    const prio = PRIORITY[name] ?? 2;
    const voice = allocateVoice(prio, now, now + 0.25);
    if (!voice) return false;

    voice.distance = distance;
    voice.floorMaterial = from?.floorMaterial ?? from?.material;
    lastPlayedAt.set(trigger, now);
    if (duckTarget && (name === 'boom' || name === 'roar' || name === 'slam' || name.startsWith('gun'))) {
      const duckAmt = name === 'boom' || name === 'roar' ? 0.62 : 0.38;
      try { duckTarget(clamp(duckAmt * vol, 0.1, 0.76), name === 'boom' ? 0.55 : 0.32); } catch {}
    }
    spatialAt = resolvedFrom;
    try {
      fn(now, vol, voice, kind);
      voice.finish();
      return true;
    } catch {
      voice.cleanup();
      return false;
    } finally {
      spatialAt = null;
    }
  }

  return {
    play,
    setListener,
    setRoomSize,
    setAcousticProfile,
    getAcousticProfile: () => ({ ...pbrProfile, taps: pbrProfile.taps.slice() }),
    setDuckTarget,
    computeSpatial,
    setUnderwater,
    setMaxVoices(n) {
      maxVoices = voiceLimit(n);
      const now = safeT(ctx.currentTime);
      pruneExpired(now);
      while (activeVoices.size > maxVoices) stealVoice(now, Infinity);
    },
    getActiveVoices() {
      pruneExpired(safeT(ctx.currentTime));
      return activeVoices.size;
    },
    getRoutingStats() {
      return {
        ...routingStats,
        minRoomSendObserved: routingStats.totalPlayed > 0 ? routingStats.minRoomSendObserved : 0,
        bloodWasmSpatial: Boolean(getBloodDspSync()),
      };
    },
    listSounds() {
      return [...SFX_CATALOG];
    },
    async suspend() {
      if (disposed || !ctx.suspend) return;
      try { await ctx.suspend(); } catch {}
    },
    async resume() {
      if (disposed || !ctx.resume || ctx.state === 'closed') return;
      try { await ctx.resume(); } catch {}
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const v of [...activeVoices]) v.steal(safeT(ctx.currentTime));
      activeVoices.clear();
      for (const n of ownedNodes) {
        try { n.disconnect(); } catch {}
      }
      ownedNodes.length = 0;
      uwFilters.length = 0;
      ownRoom?.dispose();
      lastPlayedAt.clear();
    },
  };
}

export default createGameSfx;
