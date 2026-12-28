// Harmony Real-Time Procedural Game SFX & Foley Engine (music.ce-net.com)
// Zero-dependency browser ES module built on Harmony / Aetherplant DSP primitives:
//   - Physical impulse-excited modal/FM percussion, Minnaert bubble acoustics, dual-formant vocal synthesis
//   - Dual-bus routing: room reverb bus (compatible with room-sound) + close direct bus for crisp transients
//   - Soft-clipping dynamics, underwater muffle filter, priority voice limiting for mobile/Safari/2019 iPad
//   - Deterministic parameter clamping (zero NaN/Inf, Safari-safe exponential ramps), clean suspend/resume/dispose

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

// Warm asymmetric soft-saturator curve (analog-style bus conditioning without harsh digital clipping).
export function makeSaturatorCurve(drive = 1.38, len = 1024) {
  const n = Math.max(64, len | 0);
  const curve = new Float32Array(n);
  const k = clamp(drive, 0.5, 4.0);
  const norm = Math.tanh(k);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.tanh(x * k) / norm;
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
  submerge: 3, emerge: 3, grenade_pin: 3, grenade_bounce: 3, reload: 3,
  relic: 3, upgrade: 3, ability_unlock: 3, lvl: 3, growl: 3,
  jump: 2, double_jump: 2, land: 2, crouch_slide: 2, mantle: 2, climb: 2, air_kick: 2, dash: 2,
  creak: 2, door: 2, locked: 2, lever: 2, chest: 2, chip: 2, buy: 2, clunk: 2,
  gold: 2, emerald: 2, ammo: 2, armor: 2, heal: 2, item: 2,
  ricochet: 2, bullet_water: 2, lava_hiss: 2, steam_burst: 2, portal_hum: 2,
  key: 2, keyup: 2, no: 2, empty: 2, empty_click: 2, raise: 2, sizzle: 2, saw: 2, beat: 2, pant: 2,
  st_tile: 1, st_wet: 1, st_metal: 1, st_carpet: 1, st_stone: 1, st_wood: 1, st_grass: 1,
  step: 1, wade: 1, drip: 1, tube: 1, wind: 1, tick: 1, puff: 1, hstep: 1, hbreath: 1,
  far1: 1, far2: 1, far3: 1, far4: 1, far5: 1, far6: 1,
};

// Minimum re-trigger gap (seconds) to avoid duplicate-frame phase stacking on busy scenes
const MIN_GAP = {
  tick: 0.025, step: 0.06, st_tile: 0.06, st_wet: 0.06, st_metal: 0.06,
  st_carpet: 0.06, st_stone: 0.06, st_wood: 0.06, st_grass: 0.06,
  wade: 0.12, gun2: 0.045, hit: 0.04, crit: 0.05, gold: 0.045, drip: 0.08,
  ricochet: 0.055, bullet_water: 0.06, lava_hiss: 0.18, steam_burst: 0.16, dash: 0.12,
};

export const SFX_CATALOG = Object.freeze(Object.keys(PRIORITY));

function vec3Of(v) {
  if (!v) return null;
  if (Array.isArray(v) && v.length >= 3) {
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
  const dx = src[0] - lis[0];
  const dy = src[1] - lis[1];
  const dz = src[2] - lis[2];
  const dist = Math.hypot(dx, dy, dz);
  const maxDist = clamp(Number(opts.maxDist ?? 48), 4, 240);
  const rolloff = clamp(Number(opts.rolloff ?? 1.45), 0.4, 3.0);
  const gain = dist >= maxDist ? 0 : Math.pow(clamp(1 - dist / maxDist, 0, 1), rolloff);

  let pan = 0;
  if (listenerRight && dist > 0.02) {
    let rx = 0, ry = 0, rz = 0;
    if (Array.isArray(listenerRight)) {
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
    const rLen = Math.hypot(rx, ry, rz);
    if (rLen > 1e-4) {
      const horiz = Math.hypot(dx, dy, dz) || 1;
      const side = (dx * (rx / rLen) + dy * (ry / rLen) + dz * (rz / rLen)) / horiz;
      const nearScale = Math.min(1, dist / clamp(Number(opts.nearSpan ?? 3.2), 0.5, 12));
      const maxPan = clamp(Number(opts.maxPan ?? 0.9), 0.1, 1);
      pan = clamp(side * nearScale * maxPan, -maxPan, maxPan);
    }
  }

  // Physical distance air-absorption rolloff: crisp close up (~14 kHz), warm & distant (~1.1 kHz at maxDist)
  const baseCut = clamp(Number(opts.baseCut ?? 14000), 1200, 18000);
  const minCut = clamp(Number(opts.minCut ?? 950), 260, baseCut);
  const airHalfDist = clamp(Number(opts.airHalfDist ?? 18), 4, 90);
  let lp = clamp(minCut + (baseCut - minCut) * Math.exp(-dist / airHalfDist), minCut, baseCut);
  if (opts.occlusionLp != null && Number.isFinite(Number(opts.occlusionLp))) {
    lp = Math.min(lp, clamp(Number(opts.occlusionLp), 220, baseCut));
  }
  const roomBoost = clamp((dist / maxDist) * 0.35, 0, 0.35);
  return { pan, lp, gain, dist, roomBoost, from: [pan, lp] };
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
  };
  noiseCache.set(ctx, cached);
  return cached;
}

/**
 * Create a master dynamics + safety ceiling chain that can wrap any WebAudio destination.
 */
export function createMasterCeiling(ctx, { gain = 0.84, threshold = -3.0, knee = 6.0, ratio = 12 } = {}) {
  const input = ctx.createGain();
  input.gain.value = clamp(gain, 0, 1.5);

  const dc = ctx.createBiquadFilter();
  dc.type = 'highpass';
  dc.frequency.value = 22;
  dc.Q.value = 0.707;

  const lim = ctx.createDynamicsCompressor();
  lim.threshold.value = clamp(threshold, -24, 0);
  lim.knee.value = clamp(knee, 0, 30);
  lim.ratio.value = clamp(ratio, 1, 20);
  lim.attack.value = 0.002;
  lim.release.value = 0.16;

  const clip = ctx.createWaveShaper();
  clip.curve = makeCeilingCurve();
  clip.oversample = 'none';

  input.connect(dc).connect(lim).connect(clip);
  return {
    input,
    output: clip,
    gain: input.gain,
    dispose() {
      try { input.disconnect(); dc.disconnect(); lim.disconnect(); clip.disconnect(); } catch {}
    },
  };
}

/**
 * Create the Harmony Game SFX & Foley synthesizer engine.
 *
 * @param {BaseAudioContext} ctx Web Audio context
 * @param {AudioNode} [roomDest] Primary destination (e.g., room-sound `Room.input`)
 * @param {AudioNode|null} [directDest] Optional close dry destination (e.g., master bus before room reverb)
 * @param {object} [options]
 * @param {number} [options.maxVoices=24] Strict concurrent voice cap (use 14 on mobile/2019 iPad)
 * @param {number|null} [options.seed=null] Optional deterministic PRNG seed for testing
 * @param {number} [options.gain=0.48] Overall SFX bus level
 */
export function createGameSfx(ctx, roomDest = null, directDest = null, options = {}) {
  if (!ctx) {
    return {
      play: () => false,
      setListener: () => {},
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
  const dest = roomDest || ctx.destination;
  const rng = createRng(options.seed ?? null);
  let maxVoices = clamp(Math.floor(options.maxVoices ?? 24), 4, 64);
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

  const baseGain = clamp(options.gain ?? 0.48, 0.05, 1.2);
  const roomBus = conditionedBus(dest, 22, 8200, baseGain);
  const closeBus = directDest ? conditionedBus(directDest, 48, 7400, baseGain * 1.06) : roomBus;

  let underwaterDepth = 0;
  function setUnderwater(depth = 0) {
    if (disposed) return;
    const d = clamp(typeof depth === 'boolean' ? (depth ? 1 : 0) : Number(depth), 0, 1);
    if (Math.abs(d - underwaterDepth) < 0.008) return;
    underwaterDepth = d;
    const now = safeT(ctx.currentTime);
    for (const f of uwFilters) {
      const targetCut = safeF(f._baseCut * Math.pow(360 / f._baseCut, d));
      const targetQ = 0.68 + d * 0.95;
      if (f.frequency.setTargetAtTime) {
        f.frequency.setTargetAtTime(targetCut, now, 0.09);
        f.Q.setTargetAtTime(targetQ, now, 0.09);
      } else {
        f.frequency.value = targetCut;
        f.Q.value = targetQ;
      }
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

  function allocateVoice(priority, now, approxEnd) {
    pruneExpired(now);
    if (activeVoices.size >= maxVoices) {
      let victim = null;
      for (const v of activeVoices) {
        if (v.priority <= priority) {
          if (!victim || v.priority < victim.priority || (v.priority === victim.priority && v.startedAt < victim.startedAt)) {
            victim = v;
          }
        }
      }
      if (!victim) return null; // All active voices are higher priority
      victim.steal(now);
    }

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

  let spatialAt = null; // [pan, lowpassCutoff, roomBoost?]
  function makeBus(t, vol, voice, roomSend = null) {
    const bus = ctx.createGain();
    bus.gain.setValueAtTime(clamp(vol, 0, 1), safeT(t));
    let tail = bus;
    let roomBoost = 0;
    if (spatialAt && Array.isArray(spatialAt)) {
      const lpCut = spatialAt[1];
      if (lpCut != null && Number.isFinite(Number(lpCut))) {
        const f = ctx.createBiquadFilter();
        f.type = 'lowpass';
        f.frequency.setValueAtTime(safeF(Number(lpCut)), safeT(t));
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
        roomBoost = clamp(Number(spatialAt[2]), 0, 0.4);
      }
    }
    if (roomSend == null || !directDest) {
      tail.connect(roomBus);
    } else {
      const send = clamp(roomSend + roomBoost, 0, 1);
      const loc = ctx.createGain();
      const rm = ctx.createGain();
      loc.gain.value = 1 - send;
      rm.gain.value = send;
      tail.connect(loc);
      loc.connect(closeBus);
      tail.connect(rm);
      rm.connect(roomBus);
      voice.nodes.push(loc, rm);
    }
    voice.nodes.push(bus);
    return bus;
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
    g.connect(bus);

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

    g.connect(bus);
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
    g.connect(bus);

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
        exp: m.exp !== false,
      }, bus, voice);
      if (end > maxEnd) maxEnd = end;
    }
    return maxEnd;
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
    vGain.connect(bus);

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

  // Minnaert rising bubble cluster (authentic physics of air cavities oscillating in water)
  function playBubbles(t, count, fLo, fHi, span, gain, bus, voice) {
    const n = clamp(count | 0, 1, 6);
    for (let i = 0; i < n; i++) {
      const dt = t + (i === 0 ? r(0.008, 0.022) : r(0.02, span));
      const f0 = r(fLo, fHi);
      const d = r(0.024, 0.056);
      playTone(dt, {
        type: 'sine',
        freq: f0,
        freqEnd: Math.min(2800, f0 * r(1.38, 1.78)),
        freqDur: d * 1.45,
        atk: 0.002,
        dec: d,
        gain: gain * r(0.55, 1.05),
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

  // Physically decaying bouncing debris/shell casing
  function scatter(t, freq, gain, bus, voice) {
    const pts = [];
    let dt = 0, flight = r(0.068, 0.102), level = gain;
    const rebound = r(0.54, 0.70);
    for (let i = 0; i < 4; i++) {
      const end = dt + Math.min(0.045, flight * 0.94);
      pts.push([dt + 0.002, level], [dt + 0.008, level * 0.32], [end, 0]);
      dt += flight;
      flight *= rebound;
      level *= rebound * r(0.82, 1.02);
    }
    playNoise(bufs.white, t, { filter: 'bandpass', freq, q: 2.5, pts }, bus, voice);
    playTone(t, { freq: freq * r(0.66, 0.82), pts: pts.map(([s, g]) => [s, g * 0.24]) }, bus, voice);
  }

  let nextBrass = 0;
  function brassCasing(t, vol, bus, voice) {
    if (vol < 0.7 || t < nextBrass) return;
    nextBrass = t + 0.24;
    scatter(t + r(0.26, 0.39), jit(3600, 0.14), 0.10, bus, voice);
  }

  // --- Weapons: layered transient crack + harmonic overtone punch + mechanical bolt/shell + room tail ---
  function discharge(t, vol, kind, voice) {
    const roomSend = [0.24, 0.34, 0.22, 0.40][kind] ?? 0.26;
    const bus = makeBus(t, vol, voice, roomSend);
    if (kind === 0) {
      // Pistol / Old Pistol: crisp supersonic snap + punchy chamber pop + metallic overtone punch + slide snap + brass
      playNoise(bufs.white, t, { filter: 'highpass', freq: jit(1450, 0.08), atk: 0.001, dec: 0.018, gain: 0.56 }, bus, voice);
      playTone(t, { type: 'triangle', freq: jit(205, 0.06), freqEnd: 42, freqDur: 0.052, atk: 0.001, dec: 0.078, gain: 0.68 }, bus, voice);
      playTone(t, { type: 'sawtooth', freq: jit(410, 0.06), freqEnd: 118, freqDur: 0.032, filter: 'bandpass', filterFreq: jit(920, 0.08), filterQ: 1.8, atk: 0.001, dec: 0.038, gain: 0.22 }, bus, voice);
      playNoise(bufs.white, t, { filter: 'bandpass', freq: jit(2050, 0.09), freqEnd: 460, freqDur: 0.068, q: 0.82, atk: 0.002, dec: 0.072, gain: 0.70 }, bus, voice);
      playNoise(bufs.pink, t + 0.002, { filter: 'lowpass', freq: jit(1680, 0.08), freqEnd: 230, freqDur: 0.13, atk: 0.002, dec: 0.145, gain: 0.60 }, bus, voice);
      playFM(t + r(0.030, 0.042), { freq: jit(690, 0.07), ratio: 2.74, index: 760, indexDur: 0.018, atk: 0.002, dec: 0.034, gain: 0.18 }, bus, voice);
      brassCasing(t, vol, bus, voice);
    } else if (kind === 1) {
      // Heavy Rifle / Shotgun: thunderous chest boom + harmonic barrel punch + wide wave + mechanical bolt/pump rack
      playNoise(bufs.white, t, { filter: 'highpass', freq: jit(1100, 0.08), atk: 0.001, dec: 0.025, gain: 0.62 }, bus, voice);
      playTone(t, { type: 'sine', freq: jit(142, 0.06), freqEnd: 28, freqDur: 0.14, atk: 0.001, dec: 0.21, gain: 0.84 }, bus, voice);
      playTone(t, { type: 'sawtooth', freq: jit(284, 0.06), freqEnd: 68, freqDur: 0.065, filter: 'lowpass', filterFreq: 980, filterQ: 1.5, atk: 0.001, dec: 0.082, gain: 0.28 }, bus, voice);
      playNoise(bufs.pink, t, { filter: 'lowpass', freq: jit(2400, 0.08), freqEnd: 195, freqDur: 0.28, atk: 0.002, dec: 0.32, gain: 0.86 }, bus, voice);
      playNoise(bufs.white, t + 0.004, { filter: 'bandpass', freq: jit(1240, 0.09), freqEnd: 320, freqDur: 0.13, q: 0.78, atk: 0.002, dec: 0.14, gain: 0.50 }, bus, voice);
      playFM(t + 0.003, { freq: jit(235, 0.07), ratio: 2.28, index: 290, indexDur: 0.048, atk: 0.002, dec: 0.095, gain: 0.22 }, bus, voice);
      const p1 = t + r(0.26, 0.30);
      const p2 = p1 + r(0.12, 0.15);
      playNoise(bufs.crackle, p1, { filter: 'bandpass', freq: jit(1350, 0.08), q: 2.2, atk: 0.002, dec: 0.042, gain: 0.20 }, bus, voice);
      playFM(p2, { freq: jit(510, 0.07), ratio: 2.66, index: 560, indexDur: 0.022, atk: 0.002, dec: 0.040, gain: 0.19 }, bus, voice);
      brassCasing(t + 0.12, vol, bus, voice);
    } else if (kind === 2) {
      // Rapid Auto / SMG: lean, tight bolt snap + crisp supersonic overtone bark
      playTone(t, { type: 'triangle', freq: jit(890, 0.09), freqEnd: 310, freqDur: 0.015, atk: 0.001, dec: 0.020, gain: 0.25 }, bus, voice);
      playTone(t + 0.002, { type: 'triangle', freq: jit(192, 0.07), freqEnd: 52, freqDur: 0.042, atk: 0.001, dec: 0.058, gain: 0.62 }, bus, voice);
      playTone(t + 0.002, { type: 'sawtooth', freq: jit(385, 0.07), freqEnd: 120, freqDur: 0.028, filter: 'bandpass', filterFreq: 1120, filterQ: 1.6, atk: 0.001, dec: 0.032, gain: 0.18 }, bus, voice);
      playNoise(bufs.white, t + 0.002, { filter: 'bandpass', freq: jit(1720, 0.10), freqEnd: 400, freqDur: 0.068, q: 0.90, atk: 0.002, dec: 0.074, gain: 0.64 }, bus, voice);
      playNoise(bufs.crackle, t + 0.002, { filter: 'bandpass', freq: jit(2250, 0.10), q: 1.6, atk: 0.002, dec: 0.024, gain: 0.26 }, bus, voice);
    } else {
      // Stick Grenade Launch / Heavy Cannon: breech/pin clank + deep mortar punch + resonant tube overtone
      playFM(t, { freq: jit(195, 0.06), ratio: 2.74, index: 360, indexDur: 0.036, atk: 0.002, dec: 0.072, gain: 0.30 }, bus, voice);
      playTone(t + 0.004, { type: 'sine', freq: jit(102, 0.06), freqEnd: 24, freqDur: 0.25, atk: 0.003, dec: 0.32, gain: 0.84 }, bus, voice);
      playNoise(bufs.brown, t + 0.004, { filter: 'lowpass', freq: jit(1100, 0.08), freqEnd: 135, freqDur: 0.38, atk: 0.004, dec: 0.45, gain: 0.86 }, bus, voice);
      playNoise(bufs.pink, t + 0.012, {
        filter: 'bandpass', freq: jit(560, 0.08),
        freqPts: [[0.06, jit(1180, 0.08)], [0.35, jit(240, 0.08)]],
        q: 1.45, pts: [[0.018, 0.36], [0.09, 0.44], [0.37, 0]],
      }, bus, voice);
      playModal(t + 0.008, [
        { f: jit(158, 0.06), dec: 0.20, g: 0.22 },
        { f: jit(348, 0.07), dec: 0.12, g: 0.12 },
      ], bus, voice);
    }
  }

  // --- Complete Studio-Grade SFX Registry ---
  const sounds = {
    // ── Weapons & Combat ──
    gun0(t, vol, v) { discharge(t, vol, 0, v); },
    gun1(t, vol, v) { discharge(t, vol, 1, v); },
    gun2(t, vol, v) { discharge(t, vol, 2, v); },
    gun3(t, vol, v) { discharge(t, vol, 3, v); },

    grenade_pin(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.16);
      // Cotter pin ring tug + steel spoon spring fly-off ping
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(2600, 0.08), q: 3.2, atk: 0.002, dec: 0.032, gain: 0.26 }, bus, v);
      playFM(t + 0.018, { freq: jit(1480, 0.07), ratio: 2.38, index: 920, indexDur: 0.025, atk: 0.002, dec: 0.095, gain: 0.28 }, bus, v);
      playModal(t + 0.075, [
        { f: jit(2450, 0.06), dec: 0.11, g: 0.18 },
        { f: jit(3820, 0.06), dec: 0.065, g: 0.10 },
      ], bus, v);
    },

    grenade_bounce(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.42);
      // Weighted stick-grenade wood handle + iron head clack with decreasing micro-rebounds
      playTone(t, { type: 'sine', freq: jit(175, 0.09), freqEnd: 82, freqDur: 0.032, atk: 0.002, dec: 0.042, gain: 0.34 }, bus, v);
      playFM(t, { freq: jit(540, 0.09), ratio: 2.46, index: 480, indexDur: 0.024, atk: 0.002, dec: 0.065, gain: 0.28 }, bus, v);
      scatter(t + 0.045, jit(1420, 0.12), 0.18, bus, v);
    },

    boom(t, vol, v) {
      // Seismic sub-bass detonation + supersonic shockwave crack + cascading masonry debris
      const bus = makeBus(t, vol, v, 0.72);
      playNoise(bufs.white, t, { filter: 'highpass', freq: jit(900, 0.08), atk: 0.001, dec: 0.035, gain: 0.65 }, bus, v);
      playTone(t, { type: 'sine', freq: jit(86, 0.06), freqEnd: 20, freqDur: 0.38, atk: 0.002, dec: 0.46, gain: 0.86 }, bus, v);
      playNoise(bufs.brown, t, { filter: 'lowpass', freq: jit(1250, 0.08), freqEnd: 120, freqDur: 0.72, atk: 0.003, dec: 0.86, gain: 0.94 }, bus, v);
      playNoise(bufs.crackle, t + 0.015, { filter: 'bandpass', freq: jit(1480, 0.1), freqEnd: 380, freqDur: 0.42, q: 0.9, atk: 0.004, dec: 0.50, gain: 0.58 }, bus, v);
      playNoise(bufs.pink, t + 0.09, { filter: 'lowpass', freq: jit(620, 0.09), freqEnd: 165, freqDur: 0.58, atk: 0.02, dec: 0.64, gain: 0.42 }, bus, v);
      scatter(t + r(0.16, 0.26), jit(1650, 0.14), 0.22, bus, v);
    },

    melee(t, vol, v) {
      // Heavy axe / blade sweeping air Doppler whoosh + subtle forged steel hum
      const bus = makeBus(t, vol, v, 0.24);
      const dur = r(0.19, 0.25);
      playNoise(bufs.pink, t, {
        filter: 'bandpass', freq: jit(260, 0.08),
        freqPts: [[dur * 0.38, jit(1240, 0.08)], [dur, jit(280, 0.08)]],
        q: 1.85, pts: [[dur * 0.22, 0.34], [dur * 0.45, 0.56], [dur, 0]],
      }, bus, v);
      playNoise(bufs.white, t + 0.015, {
        filter: 'bandpass', freq: jit(1850, 0.1), freqEnd: 620, freqDur: dur * 0.8,
        q: 1.4, pts: [[dur * 0.32, 0.26], [dur * 0.85, 0]],
      }, bus, v);
      playTone(t + 0.01, { type: 'sine', freq: jit(145, 0.08), freqEnd: 68, freqDur: dur * 0.7, atk: 0.015, dec: dur * 0.7, gain: 0.24 }, bus, v);
    },

    axe_swing(t, vol, v) {
      // Slightly heavier, deeper forged-axe cleave whoosh with steel edge whistle
      const bus = makeBus(t, vol, v, 0.28);
      const dur = r(0.24, 0.30);
      playNoise(bufs.pink, t, {
        filter: 'bandpass', freq: jit(210, 0.08),
        freqPts: [[dur * 0.42, jit(980, 0.08)], [dur, jit(220, 0.08)]],
        q: 1.9, pts: [[dur * 0.25, 0.40], [dur * 0.48, 0.62], [dur, 0]],
      }, bus, v);
      playFM(t + 0.03, {
        freq: jit(740, 0.08), freqEnd: jit(420, 0.08), freqDur: dur * 0.7,
        ratio: 2.32, index: 180, indexDur: 0.06,
        pts: [[dur * 0.35, 0.11], [dur * 0.8, 0]],
      }, bus, v);
      playTone(t + 0.01, { type: 'sine', freq: jit(125, 0.08), freqEnd: 54, freqDur: dur * 0.8, atk: 0.02, dec: dur * 0.8, gain: 0.30 }, bus, v);
    },

    melee_hit(t, vol, v) {
      // Visceral cleaving impact: heavy sub punch + meaty crunch + steel resonance
      const bus = makeBus(t, vol, v, 0.28);
      playTone(t, { type: 'triangle', freq: jit(155, 0.08), freqEnd: 38, freqDur: 0.085, atk: 0.002, dec: 0.11, gain: 0.66 }, bus, v);
      playNoise(bufs.pink, t, { filter: 'lowpass', freq: jit(1450, 0.09), freqEnd: 240, freqDur: 0.09, atk: 0.002, dec: 0.10, gain: 0.56 }, bus, v);
      playNoise(bufs.crackle, t + 0.002, { filter: 'bandpass', freq: jit(1900, 0.1), q: 1.7, atk: 0.002, dec: 0.055, gain: 0.38 }, bus, v);
      playFM(t, { freq: jit(420, 0.09), ratio: 2.68, index: 520, indexDur: 0.025, atk: 0.002, dec: 0.065, gain: 0.20 }, bus, v);
    },

    hit(t, vol, v) {
      // Tactile visceral hit confirmation (tight low punch + crisp dry tick — never arcade-beepy)
      const bus = makeBus(t, vol, v, 0.14);
      playTone(t, { type: 'triangle', freq: jit(185, 0.06), freqEnd: 50, freqDur: 0.048, atk: 0.001, dec: 0.062, gain: 0.52 }, bus, v);
      playNoise(bufs.pink, t, { filter: 'lowpass', freq: jit(1180, 0.08), freqEnd: 280, freqDur: 0.052, atk: 0.002, dec: 0.062, gain: 0.48 }, bus, v);
      playNoise(bufs.white, t, { filter: 'bandpass', freq: jit(1850, 0.08), q: 2.0, atk: 0.001, dec: 0.020, gain: 0.32 }, bus, v);
    },

    crit(t, vol, v) {
      // Critical strike / headshot: deep visceral thump + razor-crisp resonant crunch + crystalline snap
      const bus = makeBus(t, vol, v, 0.18);
      playTone(t, { type: 'sine', freq: jit(148, 0.06), freqEnd: 38, freqDur: 0.075, atk: 0.001, dec: 0.095, gain: 0.64 }, bus, v);
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(2350, 0.08), q: 1.8, atk: 0.001, dec: 0.042, gain: 0.44 }, bus, v);
      playModal(t + 0.003, [
        { f: jit(1480, 0.05), dec: 0.065, g: 0.24 },
        { f: jit(2220, 0.05), dec: 0.048, g: 0.16 },
      ], bus, v);
    },

    reload(t, vol, v) {
      // Tactile 3-stage reload: mag catch release -> solid mag seat -> crisp steel slide/bolt rack
      const bus = makeBus(t, vol, v, 0.15);
      playFM(t, { freq: jit(720, 0.07), ratio: 2.6, index: 580, indexDur: 0.016, atk: 0.002, dec: 0.028, gain: 0.22 }, bus, v);
      const seat = t + r(0.18, 0.22);
      playTone(seat, { type: 'sine', freq: jit(165, 0.07), freqEnd: 68, freqDur: 0.035, atk: 0.002, dec: 0.048, gain: 0.38 }, bus, v);
      playFM(seat + 0.008, { freq: jit(420, 0.07), ratio: 2.42, index: 440, indexDur: 0.02, atk: 0.002, dec: 0.042, gain: 0.24 }, bus, v);
      const rack = seat + r(0.17, 0.21);
      playNoise(bufs.crackle, rack, { filter: 'bandpass', freq: jit(1650, 0.08), q: 2.4, atk: 0.002, dec: 0.036, gain: 0.24 }, bus, v);
      playFM(rack + 0.065, { freq: jit(610, 0.07), ratio: 2.76, index: 680, indexDur: 0.02, atk: 0.002, dec: 0.040, gain: 0.26 }, bus, v);
    },

    empty(t, vol, v) {
      // Dry firing-pin click on an empty chamber
      const bus = makeBus(t, vol, v, 0.10);
      playFM(t, { freq: jit(1320, 0.06), ratio: 2.85, index: 900, indexDur: 0.012, atk: 0.001, dec: 0.022, gain: 0.30 }, bus, v);
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(2800, 0.08), q: 2.8, atk: 0.001, dec: 0.014, gain: 0.22 }, bus, v);
    },
    empty_click(t, vol, v) { sounds.empty(t, vol, v); },

    puff(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.26);
      playTone(t, { type: 'sine', freq: jit(145), freqEnd: 62, freqDur: 0.05, atk: 0.003, dec: 0.06, gain: 0.38 }, bus, v);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(920), freqEnd: 330, freqDur: 0.085, q: 1.4, atk: 0.004, dec: 0.095, gain: 0.42 }, bus, v);
      playNoise(bufs.crackle, t + 0.008, { filter: 'bandpass', freq: jit(1380), q: 1.8, atk: 0.004, dec: 0.075, gain: 0.24 }, bus, v);
    },

    // ── Water & Slides (lush Minnaert bubbles + resonant cavities + aquatic hydro-physics) ──
    splash(t, vol, v) {
      // Multi-stage pool plunge: buoyant cavity thump + broadband water sheet + Minnaert bubble chorus + spray
      const bus = makeBus(t, vol, v, 0.54);
      playTone(t, { type: 'sine', freq: jit(148, 0.08), freqEnd: 46, freqDur: 0.12, atk: 0.004, dec: 0.15, gain: 0.50 }, bus, v);
      playNoise(bufs.water, t, {
        filter: 'bandpass', freq: jit(1650, 0.1), freqEnd: 390, freqDur: 0.48,
        q: 0.85, atk: 0.007, dec: 0.52, gain: 0.62,
      }, bus, v);
      playNoise(bufs.pink, t + 0.012, {
        filter: 'bandpass', freq: jit(740, 0.1), freqEnd: 260, freqDur: 0.42,
        q: 1.15, atk: 0.014, dec: 0.46, gain: 0.38,
      }, bus, v);
      playBubbles(t + 0.02, 4, 340, 960, 0.34, 0.18, bus, v);
    },

    slide_enter(t, vol, v) {
      // Lush water-slide entry: smooth angled plunge + hydro-tube throat excitation + rising water glide
      const bus = makeBus(t, vol, v, 0.42);
      playTone(t, { type: 'sine', freq: jit(132, 0.07), freqEnd: 54, freqDur: 0.14, atk: 0.008, dec: 0.18, gain: 0.42 }, bus, v);
      playNoise(bufs.water, t, {
        filter: 'bandpass', freq: jit(420, 0.09),
        freqPts: [[0.09, jit(1420, 0.08)], [0.46, jit(620, 0.08)]],
        q: 1.05, pts: [[0.018, 0.48], [0.12, 0.56], [0.48, 0]],
      }, bus, v);
      // Hollow wet fiberglass/concrete slide throat resonance
      playNoise(bufs.pink, t + 0.02, {
        filter: 'bandpass', freq: jit(215, 0.08), freqEnd: jit(320, 0.08), freqDur: 0.38,
        q: 3.4, pts: [[0.05, 0.26], [0.22, 0.30], [0.44, 0]],
      }, bus, v);
      playBubbles(t + 0.025, 4, 380, 1050, 0.32, 0.16, bus, v);
    },

    slide_exit(t, vol, v) {
      // Dramatic water-slide splashdown: heavy plunge + upwelling surge + bubbly cascade
      const bus = makeBus(t, vol, v, 0.62);
      playTone(t, { type: 'sine', freq: jit(122, 0.07), freqEnd: 34, freqDur: 0.22, atk: 0.004, dec: 0.26, gain: 0.64 }, bus, v);
      playNoise(bufs.water, t, {
        filter: 'bandpass', freq: jit(1950, 0.09), freqEnd: 340, freqDur: 0.68,
        q: 0.78, atk: 0.006, dec: 0.72, gain: 0.72,
      }, bus, v);
      playNoise(bufs.brown, t + 0.01, {
        filter: 'lowpass', freq: jit(540, 0.09), freqEnd: 150, freqDur: 0.55,
        atk: 0.012, dec: 0.62, gain: 0.50,
      }, bus, v);
      playBubbles(t + 0.03, 6, 260, 1120, 0.56, 0.22, bus, v);
    },

    submerge(t, vol, v) {
      // Plunging under the water surface: warm muffled low-pass plunge + trapped air bubbles
      const bus = makeBus(t, vol, v, 0.30);
      playTone(t, { type: 'sine', freq: jit(110, 0.07), freqEnd: 36, freqDur: 0.24, atk: 0.010, dec: 0.28, gain: 0.52 }, bus, v);
      playNoise(bufs.pink, t, {
        filter: 'lowpass', freq: jit(1550, 0.08), freqEnd: 175, freqDur: 0.36,
        q: 1.5, pts: [[0.03, 0.50], [0.16, 0.44], [0.44, 0]],
      }, bus, v);
      playBubbles(t + 0.05, 5, 220, 620, 0.42, 0.22, bus, v);
    },

    emerge(t, vol, v) {
      // Breaking back through the surface: opening bandpass + water shedding droplets
      const bus = makeBus(t, vol, v, 0.46);
      playNoise(bufs.water, t, {
        filter: 'bandpass', freq: jit(320, 0.08), freqEnd: jit(2150, 0.08), freqDur: 0.22,
        q: 1.1, pts: [[0.04, 0.42], [0.16, 0.46], [0.38, 0]],
      }, bus, v);
      playBubbles(t + 0.02, 3, 520, 1280, 0.24, 0.14, bus, v);
    },

    wade(t, vol, v) {
      // Deep pool wading: heavy fluid displacement + trailing swirl + micro bubbles
      const bus = makeBus(t, vol, v, 0.44);
      playTone(t, { type: 'sine', freq: jit(108, 0.09), freqEnd: 46, freqDur: 0.08, atk: 0.008, dec: 0.10, gain: 0.28 }, bus, v);
      playNoise(bufs.water, t, {
        filter: 'bandpass', freq: jit(1280, 0.12), freqEnd: 380, freqDur: 0.24,
        q: 1.0, atk: 0.015, dec: 0.26, gain: 0.42,
      }, bus, v);
      playBubbles(t + 0.02, 2, 360, 820, 0.18, 0.11, bus, v);
    },

    drip(t, vol, v) {
      // Single poolroom water drop: micro surface click + true Minnaert bubble chirp + early tile echoes
      const bus = makeBus(t, vol, v, 0.80);
      const f0 = r(540, 1140);
      const fUp = Math.min(2650, f0 * r(1.40, 1.70));
      const d = r(0.026, 0.044);
      playNoise(bufs.white, t, { filter: 'bandpass', freq: jit(1800, 0.12), q: 2.2, atk: 0.002, dec: 0.009, gain: 0.10 }, bus, v);
      playTone(t + 0.003, { type: 'sine', freq: f0, freqEnd: fUp, freqDur: d * 1.4, atk: 0.002, dec: d, gain: 0.34 }, bus, v);
      const e1 = r(0.032, 0.048);
      const e2 = e1 + r(0.044, 0.068);
      playTone(t + e1, { type: 'sine', freq: f0 * 1.04, freqEnd: fUp * 0.97, freqDur: d * 1.4, atk: 0.004, dec: d * 1.3, gain: 0.12 }, bus, v);
      playTone(t + e2, { type: 'sine', freq: f0 * 1.08, freqEnd: fUp * 0.93, freqDur: d * 1.5, atk: 0.006, dec: d * 1.6, gain: 0.06 }, bus, v);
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
      // Triumphant ability unlock: mechanical lock + luminous Harmony D-Lydian harmonic arpeggio bloom
      const bus = makeBus(t, vol, v, 0.64);
      const f0 = jit(293.66, 0.015); // D4 key-coherent with Harmony game-music
      playTone(t, { type: 'sine', freq: f0 * 0.5, atk: 0.008, dec: 0.72, gain: 0.30 }, bus, v);
      playFM(t, { freq: jit(587.33, 0.03), ratio: 2.0, index: 340, indexDur: 0.035, atk: 0.002, dec: 0.09, gain: 0.20 }, bus, v);
      playModal(t + 0.03, [
        { f: f0, atk: 0.006, dec: 0.65, g: 0.24 },
        { f: f0 * 1.25, delay: 0.065, atk: 0.006, dec: 0.68, g: 0.21 },
        { f: f0 * 1.5, delay: 0.13, atk: 0.008, dec: 0.74, g: 0.20 },
        { f: f0 * 2.0, delay: 0.20, atk: 0.010, dec: 0.85, g: 0.18 },
        { f: f0 * 2.5, delay: 0.27, atk: 0.012, dec: 0.72, g: 0.12 },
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
      // Wall-climb hand/boot grip on solid wall
      const bus = makeBus(t, vol, v, 0.24);
      playTone(t, { type: 'sine', freq: jit(134, 0.1), freqEnd: 58, freqDur: 0.035, atk: 0.002, dec: 0.044, gain: 0.30 }, bus, v);
      playNoise(bufs.crackle, t + 0.005, { filter: 'bandpass', freq: jit(1620, 0.12), q: 1.7, atk: 0.003, dec: 0.062, gain: 0.26 }, bus, v);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(720, 0.12), freqEnd: 420, freqDur: 0.055, q: 1.4, atk: 0.003, dec: 0.06, gain: 0.22 }, bus, v);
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

    // Surface-aware footsteps (heel-to-toe roll + micro-varied contact)
    st_tile(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.36);
      playTone(t, { type: 'sine', freq: jit(150, 0.1), freqEnd: 62, freqDur: 0.026, atk: 0.002, dec: 0.032, gain: 0.28 }, bus, v);
      sole(t, vol, bufs.pink, 1420, 1.8, 0.34, 0.038, bus, v);
      playNoise(bufs.crackle, t + 0.002, { filter: 'bandpass', freq: jit(2380, 0.12), q: 2.2, atk: 0.002, dec: 0.018, gain: 0.22 }, bus, v);
      playTone(t + r(0.022, 0.034), { type: 'sine', freq: jit(1090, 0.1), atk: 0.002, dec: 0.020, gain: 0.08 }, bus, v);
    },
    st_wet(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.44);
      playTone(t, { type: 'sine', freq: jit(120, 0.1), freqEnd: 46, freqDur: 0.036, atk: 0.003, dec: 0.044, gain: 0.25 }, bus, v);
      sole(t, vol, bufs.water, 1880, 1.1, 0.40, 0.115, bus, v);
      playNoise(bufs.crackle, t + 0.006, { filter: 'bandpass', freq: jit(1620, 0.12), freqEnd: 920, freqDur: 0.095, q: 1.4, atk: 0.006, dec: 0.105, gain: 0.26 }, bus, v);
      playBubbles(t + 0.012, 2, 480, 920, 0.055, 0.09, bus, v);
    },
    st_metal(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.42);
      playTone(t, { type: 'sine', freq: jit(124, 0.09), freqEnd: 48, freqDur: 0.04, atk: 0.002, dec: 0.048, gain: 0.34 }, bus, v);
      playFM(t + 0.002, { freq: jit(350, 0.12), ratio: 2.38, index: 360, indexEnd: 2, indexDur: 0.034, atk: 0.002, dec: r(0.085, 0.125), gain: 0.24 }, bus, v);
      sole(t, vol, bufs.pink, 1450, 1.6, 0.26, 0.054, bus, v);
    },
    st_carpet(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.12);
      playTone(t, { type: 'sine', freq: jit(86, 0.09), freqEnd: 38, freqDur: 0.046, atk: 0.006, dec: 0.056, gain: 0.28 }, bus, v);
      playNoise(bufs.pink, t, { filter: 'lowpass', freq: jit(460, 0.12), freqEnd: 210, freqDur: 0.06, atk: 0.008, dec: 0.068, gain: 0.30 }, bus, v);
      sole(t, vol, bufs.pink, 760, 1.1, 0.17, 0.09, bus, v);
    },
    st_stone(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.32);
      playTone(t, { type: 'sine', freq: jit(112, 0.1), freqEnd: 44, freqDur: 0.042, atk: 0.002, dec: 0.048, gain: 0.36 }, bus, v);
      sole(t, vol, bufs.pink, 760, 1.1, 0.34, 0.067, bus, v);
      playNoise(bufs.crackle, t + 0.004, { filter: 'bandpass', freq: jit(1720, 0.12), q: 1.5, atk: 0.004, dec: 0.050, gain: 0.24 }, bus, v);
    },
    st_wood(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.28);
      playTone(t, { type: 'sine', freq: jit(146, 0.09), freqEnd: 76, freqDur: 0.042, atk: 0.002, dec: 0.056, gain: 0.36 }, bus, v);
      playTone(t + 0.002, { type: 'sine', freq: jit(295, 0.1), atk: 0.002, dec: 0.040, gain: 0.20 }, bus, v);
      sole(t, vol, bufs.pink, 680, 1.4, 0.26, 0.06, bus, v);
      if (rng() < 0.35) {
        playNoise(bufs.pink, t + r(0.018, 0.036), { filter: 'bandpass', freq: jit(520, 0.12), freqEnd: jit(680, 0.12), freqDur: 0.058, q: 5.0, atk: 0.008, dec: 0.058, gain: 0.09 }, bus, v);
      }
    },
    st_grass(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.18);
      playTone(t, { type: 'sine', freq: jit(78, 0.1), freqEnd: 36, freqDur: 0.044, atk: 0.007, dec: 0.052, gain: 0.24 }, bus, v);
      sole(t, vol, bufs.white, 1820, 1.1, 0.23, 0.11, bus, v);
      playNoise(bufs.crackle, t + 0.006, { filter: 'bandpass', freq: jit(2180, 0.12), q: 1.4, atk: 0.008, dec: 0.082, gain: 0.20 }, bus, v);
    },
    step(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.26);
      playTone(t, { type: 'sine', freq: jit(118, 0.1), freqEnd: 52, freqDur: 0.035, atk: 0.002, dec: 0.042, gain: 0.28 }, bus, v);
      sole(t, vol, bufs.pink, 880, 1.3, 0.24, 0.044, bus, v);
      playNoise(bufs.crackle, t + 0.003, { filter: 'bandpass', freq: jit(1450, 0.12), q: 1.6, atk: 0.002, dec: 0.034, gain: 0.14 }, bus, v);
    },

    // ── Loot & Pickups (tactile + shimmering harmonic chimes distinct by rarity/type) ──
    gold(t, vol, v) {
      // Dense gold coins clinking with warm metallic shimmer
      const bus = makeBus(t, vol, v, 0.26);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(640, 0.1), q: 1.3, atk: 0.004, dec: 0.072, gain: 0.15 }, bus, v);
      const hits = [0, r(0.038, 0.056), r(0.088, 0.118)];
      const base = r(1120, 1320);
      for (let i = 0; i < hits.length; i++) {
        const dt = t + hits[i];
        const f = jit(base * [1, 1.125, 1.25][i], 0.04);
        playFM(dt, { freq: f, ratio: 1.74 + i * 0.03, index: f * 0.55, indexEnd: 2, indexDur: 0.024, atk: 0.002, dec: 0.11 + i * 0.028, gain: 0.24 - i * 0.02 }, bus, v);
      }
      playNoise(bufs.crackle, t + 0.002, { filter: 'bandpass', freq: jit(2350, 0.08), q: 2.0, atk: 0.002, dec: 0.052, gain: 0.13 }, bus, v);
    },

    emerald(t, vol, v) {
      // Cut emerald crystal facets + singing harmonic fifth halo
      const bus = makeBus(t, vol, v, 0.36);
      playNoise(bufs.white, t, { filter: 'bandpass', freq: jit(2750, 0.08), q: 2.6, atk: 0.002, dec: 0.012, gain: 0.18 }, bus, v);
      const root = r(1320, 1540);
      playModal(t, [
        { f: root, atk: 0.002, dec: 0.28, g: 0.22 },
        { f: root * 1.5, delay: 0.032, atk: 0.002, dec: 0.26, g: 0.17 },
        { f: Math.min(3900, root * 2.0), delay: 0.068, atk: 0.003, dec: 0.22, g: 0.11 },
        { f: root + 7, atk: 0.003, dec: 0.22, g: 0.08 },
      ], bus, v);
    },

    ammo(t, vol, v) {
      // Heavy brass magazine & shell box: firm mechanical latch + metallic shells + crisp rack seat
      const bus = makeBus(t, vol, v, 0.18);
      playTone(t, { type: 'sine', freq: jit(158, 0.07), freqEnd: 64, freqDur: 0.045, atk: 0.002, dec: 0.058, gain: 0.36 }, bus, v);
      playFM(t + 0.012, { freq: jit(440, 0.07), ratio: 2.48, index: 440, indexDur: 0.020, atk: 0.002, dec: 0.048, gain: 0.22 }, bus, v);
      playFM(t + r(0.068, 0.088), { freq: jit(660, 0.07), ratio: 2.72, index: 520, indexDur: 0.022, atk: 0.002, dec: 0.060, gain: 0.24 }, bus, v);
      playNoise(bufs.crackle, t + 0.02, { filter: 'bandpass', freq: jit(2450, 0.1), q: 2.1, atk: 0.002, dec: 0.068, gain: 0.18 }, bus, v);
    },

    armor(t, vol, v) {
      // Heavy steel/ceramic plate locking onto chest + strap buckle click
      const bus = makeBus(t, vol, v, 0.26);
      playTone(t, { type: 'sine', freq: jit(124, 0.07), freqEnd: 48, freqDur: 0.075, atk: 0.003, dec: 0.11, gain: 0.44 }, bus, v);
      playModal(t + 0.014, [
        { f: jit(265, 0.06), dec: 0.18, g: 0.24 },
        { f: jit(540, 0.06), dec: 0.13, g: 0.16 },
        { f: jit(1080, 0.07), dec: 0.08, g: 0.10 },
      ], bus, v);
      playFM(t + 0.09, { freq: jit(820, 0.07), ratio: 2.62, index: 500, indexDur: 0.018, atk: 0.002, dec: 0.036, gain: 0.18 }, bus, v);
    },

    heal(t, vol, v) {
      // Warm soothing organic harmonic bloom (Harmony felt-piano/choir inspired major-9th breath)
      const bus = makeBus(t, vol, v, 0.42);
      const f0 = jit(293.66, 0.02); // D4 warm tonic
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: 620, freqEnd: 1280, freqDur: 0.34, q: 1.8, pts: [[0.08, 0.16], [0.22, 0.12], [0.38, 0]] }, bus, v);
      playModal(t, [
        { f: f0, atk: 0.022, dec: 0.48, g: 0.24 },
        { f: f0 * 1.25, delay: 0.045, atk: 0.022, dec: 0.46, g: 0.19 },
        { f: f0 * 1.5, delay: 0.090, atk: 0.024, dec: 0.52, g: 0.18 },
        { f: f0 * 2.25, delay: 0.135, atk: 0.025, dec: 0.44, g: 0.11 },
      ], bus, v);
    },

    upgrade(t, vol, v) {
      // Weapon / ability unlock: tactile mechanism lock + ascending resonant harmonic chime
      const bus = makeBus(t, vol, v, 0.44);
      playTone(t, { type: 'sine', freq: jit(148, 0.06), freqEnd: 62, freqDur: 0.055, atk: 0.002, dec: 0.07, gain: 0.36 }, bus, v);
      playFM(t + 0.012, { freq: jit(520, 0.05), ratio: 2.45, index: 420, indexDur: 0.024, atk: 0.002, dec: 0.06, gain: 0.22 }, bus, v);
      const f0 = jit(440, 0.02);
      playModal(t + 0.04, [
        { f: f0, atk: 0.004, dec: 0.36, g: 0.22 },
        { f: f0 * 1.5, delay: 0.055, atk: 0.004, dec: 0.42, g: 0.20 },
        { f: f0 * 2.0, delay: 0.115, atk: 0.005, dec: 0.52, g: 0.18 },
        { f: f0 * 3.0, delay: 0.165, atk: 0.005, dec: 0.38, g: 0.09 },
      ], bus, v);
    },

    relic(t, vol, v) {
      // Rare liminal cathedral relic / orb: resonant bronze-crystal bell + shimmering halo (Harmony cathedral signature)
      const bus = makeBus(t, vol, v, 0.78);
      const f0 = jit(220, 0.02); // A3 deep cathedral root
      playTone(t, { type: 'sine', freq: f0 * 0.5, atk: 0.02, dec: 1.25, gain: 0.28 }, bus, v);
      playModal(t, [
        { f: f0, atk: 0.008, dec: 1.35, g: 0.26 },
        { f: f0 * 1.5, delay: 0.04, atk: 0.012, dec: 1.18, g: 0.21 },
        { f: f0 * 2.0, delay: 0.09, atk: 0.014, dec: 1.05, g: 0.17 },
        { f: f0 * 2.5, delay: 0.15, atk: 0.016, dec: 0.92, g: 0.12 },
        { f: f0 * 3.008, delay: 0.21, atk: 0.018, dec: 0.85, g: 0.09 },
      ], bus, v);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: 1850, freqEnd: 2900, freqDur: 0.65, q: 2.2, pts: [[0.08, 0.12], [0.45, 0.08], [0.85, 0]] }, bus, v);
    },

    item(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.22);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(520, 0.1), freqEnd: jit(860, 0.1), freqDur: 0.085, q: 1.3, atk: 0.005, dec: 0.095, gain: 0.26 }, bus, v);
      playTone(t + 0.008, { type: 'sine', freq: jit(148, 0.08), freqEnd: 62, freqDur: 0.05, atk: 0.002, dec: 0.06, gain: 0.34 }, bus, v);
      playFM(t + r(0.014, 0.022), { freq: jit(410, 0.08), ratio: 2.58, index: 420, indexDur: 0.016, atk: 0.002, dec: 0.036, gain: 0.17 }, bus, v);
      playFM(t + r(0.062, 0.082), { freq: jit(315, 0.07), ratio: 2.34, index: 460, indexDur: 0.022, atk: 0.002, dec: 0.062, gain: 0.24 }, bus, v);
    },

    chip(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.42);
      const base = jit(1080, 0.1);
      playModal(t, [
        { f: base, dec: 0.075, g: 0.24 },
        { f: base * 1.54, dec: 0.055, g: 0.16 },
        { f: Math.min(2050, base * 1.89), dec: 0.04, g: 0.11 },
      ], bus, v);
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(1700), q: 1.2, atk: 0.002, dec: 0.065, gain: 0.34 }, bus, v);
      playTone(t + r(0.038, 0.055), { freq: jit(1320), dec: 0.035, gain: 0.11, atk: 0.002 }, bus, v);
    },

    // ── Doors, Levers, Chests & 3D-UI Physical Hardware ──
    creak(t, vol, v) {
      // Heavy hydraulic/stone/steel facility door: latch release + hydraulic hiss + slab rumble + rail friction + bolt seat
      const bus = makeBus(t, vol, v, 0.62);
      const travel = r(0.60, 0.74);
      // 1. Mechanical steel latch release + brief hydraulic pressure release
      playFM(t, { freq: jit(240, 0.08), ratio: 2.82, index: 440, indexDur: 0.025, atk: 0.002, dec: 0.055, gain: 0.32 }, bus, v);
      playNoise(bufs.white, t + 0.015, { filter: 'bandpass', freq: jit(2200, 0.08), freqEnd: jit(920, 0.08), freqDur: 0.16, q: 2.4, atk: 0.008, dec: 0.18, gain: 0.16 }, bus, v);
      // 2. Massive slab travel in rails
      playNoise(bufs.brown, t + 0.02, {
        filter: 'lowpass', freq: jit(340, 0.08), freqEnd: jit(170, 0.08), freqDur: travel,
        pts: [[0.06, 0.60], [travel * 0.55, 0.56], [travel * 0.88, 0.40], [travel, 0]],
      }, bus, v);
      playNoise(bufs.pink, t + 0.025, {
        filter: 'bandpass', freq: jit(540, 0.09),
        freqPts: [[travel * 0.45, jit(820, 0.09)], [travel, jit(440, 0.09)]],
        q: 2.6, pts: [[0.07, 0.25], [travel * 0.6, 0.22], [travel * 0.95, 0]],
      }, bus, v);
      playTone(t + 0.04, {
        type: 'sawtooth', freq: jit(136, 0.09),
        freqPts: [[travel * 0.5, jit(114, 0.08)], [travel * 0.92, jit(126, 0.08)]],
        filter: 'bandpass', filterFreq: jit(380, 0.1), filterQ: 3.8,
        pts: [[0.09, 0.14], [travel * 0.55, 0.15], [travel * 0.92, 0]],
      }, bus, v);
      // 3. Heavy seating thud + bolt catch
      const seat = t + travel * 0.92;
      playTone(seat, { type: 'sine', freq: jit(80, 0.07), freqEnd: 26, freqDur: 0.19, atk: 0.003, dec: 0.25, gain: 0.66 }, bus, v);
      playFM(seat, { freq: jit(112, 0.08), ratio: 2.58, index: 280, indexDur: 0.07, atk: 0.003, dec: 0.22, gain: 0.34 }, bus, v);
      playTone(seat + r(0.048, 0.068), { type: 'triangle', freq: jit(340, 0.09), freqEnd: jit(210, 0.09), freqDur: 0.045, atk: 0.002, dec: 0.055, gain: 0.18 }, bus, v);
    },
    door(t, vol, v) { sounds.creak(t, vol, v); },

    lever(t, vol, v) {
      // Heavy industrial switch / iron lever throw + detent click + linkage clunk
      const bus = makeBus(t, vol, v, 0.40);
      playFM(t, { freq: jit(310, 0.07), ratio: 2.68, index: 480, indexDur: 0.025, atk: 0.002, dec: 0.06, gain: 0.32 }, bus, v);
      playNoise(bufs.crackle, t + 0.02, { filter: 'bandpass', freq: jit(1120, 0.09), q: 2.2, atk: 0.004, dec: 0.09, gain: 0.24 }, bus, v);
      playTone(t + 0.11, { type: 'sine', freq: jit(138, 0.07), freqEnd: 52, freqDur: 0.07, atk: 0.002, dec: 0.095, gain: 0.46 }, bus, v);
      playFM(t + 0.112, { freq: jit(580, 0.07), ratio: 2.74, index: 560, indexDur: 0.022, atk: 0.002, dec: 0.055, gain: 0.24 }, bus, v);
    },

    locked(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.68);
      for (const [d, g] of [[0, 1], [0.13, 0.62], [0.29, 0.85], [0.41, 0.4]]) {
        playTone(t + d, { type: 'sine', freq: jit(92), freqEnd: 46, freqDur: 0.05, atk: 0.002, dec: 0.16, gain: 0.5 * g }, bus, v);
        playModal(t + d, [
          { f: jit(143), dec: 0.34, g: 0.30 * g }, { f: jit(311), dec: 0.22, g: 0.16 * g },
          { f: jit(742), dec: 0.12, g: 0.08 * g }, { f: jit(1630), dec: 0.05, g: 0.05 * g },
        ], bus, v);
      }
    },

    chest(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.50);
      const lift = r(0.36, 0.44);
      playFM(t, { freq: jit(330, 0.08), ratio: 2.74, index: 480, indexDur: 0.025, atk: 0.002, dec: 0.062, gain: 0.30 }, bus, v);
      playTone(t + 0.005, { type: 'sine', freq: jit(142, 0.07), freqEnd: 64, freqDur: 0.045, atk: 0.002, dec: 0.055, gain: 0.28 }, bus, v);
      playTone(t + 0.045, {
        type: 'sawtooth', freq: jit(185, 0.09),
        freqPts: [[lift * 0.45, jit(258, 0.09)], [lift * 0.88, jit(205, 0.09)]],
        filter: 'bandpass', filterFreq: jit(680, 0.1), filterFreqEnd: jit(940, 0.1), filterDur: lift, filterQ: 4.5,
        pts: [[0.06, 0.16], [lift * 0.5, 0.18], [lift * 0.9, 0]],
      }, bus, v);
      playNoise(bufs.crackle, t + 0.05, {
        filter: 'bandpass', freq: jit(740, 0.1), freqEnd: jit(1120, 0.1), freqDur: lift, q: 3.2,
        pts: [[0.05, 0.18], [lift * 0.65, 0.15], [lift, 0]],
      }, bus, v);
      const stopT = t + lift;
      playTone(stopT, { type: 'sine', freq: jit(118, 0.07), freqEnd: 52, freqDur: 0.065, atk: 0.003, dec: 0.088, gain: 0.42 }, bus, v);
      playFM(stopT + 0.015, { freq: jit(1040, 0.08), ratio: 1.76, index: 560, indexEnd: 2, indexDur: 0.028, atk: 0.002, dec: 0.15, gain: 0.16 }, bus, v);
      playFM(stopT + r(0.065, 0.095), { freq: jit(1310, 0.08), ratio: 1.84, index: 620, indexEnd: 2, indexDur: 0.028, atk: 0.002, dec: 0.19, gain: 0.14 }, bus, v);
    },

    // Tactile 3D-UI physical micro-switch hardware (orbital console & wrist bracelet)
    key(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.08);
      // Bottom-out aluminum chassis thump + crisp tactile dome click
      playTone(t, { type: 'sine', freq: jit(225, 0.05), freqEnd: 88, freqDur: 0.022, atk: 0.001, dec: 0.048, gain: 0.44 }, bus, v);
      playNoise(bufs.white, t, { filter: 'bandpass', freq: jit(3200, 0.06), q: 2.4, atk: 0.001, dec: 0.011, gain: 0.24 }, bus, v);
      playModal(t, [
        { f: jit(1520, 0.05), dec: 0.026, g: 0.22 },
        { f: jit(2780, 0.05), dec: 0.015, g: 0.13 },
        { f: jit(640, 0.05), dec: 0.044, g: 0.14 },
      ], bus, v);
    },
    keyup(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.06);
      // Spring-return cap top-out snap (lighter, higher than down-stroke)
      playNoise(bufs.white, t, { filter: 'bandpass', freq: jit(3700, 0.06), q: 2.8, atk: 0.001, dec: 0.008, gain: 0.14 }, bus, v);
      playModal(t, [
        { f: jit(2040, 0.05), dec: 0.020, g: 0.16 },
        { f: jit(3420, 0.05), dec: 0.011, g: 0.09 },
        { f: jit(910, 0.05), dec: 0.026, g: 0.08 },
      ], bus, v);
    },
    tick(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.04);
      playModal(t, [
        { f: jit(2380, 0.05), dec: 0.009, g: 0.12 },
        { f: jit(1240, 0.05), dec: 0.013, g: 0.07 },
      ], bus, v);
    },
    raise(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.18);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(680, 0.08), freqEnd: jit(1120, 0.08), freqDur: 0.15, q: 1.5, atk: 0.03, dec: 0.14, gain: 0.16 }, bus, v);
      playTone(t, { type: 'sine', freq: jit(130), freqEnd: 190, freqDur: 0.16, atk: 0.05, dec: 0.16, gain: 0.15 }, bus, v);
      playModal(t + 0.11, [{ f: jit(960), dec: 0.05, g: 0.07 }, { f: jit(2140), dec: 0.03, g: 0.04 }], bus, v);
    },
    no(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.12);
      playTone(t, { type: 'sine', freq: jit(115), freqEnd: 56, freqDur: 0.032, atk: 0.002, dec: 0.042, gain: 0.30 }, bus, v);
      playModal(t, [{ f: jit(178), dec: 0.048, g: 0.24 }, { f: jit(345), dec: 0.032, g: 0.12 }], bus, v);
    },
    buy(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.26);
      playModal(t, [{ f: jit(188), dec: 0.055, g: 0.24 }, { f: jit(372), dec: 0.035, g: 0.12 }], bus, v);
      const hits = [0.012, r(0.042, 0.054), r(0.078, 0.098)];
      for (let i = 0; i < hits.length; i++) {
        const f = jit(1020 + i * 110, 0.06);
        playModal(t + hits[i], [
          { f, dec: 0.052, g: 0.17 },
          { f: Math.min(2200, f * 1.5), dec: 0.036, g: 0.11 },
        ], bus, v);
      }
    },

    // ── Bosses, Monsters & Horror (non-goofy, low-formant cavernous dread) ──
    roar(t, vol, v) {
      // Terrifying abyssal boss roar: infrasonic sub drop + dual cavernous formant roar + air blast
      const bus = makeBus(t, vol, v, 0.78);
      playTone(t, { type: 'sine', freq: jit(48, 0.05), freqEnd: 23, freqDur: 1.45, pts: [[0.14, 0.50], [0.78, 0.40], [1.52, 0]] }, bus, v);
      // Cavernous low chest formant
      playVoice(t + 0.02, {
        f0: jit(48, 0.06), f1: jit(30, 0.06), dur: 1.48,
        F1: 175, F1End: 128, F2: 440, F2End: 310, Q1: 3.8, Q2: 4.6,
        vibRate: 3.1, vibDepth: 3.5, rattleRate: 15, rattleDepth: 13,
        breath: 0.48, sawGain: 0.72,
        pts: [[0.15, 0.54], [0.58, 0.62], [1.50, 0]],
      }, bus, v);
      // Mid-throat metallic snarl overtone (adds terrifying presence without cartoonish pitch)
      playVoice(t + 0.05, {
        f0: jit(96, 0.06), f1: jit(58, 0.06), dur: 1.28,
        F1: 390, F1End: 260, F2: 920, F2End: 580, Q1: 3.2, Q2: 4.0,
        vibRate: 6.2, vibDepth: 7.5, rattleRate: 24, rattleDepth: 19,
        breath: 0.54, sawGain: 0.44, g1: 0.62, g2: 0.34,
        pts: [[0.18, 0.34], [0.52, 0.40], [1.30, 0]],
      }, bus, v);
      playNoise(bufs.brown, t, { filter: 'lowpass', freq: 720, freqEnd: 210, freqDur: 1.45, pts: [[0.14, 0.54], [0.68, 0.46], [1.54, 0]] }, bus, v);
    },

    boss_telegraph(t, vol, v) {
      // Dreadful attack windup: sub-bass intake + ominous dark brass swell + structural groan
      const bus = makeBus(t, vol, v, 0.74);
      const dur = 0.85;
      playTone(t, { type: 'sine', freq: jit(34, 0.05), freqEnd: jit(66, 0.05), freqDur: dur * 0.82, pts: [[dur * 0.72, 0.54], [dur, 0]] }, bus, v);
      playTone(t + 0.04, {
        type: 'sawtooth', freq: jit(65.4, 0.03), freqEnd: jit(61.7, 0.03), freqDur: dur,
        filter: 'lowpass', filterFreq: 180, filterFreqEnd: 740, filterDur: dur * 0.8, filterQ: 2.8,
        pts: [[dur * 0.75, 0.38], [dur, 0]],
      }, bus, v);
      playNoise(bufs.pink, t, {
        filter: 'bandpass', freq: jit(220, 0.08), freqEnd: jit(760, 0.08), freqDur: dur * 0.85,
        q: 2.6, pts: [[dur * 0.65, 0.36], [dur, 0]],
      }, bus, v);
    },

    growl(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.58);
      playVoice(t, {
        f0: jit(52, 0.06), f1: jit(40, 0.06), dur: 0.88,
        F1: 220, F2: 520, Q1: 3.8, Q2: 4.8,
        vibRate: 3.8, vibDepth: 3.0, rattleRate: 17, rattleDepth: 12,
        breath: 0.38, sawGain: 0.64,
        pts: [[0.14, 0.38], [0.46, 0.48], [0.90, 0]],
      }, bus, v);
      playNoise(bufs.brown, t, { filter: 'lowpass', freq: 360, pts: [[0.16, 0.30], [0.52, 0.34], [0.92, 0]] }, bus, v);
    },

    slam(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.76);
      playTone(t, { type: 'sine', freq: jit(72, 0.06), freqEnd: 19, freqDur: 0.36, atk: 0.002, dec: 0.42, gain: 0.80 }, bus, v);
      playModal(t, [
        { f: jit(92), dec: 0.18, g: 0.26 },
        { f: jit(182), dec: 0.12, g: 0.16 },
        { f: jit(312), dec: 0.08, g: 0.10 },
      ], bus, v);
      playNoise(bufs.pink, t, { filter: 'lowpass', freq: jit(1420), freqEnd: 220, freqDur: 0.28, atk: 0.003, dec: 0.32, gain: 0.56 }, bus, v);
      playNoise(bufs.crackle, t + 0.015, { filter: 'bandpass', freq: jit(1250), q: 1.4, atk: 0.005, dec: 0.24, gain: 0.32 }, bus, v);
    },

    hstep(t, vol, v) {
      // Towering nightmare hunter: heavy bare-flesh slab impact + delayed bone-claw tile clicks
      const bus = makeBus(t, vol, v, 0.70);
      playTone(t, { type: 'sine', freq: jit(64, 0.08), freqEnd: 26, freqDur: 0.14, atk: 0.003, dec: 0.22, gain: 0.80 }, bus, v);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(270, 0.1), freqEnd: 110, freqDur: 0.08, q: 1.1, atk: 0.002, dec: 0.09, gain: 0.38 }, bus, v);
      playTone(t + 0.004, { type: 'triangle', freq: jit(106, 0.09), freqEnd: 46, freqDur: 0.07, atk: 0.003, dec: 0.095, gain: 0.20 }, bus, v);
      const claws = rng() < 0.45 ? 3 : 2;
      const cPts = [];
      let dt = r(0.052, 0.082);
      for (let i = 0; i < claws; i++) {
        cPts.push([dt, 0], [dt + 0.003, r(0.13, 0.19)], [dt + r(0.020, 0.028), 0]);
        dt += r(0.028, 0.044);
      }
      playNoise(bufs.crackle, t, { filter: 'bandpass', freq: jit(2250, 0.12), freqEnd: jit(2750, 0.12), freqDur: dt, q: 3.1, pts: cPts }, bus, v);
    },

    hbreath(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.62);
      const inDur = r(0.72, 0.94);
      const pause = r(0.08, 0.16);
      const exStart = t + inDur + pause;
      const exDur = r(0.95, 1.24);
      playNoise(bufs.pink, t, {
        filter: 'bandpass', freq: jit(430, 0.09), freqEnd: jit(710, 0.09), freqDur: inDur, q: 4.8,
        pts: [[inDur * 0.18, 0.20], [inDur * 0.48, 0.36], [inDur * 0.72, 0.28], [inDur * 0.92, 0.10], [inDur, 0]],
      }, bus, v);
      playNoise(bufs.pink, t + 0.04, {
        filter: 'bandpass', freq: jit(1180, 0.1), freqEnd: jit(1680, 0.1), freqDur: inDur * 0.9, q: 6.2,
        pts: [[inDur * 0.24, 0.14], [inDur * 0.54, 0.24], [inDur * 0.88, 0]],
      }, bus, v);
      playVoice(exStart, {
        f0: jit(44, 0.08), f1: jit(28, 0.08), dur: exDur,
        F1: jit(270, 0.08), F1End: jit(200, 0.08), F2: jit(670, 0.09), F2End: jit(480, 0.09),
        Q1: 4.4, Q2: 5.6, vibRate: r(2.4, 3.8), vibDepth: r(2.5, 4.5),
        rattleRate: r(17, 24), rattleDepth: r(12, 18), breath: 0.68, sawGain: 0.36,
        pts: [[0.14, 0.40], [exDur * 0.45, 0.36], [exDur * 0.78, 0.20], [exDur, 0]],
      }, bus, v);
    },

    hscream(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.84);
      const dur = r(1.24, 1.46);
      playTone(t, { type: 'sine', freq: jit(86, 0.07), freqEnd: 32, freqDur: 0.24, atk: 0.004, dec: 0.32, gain: 0.64 }, bus, v);
      playNoise(bufs.pink, t, {
        filter: 'bandpass', freq: jit(420, 0.1),
        freqPts: [[0.08, jit(1720, 0.08)], [dur * 0.6, jit(1450, 0.08)], [dur, jit(620, 0.08)]],
        q: 1.9, pts: [[0.055, 0.46], [0.22, 0.50], [dur * 0.68, 0.34], [dur, 0]],
      }, bus, v);
      const peakF = jit(650, 0.09);
      playVoice(t + 0.02, {
        f0: jit(305, 0.08), dur,
        fPts: [[0.12, peakF], [0.34, peakF * r(1.06, 1.15)], [0.52, peakF * r(0.76, 0.86)], [0.78, peakF * r(0.95, 1.08)], [dur, jit(330, 0.1)]],
        F1: jit(740, 0.08), F1Pts: [[0.18, jit(1120, 0.08)], [dur, jit(750, 0.08)]],
        F2: jit(1600, 0.08), F2Pts: [[0.22, jit(2200, 0.06)], [dur, jit(1400, 0.08)]],
        Q1: 3.4, Q2: 4.2, vibRate: r(9.5, 13.0), vibDepth: r(24, 38), rattleRate: r(28, 38), rattleDepth: r(42, 62),
        breath: 0.72, sawGain: 0.54, g1: 0.74, g2: 0.38,
        pts: [[0.07, 0.62], [0.42, 0.58], [0.85, 0.46], [dur, 0]],
      }, bus, v);
      playVoice(t + 0.015, {
        f0: jit(104, 0.08), f1: jit(50, 0.08), dur: dur + 0.08,
        F1: jit(330, 0.08), F1End: jit(205, 0.08), F2: jit(760, 0.08), F2End: jit(470, 0.08),
        Q1: 3.2, Q2: 4.0, vibRate: r(5, 7.5), vibDepth: r(7, 12), rattleRate: r(19, 26), rattleDepth: r(16, 24),
        breath: 0.52, sawGain: 0.64,
        pts: [[0.09, 0.56], [0.55, 0.48], [dur + 0.06, 0]],
      }, bus, v);
    },

    hurt(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.22);
      playTone(t, { type: 'sine', freq: jit(118), freqEnd: 44, freqDur: 0.075, atk: 0.002, dec: 0.09, gain: 0.56 }, bus, v);
      playVoice(t + 0.01, {
        f0: jit(116), f1: jit(76), dur: 0.17, F1: 420, F2: 930, Q1: 4.5, Q2: 5.5,
        vibRate: 5.5, vibDepth: 4, breath: 0.36, sawGain: 0.50,
        pts: [[0.018, 0.42], [0.065, 0.30], [0.18, 0]],
      }, bus, v);
    },

    die(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.42);
      playTone(t, { type: 'sine', freq: jit(98), freqEnd: 44, freqDur: 0.065, atk: 0.003, dec: 0.08, gain: 0.36 }, bus, v);
      playTone(t + 0.13, { type: 'sine', freq: jit(112), freqEnd: 34, freqDur: 0.11, atk: 0.003, dec: 0.135, gain: 0.56 }, bus, v);
      playNoise(bufs.pink, t + 0.13, { filter: 'bandpass', freq: jit(680), freqEnd: 260, freqDur: 0.09, q: 1.4, atk: 0.004, dec: 0.10, gain: 0.30 }, bus, v);
      playVoice(t + 0.03, {
        f0: jit(106), f1: jit(52), dur: 0.65, F1: 440, F1End: 280, F2: 900, F2End: 620,
        vibRate: 4.2, vibDepth: 3.5, breath: 0.48, sawGain: 0.42,
        pts: [[0.05, 0.38], [0.28, 0.25], [0.78, 0]],
      }, bus, v);
    },

    mdie(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.48);
      playModal(t, [{ f: jit(370), dec: 0.04, g: 0.24, type: 'triangle' }], bus, v);
      playModal(t + r(0.08, 0.105), [{ f: jit(740), dec: 0.035, g: 0.18 }], bus, v);
      playNoise(bufs.crackle, t + 0.02, { filter: 'bandpass', freq: jit(920), freqEnd: 310, freqDur: 0.35, q: 1.8, atk: 0.015, dec: 0.38, gain: 0.42 }, bus, v);
      playVoice(t + 0.015, {
        f0: jit(138), f1: jit(46), dur: 0.56, F1: 350, F1End: 230, F2: 790, F2End: 520,
        vibRate: 5, vibDepth: 4, rattleRate: 24, rattleDepth: 16, breath: 0.36, sawGain: 0.56,
        pts: [[0.04, 0.44], [0.26, 0.28], [0.58, 0]],
      }, bus, v);
    },

    pant(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.08);
      const a = r(0.20, 0.27), b = t + a + 0.05, c = r(0.30, 0.40);
      playNoise(bufs.pink, t, { filter: 'bandpass', freq: jit(1250, 0.08), freqEnd: jit(1900, 0.08), freqDur: a, q: 1.5, pts: [[a * 0.4, 0.30], [a * 0.8, 0.22], [a, 0]] }, bus, v);
      playNoise(bufs.pink, b, { filter: 'bandpass', freq: jit(980, 0.08), freqEnd: jit(520, 0.08), freqDur: c, q: 1.3, pts: [[c * 0.18, 0.46], [c * 0.5, 0.26], [c, 0]] }, bus, v);
      playNoise(bufs.brown, b, { filter: 'lowpass', freq: 420, q: 0.8, pts: [[c * 0.2, 0.20], [c, 0]] }, bus, v);
    },

    beat(t, vol, v) {
      const bus = makeBus(t, vol, v, 0.0);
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
  };

  function play(name, volume = 1, from = null) {
    if (disposed || !ctx) return false;
    if (ctx.state && ctx.state !== 'running') return false;
    const fn = sounds[name];
    if (!fn) return false;
    let vol = clamp(Number.isFinite(volume) ? volume : 1, 0, 1);
    let resolvedFrom = null;

    // Support:
    //  1) Legacy 2-tuple [pan, lowpassCutoff]
    //  2) 3D world position [x, y, z] (computes pan, air-absorption lowpass & gain via setListener)
    //  3) Spatial descriptor object { pos, pan, lp, gain, maxDist, occlusionLp }
    if (Array.isArray(from)) {
      if (from.length >= 3 && listenerPos) {
        const sp = computeSpatialFromListener(from, listenerPos, listenerRight);
        vol = clamp(vol * sp.gain, 0, 1);
        resolvedFrom = [sp.pan, sp.lp, sp.roomBoost];
      } else {
        resolvedFrom = from;
      }
    } else if (from && typeof from === 'object') {
      if (from.pos && listenerPos) {
        const sp = computeSpatialFromListener(from.pos, listenerPos, listenerRight, from);
        vol = clamp(vol * (from.applyDistanceGain === false ? 1 : sp.gain), 0, 1);
        resolvedFrom = [
          from.pan != null ? from.pan : sp.pan,
          from.lp != null ? Math.min(Number(from.lp), sp.lp ?? Number(from.lp)) : sp.lp,
          sp.roomBoost,
        ];
      } else {
        if (from.gain != null && Number.isFinite(Number(from.gain))) {
          vol = clamp(vol * Number(from.gain), 0, 1);
        }
        resolvedFrom = [from.pan ?? 0, from.lp ?? null, from.roomBoost ?? 0];
      }
    }

    if (vol <= 0.0005) return false;

    const now = safeT(ctx.currentTime);
    const gap = MIN_GAP[name] || 0;
    if (gap > 0) {
      const prev = lastPlayedAt.get(name);
      if (prev != null && now - prev < gap) return false;
    }

    const prio = PRIORITY[name] ?? 2;
    const voice = allocateVoice(prio, now, now + 0.25);
    if (!voice) return false;

    lastPlayedAt.set(name, now);
    spatialAt = resolvedFrom;
    try {
      fn(now, vol, voice);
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
    computeSpatial,
    setUnderwater,
    setMaxVoices(n) {
      maxVoices = clamp(Math.floor(Number(n) || 24), 4, 64);
    },
    getActiveVoices() {
      pruneExpired(safeT(ctx.currentTime));
      return activeVoices.size;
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
      lastPlayedAt.clear();
    },
  };
}

export default createGameSfx;
