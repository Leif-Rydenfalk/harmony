// Harmony Adaptive Procedural Game Music Engine (music.ce-net.com)
// Zero-dependency browser ES module built with Harmony's musical aesthetic:
//   - Dream mode (default): luminous liminal felt-piano voicings, ethereal Dorian/Lydian reverb pads,
//     and crystalline harmonic chimes breathing with room size & sky openness (mood.sky)
//   - Deep descent: cavernous warm sub-drones, bowed metallic resonance & distant pool harmonics
//   - Nightmare mode: tense micro-detuned dark pulse, ominous low cello/reese swells & eerie high glass harmonics
//   - Boss encounter & rage escalation: driving dark symphonic/industrial rhythmic bass, sub-kick,
//     metallic percussion & harmonic brass/reese tension scaling smoothly with mood.boss (0..1)
//   - Key-coherent Victory, Level Unlock, Discovery & Boss stingers
//   - Full Safari / 2019 iPad hygiene: zero clicks, bounded oscillator pool, >= 0.0001 exp ramps,
//     clean setMood(), setMuted(), setVolume(), pause(), resume(), stop(), dispose().

import { getBloodDspSync } from './blood-dsp.js';
import { computeOcclusion, applyOcclusionToNodes, paHornEqGain } from './pbr-acoustics.js';

const TAU = Math.PI * 2;
const EXP_FLOOR = 0.0001;

export const DIEGETIC_SPEAKER_DEFAULTS = Object.freeze({
  roomProbability: 0.10,
  minRoomProbability: 0.08,
  maxRoomProbability: 0.12,
  minCooldownSec: 210,
  maxCooldownSec: 360,
  minDurationSec: 25,
  maxDurationSec: 55,
  wetSendMin: 0.85,
  wetSendMax: 0.94,
  wetSendDefault: 0.90,
  drySendMax: 0.18,
  drySendDefault: 0.18,
  hornHighpassHz: 380,
  hornLowpassHz: 3400,
  hornResonanceHz: 1350,
  hornResonanceDb: 4.6,
});

// Musical key center: D (D2 = 73.416 Hz, D3 = 146.832 Hz, D4 = 293.665 Hz)
const D2 = 73.416;
const D3 = 146.832;
const D4 = 293.665;
const semi = (base, n) => base * Math.pow(2, n / 12);

export const MUSIC_THEMES = Object.freeze({
  dream: Object.freeze({
    id: 'dream',
    mode: 'D Dorian / Lydian',
    rootHz: D3,
    scaleSemis: Object.freeze([0, 2, 3, 5, 7, 9, 10, 12, 14, 19]),
    lydianSemis: Object.freeze([0, 2, 4, 6, 7, 9, 11, 12, 14, 18, 19]),
    baseBpm: 72,
    description: 'Luminous liminal felt-piano voicings, ethereal Dorian/Lydian pads, and crystalline chimes',
  }),
  deep: Object.freeze({
    id: 'deep',
    mode: 'D Aeolian / Open Fifth',
    rootHz: D2,
    scaleSemis: Object.freeze([0, 2, 3, 5, 7, 8, 10, 12]),
    baseBpm: 60,
    description: 'Cavernous warm sub-drones, bowed metallic resonance, and distant pool harmonics',
  }),
  nightmare: Object.freeze({
    id: 'nightmare',
    mode: 'D Locrian / Phrygian Shadow',
    rootHz: D2,
    scaleSemis: Object.freeze([0, 1, 3, 6, 7, 8, 10, 12]),
    baseBpm: 68,
    description: 'Micro-detuned dark pulse, ominous low cello/reese swells, and eerie sparse high glass harmonics',
  }),
  boss: Object.freeze({
    id: 'boss',
    mode: 'D Phrygian Dominant / Industrial',
    rootHz: D2,
    scaleSemis: Object.freeze([0, 1, 3, 5, 6, 7, 8, 10, 12]),
    baseBpm: 112,
    maxBpm: 138,
    description: 'Driving dark symphonic/industrial bass ostinato, sub-kick, metallic percussion, and brass/reese tension',
  }),
  sky: Object.freeze({
    id: 'sky',
    mode: 'D Lydian Cathedral',
    rootHz: D3,
    scaleSemis: Object.freeze([0, 2, 4, 6, 7, 9, 11, 12, 14, 16, 19]),
    baseBpm: 76,
    description: 'Soaring open-sky Lydian harmonics, warm major-ninth pad bloom, and crystalline chimes',
  }),
});

function clamp(v, lo = 0, hi = 1) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return n < lo ? lo : n > hi ? hi : n;
}

function createRng(seed = null) {
  if (seed == null || !Number.isFinite(seed)) return () => Math.random();
  let s = (seed >>> 0) || 0x9e3779b9;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

function nowOf(ctx) {
  const t = ctx && Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
  return t > 0 ? t : 0;
}

function makeSoftCeilingCurve(thresh = 0.62, ceil = 0.92, size = 1025) {
  const n = size | 1;
  const curve = new Float32Array(n);
  const span = Math.max(0.02, ceil - thresh);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const ax = Math.abs(x);
    curve[i] = ax <= thresh ? x : Math.sign(x) * (thresh + span * Math.tanh((ax - thresh) / span));
  }
  return curve;
}

function buildWaves(ctx) {
  if (typeof ctx.createPeriodicWave !== 'function') {
    return { felt: null, pad: null, bow: null, hollow: null };
  }
  const mk = (imag) => ctx.createPeriodicWave(new Float32Array(imag.length), new Float32Array(imag));
  return {
    // Damped upright felt piano: warm fundamental + gentle 2nd/3rd/4th rolloff
    felt: mk([0, 1.0, 0.36, 0.14, 0.06, 0.022, 0.008]),
    // Ethereal Dorian/Lydian vocal-string pad
    pad: mk([0, 1.0, 0.42, 0.22, 0.11, 0.055, 0.024, 0.01]),
    // Rich dark cello / reese / brass saw-like wave
    bow: mk([0, 1.0, 0.56, 0.38, 0.26, 0.17, 0.11, 0.065, 0.036]),
    // Hollow metallic/pipe resonance (odd harmonics prominent)
    hollow: mk([0, 1.0, 0.08, 0.32, 0.05, 0.14, 0.03, 0.06, 0.015]),
  };
}

function buildNoiseBuffer(ctx, seconds, rng) {
  const sr = clamp(Number(ctx.sampleRate) || 44100, 8000, 192000);
  const len = Math.max(512, Math.floor(seconds * sr));
  const buf = ctx.createBuffer(1, len, sr);
  const d = buf.getChannelData(0);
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
  return buf;
}

function rampParam(param, value, t, dur = 0.25) {
  if (!param || !Number.isFinite(value)) return;
  const t0 = Math.max(0, Number.isFinite(t) ? t : 0);
  const d = Math.max(0.004, Number.isFinite(dur) ? dur : 0.25);
  try {
    if (typeof param.setTargetAtTime === 'function') {
      param.setTargetAtTime(value, t0, Math.max(0.008, d / 3));
    } else if (typeof param.linearRampToValueAtTime === 'function') {
      param.linearRampToValueAtTime(value, t0 + d);
    } else {
      param.value = value;
    }
  } catch {
    // Ignore if context is closed.
  }
}

function safeStop(node, time) {
  if (!node) return;
  try {
    if (typeof time === 'number' && Number.isFinite(time) && time >= 0) node.stop(time);
    else node.stop();
  } catch {
    // Already stopped.
  }
}

function safeDisconnect(node) {
  if (!node) return;
  try { node.disconnect(); } catch {}
}

/**
 * Create the Harmony Adaptive Procedural Game Music Engine.
 *
 * @param {BaseAudioContext} ctx Web Audio context
 * @param {AudioNode} [out] Destination node (defaults to ctx.destination)
 * @param {object} [options]
 * @param {number} [options.maxVoices=18] Strict concurrent transient voice cap (mobile/2019 iPad safe)
 * @param {number} [options.volume=0.85] Initial master output level (0..1)
 * @param {number|null} [options.seed=null] Optional deterministic PRNG seed
 */
export function createGameMusic(ctx, out = null, options = {}) {
  const defaultMood = {
    lit: 0.7,
    dark: 0,
    ice: 0,
    lava: 0,
    boss: 0,
    sky: 0,
    dream: 1,
    nightmare: 0,
    roomSize: 0.5,
    depth: 0,
    bossRage: 0,
  };

  if (!ctx) {
    let mutedNoop = false;
    let pausedNoop = false;
    let disposedNoop = false;
    const moodNoop = { ...defaultMood };
    const setMoodNoop = (m) => {
      if (disposedNoop || !m || typeof m !== 'object') return;
      for (const k of Object.keys(moodNoop)) {
        if (m[k] !== undefined) moodNoop[k] = clamp(typeof m[k] === 'boolean' ? (m[k] ? 1 : 0) : m[k], 0, 1);
      }
    };
    return {
      setMood: setMoodNoop,
      set: setMoodNoop,
      triggerStinger: () => false,
      setMuted(v) { mutedNoop = !!v; },
      setVolume() {},
      pause() { pausedNoop = true; },
      resume() { pausedNoop = false; },
      stop() { disposedNoop = true; },
      dispose() { disposedNoop = true; },
      getState: () => ({
        theme: 'dream',
        mood: { ...moodNoop },
        activeVoices: 0,
        muted: mutedNoop,
        paused: pausedNoop,
        disposed: disposedNoop,
      }),
    };
  }

  const dest = out || ctx.destination;
  const isOffline = typeof ctx.startRendering === 'function';
  const sr = clamp(Number(ctx.sampleRate) || 44100, 8000, 192000);
  const nyq = Math.min(18000, sr * 0.44);
  const rng = createRng(options.seed ?? null);
  const maxVoices = clamp(Math.floor(options.maxVoices ?? 18), 4, 48);
  const safeF = (f) => clamp(Number.isFinite(f) ? f : 220, 20, nyq);
  const safeT = (t) => Math.max(0, Number.isFinite(t) ? t : 0);

  const waves = buildWaves(ctx);
  const pinkBuf = buildNoiseBuffer(ctx, 3.2, rng);

  const ownedNodes = [];
  const persistentSources = [];
  const activeVoices = new Set();
  const timers = new Set();

  let disposed = false;
  let muted = false;
  let paused = false;
  let masterVolume = clamp(options.volume ?? 0.85, 0, 1.2);

  // --- Master Output Bus (warm LP + C1 soft ceiling + mute/pause gain) ---
  const dryBus = ctx.createGain();
  dryBus.gain.value = 1;

  const masterLP = ctx.createBiquadFilter();
  masterLP.type = 'lowpass';
  masterLP.frequency.value = Math.min(nyq, 5200);
  masterLP.Q.value = 0.55;

  const softClip = ctx.createWaveShaper();
  softClip.curve = makeSoftCeilingCurve(0.62, 0.92, 1025);
  softClip.oversample = 'none';

  const masterGain = ctx.createGain();
  const tInit = nowOf(ctx);
  masterGain.gain.setValueAtTime(0, tInit);
  masterGain.gain.linearRampToValueAtTime(masterVolume, tInit + 0.85);

  dryBus.connect(masterLP);
  masterLP.connect(softClip);
  softClip.connect(masterGain);
  masterGain.connect(dest);
  ownedNodes.push(dryBus, masterLP, softClip, masterGain);

  // --- Lightweight Built-in Ethereal Stereo Reverb / Shimmer Send (2019 iPad CPU-friendly) ---
  const revSend = ctx.createGain();
  revSend.gain.value = 0.42;
  const revWet = ctx.createGain();
  revWet.gain.value = 0.48;

  if (typeof ctx.createDelay === 'function') {
    const dL = ctx.createDelay(1.0);
    const dR = ctx.createDelay(1.0);
    dL.delayTime.value = 0.213;
    dR.delayTime.value = 0.317;

    const dampL = ctx.createBiquadFilter();
    dampL.type = 'lowpass';
    dampL.frequency.value = 2600;
    const dampR = ctx.createBiquadFilter();
    dampR.type = 'lowpass';
    dampR.frequency.value = 2300;

    const fbL = ctx.createGain();
    fbL.gain.value = 0.46;
    const fbR = ctx.createGain();
    fbR.gain.value = 0.44;

    const panL = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : ctx.createGain();
    const panR = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : ctx.createGain();
    if (panL.pan) panL.pan.value = -0.68;
    if (panR.pan) panR.pan.value = 0.68;

    revSend.connect(dL);
    revSend.connect(dR);
    dL.connect(dampL);
    dR.connect(dampR);
    dampL.connect(fbL);
    dampR.connect(fbR);
    // Cross-couple delays for smooth stereo diffusion without metallic comb rings
    fbL.connect(dR);
    fbR.connect(dL);
    dampL.connect(panL);
    dampR.connect(panR);
    panL.connect(revWet);
    panR.connect(revWet);
    revWet.connect(masterLP);

    ownedNodes.push(revSend, revWet, dL, dR, dampL, dampR, fbL, fbR, panL, panR);
    revWet._fbL = fbL;
    revWet._fbR = fbR;
    revWet._dampL = dampL;
    revWet._dampR = dampR;
  } else {
    revSend.connect(revWet);
    revWet.connect(masterLP);
    ownedNodes.push(revSend, revWet);
  }

  // --- Continuous Adaptive Beds (bounded to 8 persistent oscillators total for iPad headroom) ---
  // 1) Ethereal Dorian/Lydian Pad (3 warm harmonic tones + slow breathing LP)
  const padLP = ctx.createBiquadFilter();
  padLP.type = 'lowpass';
  padLP.frequency.value = 520;
  padLP.Q.value = 0.65;
  const padGain = ctx.createGain();
  padGain.gain.value = 0.04;
  padLP.connect(padGain);
  padGain.connect(dryBus);
  padGain.connect(revSend);

  const padFreqs = [D2, semi(D2, 7), semi(D3, 2)]; // D2, A2, E3 (open dreamy Dorian add9)
  const padOscs = padFreqs.map((f, idx) => {
    const o = ctx.createOscillator();
    if (waves.pad && typeof o.setPeriodicWave === 'function') o.setPeriodicWave(waves.pad);
    else o.type = 'triangle';
    o.frequency.value = f * (1 + (idx - 1) * 0.0012);
    const g = ctx.createGain();
    g.gain.value = [0.42, 0.34, 0.24][idx];
    o.connect(g);
    g.connect(padLP);
    o.start(tInit);
    ownedNodes.push(o, g);
    persistentSources.push(o);
    return o;
  });

  // Sky / Lydian color tone (blooms F#3 / major 3rd + C#4 shimmer when sky > 0)
  const skyOsc = ctx.createOscillator();
  if (waves.pad && typeof skyOsc.setPeriodicWave === 'function') skyOsc.setPeriodicWave(waves.pad);
  else skyOsc.type = 'sine';
  skyOsc.frequency.value = semi(D3, 4); // F#3 pure Lydian brightness
  const skyGain = ctx.createGain();
  skyGain.gain.value = 0;
  skyOsc.connect(skyGain);
  skyGain.connect(padLP);
  skyOsc.start(tInit);
  ownedNodes.push(padLP, padGain, skyOsc, skyGain);
  persistentSources.push(skyOsc);

  // 2) Deep Descent Sub-Drone & Nightmare Micro-Detuned Pulse (3 low oscillators + breathing LFO)
  const subLP = ctx.createBiquadFilter();
  subLP.type = 'lowpass';
  subLP.frequency.value = 135;
  subLP.Q.value = 0.75;
  const subGain = ctx.createGain();
  subGain.gain.value = 0.03;
  subLP.connect(subGain);
  subGain.connect(dryBus);

  const subA = ctx.createOscillator();
  subA.type = 'sine';
  subA.frequency.value = D2 * 0.5; // D1 warm 36.7 Hz foundation
  const subAGain = ctx.createGain();
  subAGain.gain.value = 0.65;
  subA.connect(subAGain);
  subAGain.connect(subLP);

  const subB = ctx.createOscillator();
  if (waves.hollow && typeof subB.setPeriodicWave === 'function') subB.setPeriodicWave(waves.hollow);
  else subB.type = 'triangle';
  subB.frequency.value = D2 + 0.16; // Gently beating D2
  const subBGain = ctx.createGain();
  subBGain.gain.value = 0.35;
  subB.connect(subBGain);
  subBGain.connect(subLP);

  // Nightmare micro-detuned shadow tone (Ab2 tritone / Eb2 minor-2nd tension)
  const dreadOsc = ctx.createOscillator();
  dreadOsc.type = 'sawtooth';
  dreadOsc.frequency.value = semi(D2, 1) - 0.35; // Eb2 micro-detuned
  const dreadLP = ctx.createBiquadFilter();
  dreadLP.type = 'lowpass';
  dreadLP.frequency.value = 160;
  dreadLP.Q.value = 2.4;
  const dreadGain = ctx.createGain();
  dreadGain.gain.value = 0;
  dreadOsc.connect(dreadLP);
  dreadLP.connect(dreadGain);
  dreadGain.connect(dryBus);
  dreadGain.connect(revSend);

  // Slow organic breathing LFO modulating pad/sub filters
  const breathLfo = ctx.createOscillator();
  breathLfo.type = 'sine';
  breathLfo.frequency.value = 0.09;
  const breathDepth = ctx.createGain();
  breathDepth.gain.value = 34;
  breathLfo.connect(breathDepth);
  breathDepth.connect(padLP.frequency);

  subA.start(tInit);
  subB.start(tInit);
  dreadOsc.start(tInit);
  breathLfo.start(tInit);
  ownedNodes.push(subLP, subGain, subA, subAGain, subB, subBGain, dreadOsc, dreadLP, dreadGain, breathLfo, breathDepth);
  persistentSources.push(subA, subB, dreadOsc, breathLfo);

  // --- Mood State & Voice Pool ---
  const mood = { ...defaultMood };

  function currentTheme() {
    if (mood.boss > 0.12) return 'boss';
    if (mood.sky > 0.35) return 'sky';
    if (mood.nightmare > 0.35 || mood.dark > 0.55) return 'nightmare';
    if (mood.depth > 0.45 || mood.lava > 0.35 || mood.lit < 0.25) return 'deep';
    return 'dream';
  }

  function scheduleTimeout(fn, ms) {
    if (disposed || isOffline) return null;
    const id = setTimeout(() => {
      timers.delete(id);
      if (!disposed) fn();
    }, Math.max(20, Math.floor(ms)));
    timers.add(id);
    return id;
  }

  function clearAllTimers() {
    for (const id of timers) clearTimeout(id);
    timers.clear();
  }

  function pruneVoices(now) {
    for (const v of activeVoices) {
      if (v.ended || now > v.endAt + 0.08) v.cleanup();
    }
  }

  function allocateVoice(priority, now, endAt) {
    pruneVoices(now);
    if (activeVoices.size >= maxVoices) {
      let victim = null;
      for (const v of activeVoices) {
        if (v.priority <= priority && (!victim || v.priority < victim.priority || v.startedAt < victim.startedAt)) {
          victim = v;
        }
      }
      if (!victim) return null;
      victim.steal(now);
    }
    const voice = {
      priority,
      startedAt: now,
      endAt,
      ended: false,
      nodes: [],
      sources: [],
      steal(t) {
        if (this.ended) return;
        const stopAt = safeT(t) + 0.008;
        for (const s of this.sources) safeStop(s, stopAt);
        this.cleanup();
      },
      cleanup() {
        if (this.ended) return;
        this.ended = true;
        activeVoices.delete(this);
        for (const s of this.sources) safeStop(s);
        for (const n of this.nodes) safeDisconnect(n);
        this.nodes.length = 0;
        this.sources.length = 0;
      },
      finish() {
        let left = this.sources.length;
        if (!left) { this.cleanup(); return; }
        const onEnd = () => { if (--left <= 0) this.cleanup(); };
        for (const s of this.sources) s.onended = onEnd;
      },
    };
    activeVoices.add(voice);
    return voice;
  }

  function makePan(panVal, voice) {
    if (typeof ctx.createStereoPanner === 'function') {
      const p = ctx.createStereoPanner();
      p.pan.value = clamp(panVal, -0.9, 0.9);
      voice.nodes.push(p);
      return p;
    }
    const g = ctx.createGain();
    g.gain.value = 1;
    voice.nodes.push(g);
    return g;
  }

  function applySafeEnv(param, t0, atk, dec, peak) {
    const a = Math.max(0.004, atk);
    const d = Math.max(0.02, dec);
    const p = clamp(peak, EXP_FLOOR * 2, 1.0);
    param.setValueAtTime(0, t0);
    param.linearRampToValueAtTime(p, t0 + a);
    param.exponentialRampToValueAtTime(EXP_FLOOR, t0 + a + d);
    param.linearRampToValueAtTime(0, t0 + a + d + 0.006);
    return t0 + a + d + 0.01;
  }

  // --- Musical Voice Generators ---

  // 1) Felt Piano Note (Dream & Sky voicings + Stingers)
  function playFeltNote(t0, freq, vel, dec = 2.6, panVal = 0, priority = 2) {
    const voice = allocateVoice(priority, t0, t0 + dec + 0.15);
    if (!voice) return false;
    const f = safeF(freq);

    const osc = ctx.createOscillator();
    if (waves.felt && typeof osc.setPeriodicWave === 'function') osc.setPeriodicWave(waves.felt);
    else osc.type = 'triangle';
    osc.frequency.setValueAtTime(f, t0);

    // Subtle warm unison string for rich piano body
    const osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(f * 2.0012, t0);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    const cutStart = safeF(Math.min(2800, f * (2.6 + mood.sky * 1.4)));
    lp.frequency.setValueAtTime(cutStart, t0);
    lp.frequency.exponentialRampToValueAtTime(safeF(Math.max(260, f * 1.25)), t0 + Math.min(dec, 1.8));
    lp.Q.value = 0.65;

    const g1 = ctx.createGain();
    const g2 = ctx.createGain();
    const end1 = applySafeEnv(g1.gain, t0, 0.014, dec, vel * 0.24);
    const end2 = applySafeEnv(g2.gain, t0, 0.010, dec * 0.48, vel * 0.055);

    // Soft felt hammer puff
    const hammer = ctx.createBufferSource();
    hammer.buffer = pinkBuf;
    hammer.loop = true;
    const hbp = ctx.createBiquadFilter();
    hbp.type = 'bandpass';
    hbp.frequency.setValueAtTime(safeF(720 + f * 0.5), t0);
    hbp.Q.value = 1.8;
    const hg = ctx.createGain();
    const hEnd = applySafeEnv(hg.gain, t0, 0.004, 0.032, vel * 0.045);

    const pan = makePan(panVal, voice);
    const sendG = ctx.createGain();
    sendG.gain.value = 0.58 + mood.sky * 0.25 + mood.roomSize * 0.15;

    osc.connect(g1); g1.connect(lp);
    osc2.connect(g2); g2.connect(lp);
    hammer.connect(hbp); hbp.connect(hg); hg.connect(lp);
    lp.connect(pan);
    pan.connect(dryBus);
    pan.connect(sendG);
    sendG.connect(revSend);

    const endAt = Math.max(end1, end2, hEnd);
    osc.start(t0);
    osc2.start(t0);
    hammer.start(t0, rng() * 1.8);
    osc.stop(endAt + 0.02);
    osc2.stop(endAt + 0.02);
    hammer.stop(hEnd + 0.02);

    voice.endAt = endAt + 0.03;
    voice.nodes.push(osc, osc2, lp, g1, g2, hammer, hbp, hg, sendG);
    voice.sources.push(osc, osc2, hammer);
    voice.finish();
    return true;
  }

  // 2) Crystalline Harmonic Chime (Dream & Sky shimmer)
  function playCrystalChime(t0, freq, vel, dec = 2.4, panVal = 0, priority = 1) {
    const voice = allocateVoice(priority, t0, t0 + dec + 0.15);
    if (!voice) return false;
    const f = safeF(freq);

    const o1 = ctx.createOscillator();
    o1.type = 'sine';
    o1.frequency.setValueAtTime(f, t0);

    const o2 = ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.setValueAtTime(safeF(f * 2.004), t0);

    const g1 = ctx.createGain();
    const g2 = ctx.createGain();
    const e1 = applySafeEnv(g1.gain, t0, 0.008, dec, vel * 0.13);
    const e2 = applySafeEnv(g2.gain, t0 + 0.01, 0.012, dec * 0.65, vel * 0.048);

    const pan = makePan(panVal, voice);
    const sendG = ctx.createGain();
    sendG.gain.value = 0.78;

    o1.connect(g1); g1.connect(pan);
    o2.connect(g2); g2.connect(pan);
    pan.connect(dryBus);
    pan.connect(sendG);
    sendG.connect(revSend);

    const endAt = Math.max(e1, e2);
    o1.start(t0);
    o2.start(t0);
    o1.stop(endAt + 0.02);
    o2.stop(endAt + 0.02);

    voice.endAt = endAt + 0.03;
    voice.nodes.push(o1, o2, g1, g2, sendG);
    voice.sources.push(o1, o2);
    voice.finish();
    return true;
  }

  // 3) Deep Descent Bowed Metallic Resonance / Distant Pool Harmonic
  function playBowedMetal(t0, freq, vel, dur = 5.4, panVal = 0, priority = 1) {
    const voice = allocateVoice(priority, t0, t0 + dur + 0.2);
    if (!voice) return false;
    const f = safeF(freq);

    const o1 = ctx.createOscillator();
    if (waves.bow && typeof o1.setPeriodicWave === 'function') o1.setPeriodicWave(waves.bow);
    else o1.type = 'sawtooth';
    o1.frequency.setValueAtTime(f, t0);
    o1.frequency.linearRampToValueAtTime(safeF(f * (0.992 + rng() * 0.016)), t0 + dur);

    const o2 = ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.setValueAtTime(safeF(f * (mood.dark > 0.4 ? 1.414 : 2.72)), t0);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(safeF(240), t0);
    lp.frequency.exponentialRampToValueAtTime(safeF(960), t0 + dur * 0.42);
    lp.frequency.exponentialRampToValueAtTime(safeF(220), t0 + dur);
    lp.Q.value = 1.6;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(clamp(vel * 0.16, EXP_FLOOR, 0.35), t0 + dur * 0.38);
    g.gain.exponentialRampToValueAtTime(EXP_FLOOR, t0 + dur);
    g.gain.linearRampToValueAtTime(0, t0 + dur + 0.015);

    const g2 = ctx.createGain();
    g2.gain.value = 0.28;

    const pan = makePan(panVal, voice);
    const sendG = ctx.createGain();
    sendG.gain.value = 0.72;

    o1.connect(lp);
    o2.connect(g2); g2.connect(lp);
    lp.connect(g);
    g.connect(pan);
    pan.connect(dryBus);
    pan.connect(sendG);
    sendG.connect(revSend);

    const endAt = t0 + dur + 0.03;
    o1.start(t0);
    o2.start(t0);
    o1.stop(endAt);
    o2.stop(endAt);

    voice.endAt = endAt;
    voice.nodes.push(o1, o2, lp, g, g2, sendG);
    voice.sources.push(o1, o2);
    voice.finish();
    return true;
  }

  // 4) Nightmare Low Cello / Reese Swell & Eerie Glass Harmonics
  function playReeseSwell(t0, freq, vel, dur = 4.2, panVal = 0, priority = 2) {
    const voice = allocateVoice(priority, t0, t0 + dur + 0.2);
    if (!voice) return false;
    const f = safeF(freq);

    const o1 = ctx.createOscillator();
    const o2 = ctx.createOscillator();
    if (waves.bow && typeof o1.setPeriodicWave === 'function') {
      o1.setPeriodicWave(waves.bow);
      o2.setPeriodicWave(waves.bow);
    } else {
      o1.type = 'sawtooth';
      o2.type = 'sawtooth';
    }
    const det = 1 + 0.0085 + mood.boss * 0.005;
    o1.frequency.setValueAtTime(f, t0);
    o2.frequency.setValueAtTime(safeF(f * det), t0);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 2.6;
    lp.frequency.setValueAtTime(safeF(110), t0);
    lp.frequency.exponentialRampToValueAtTime(safeF(380 + mood.boss * 640), t0 + dur * 0.45);
    lp.frequency.exponentialRampToValueAtTime(safeF(120), t0 + dur);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(clamp(vel * 0.20, EXP_FLOOR, 0.42), t0 + dur * 0.35);
    g.gain.exponentialRampToValueAtTime(EXP_FLOOR, t0 + dur);
    g.gain.linearRampToValueAtTime(0, t0 + dur + 0.015);

    const pan = makePan(panVal, voice);
    const sendG = ctx.createGain();
    sendG.gain.value = 0.55;

    o1.connect(lp);
    o2.connect(lp);
    lp.connect(g);
    g.connect(pan);
    pan.connect(dryBus);
    pan.connect(sendG);
    sendG.connect(revSend);

    const endAt = t0 + dur + 0.03;
    o1.start(t0);
    o2.start(t0);
    o1.stop(endAt);
    o2.stop(endAt);

    voice.endAt = endAt;
    voice.nodes.push(o1, o2, lp, g, sendG);
    voice.sources.push(o1, o2);
    voice.finish();
    return true;
  }

  function playGlassHarmonic(t0, freq, vel, dur = 3.2, panVal = 0, priority = 1) {
    const voice = allocateVoice(priority, t0, t0 + dur + 0.15);
    if (!voice) return false;
    const f = safeF(freq);

    const o1 = ctx.createOscillator();
    o1.type = 'sine';
    o1.frequency.setValueAtTime(f, t0);
    o1.frequency.linearRampToValueAtTime(safeF(f * 0.996), t0 + dur);

    const o2 = ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.setValueAtTime(safeF(f + 1.8), t0);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(clamp(vel * 0.085, EXP_FLOOR, 0.18), t0 + dur * 0.36);
    g.gain.exponentialRampToValueAtTime(EXP_FLOOR, t0 + dur);
    g.gain.linearRampToValueAtTime(0, t0 + dur + 0.01);

    const pan = makePan(panVal, voice);
    const sendG = ctx.createGain();
    sendG.gain.value = 0.85;

    o1.connect(g);
    o2.connect(g);
    g.connect(pan);
    pan.connect(dryBus);
    pan.connect(sendG);
    sendG.connect(revSend);

    const endAt = t0 + dur + 0.02;
    o1.start(t0);
    o2.start(t0);
    o1.stop(endAt);
    o2.stop(endAt);

    voice.endAt = endAt;
    voice.nodes.push(o1, o2, g, sendG);
    voice.sources.push(o1, o2);
    voice.finish();
    return true;
  }

  // 5) Boss Encounter & Rage Instruments (Sub-Kick, Driving Bass Ostinato, Industrial Metallic Hit)
  function playBossKick(t0, vel) {
    const voice = allocateVoice(3, t0, t0 + 0.34);
    if (!voice) return false;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(safeF(112), t0);
    osc.frequency.exponentialRampToValueAtTime(safeF(36), t0 + 0.095);

    const g = ctx.createGain();
    const endAt = applySafeEnv(g.gain, t0, 0.004, 0.26, vel * 0.42);

    osc.connect(g);
    g.connect(dryBus);
    osc.start(t0);
    osc.stop(endAt + 0.02);

    voice.endAt = endAt + 0.02;
    voice.nodes.push(osc, g);
    voice.sources.push(osc);
    voice.finish();
    return true;
  }

  function playBossBassStep(t0, freq, vel, dur, rage) {
    const voice = allocateVoice(2, t0, t0 + dur + 0.08);
    if (!voice) return false;
    const f = safeF(freq);

    const o1 = ctx.createOscillator();
    const o2 = ctx.createOscillator();
    o1.type = 'sawtooth';
    o2.type = 'sawtooth';
    o1.frequency.setValueAtTime(f, t0);
    o2.frequency.setValueAtTime(safeF(f * (1.006 + rage * 0.006)), t0);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 2.8 + rage * 2.2;
    lp.frequency.setValueAtTime(safeF(320 + rage * 920), t0);
    lp.frequency.exponentialRampToValueAtTime(safeF(130 + rage * 180), t0 + Math.max(0.04, dur));

    const g = ctx.createGain();
    const endAt = applySafeEnv(g.gain, t0, 0.005, dur, vel * 0.24);

    o1.connect(lp);
    o2.connect(lp);
    lp.connect(g);
    g.connect(dryBus);

    o1.start(t0);
    o2.start(t0);
    o1.stop(endAt + 0.015);
    o2.stop(endAt + 0.015);

    voice.endAt = endAt + 0.02;
    voice.nodes.push(o1, o2, lp, g);
    voice.sources.push(o1, o2);
    voice.finish();
    return true;
  }

  function playIndustrialMetal(t0, vel, accent = false) {
    const voice = allocateVoice(2, t0, t0 + 0.28);
    if (!voice) return false;

    const src = ctx.createBufferSource();
    src.buffer = pinkBuf;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(safeF(accent ? 1480 : 2400), t0);
    bp.Q.value = accent ? 3.2 : 4.5;
    const ng = ctx.createGain();
    const nEnd = applySafeEnv(ng.gain, t0, 0.003, accent ? 0.16 : 0.065, vel * (accent ? 0.22 : 0.12));

    const pan = makePan((rng() - 0.5) * 0.7, voice);
    src.connect(bp); bp.connect(ng); ng.connect(pan);
    pan.connect(dryBus);
    pan.connect(revSend);

    let endAt = nEnd;
    voice.nodes.push(src, bp, ng);
    voice.sources.push(src);

    if (accent) {
      // Metallic FM anvil overtone on accented beats
      const car = ctx.createOscillator();
      const mod = ctx.createOscillator();
      const modG = ctx.createGain();
      const cg = ctx.createGain();
      const f = safeF(310 + rng() * 80);
      car.frequency.setValueAtTime(f, t0);
      mod.frequency.setValueAtTime(safeF(f * 2.73), t0);
      modG.gain.setValueAtTime(f * 1.6, t0);
      modG.gain.exponentialRampToValueAtTime(1, t0 + 0.09);
      const cEnd = applySafeEnv(cg.gain, t0, 0.003, 0.22, vel * 0.14);
      mod.connect(modG); modG.connect(car.frequency);
      car.connect(cg); cg.connect(pan);
      car.start(t0); mod.start(t0);
      car.stop(cEnd + 0.015); mod.stop(cEnd + 0.015);
      voice.nodes.push(car, mod, modG, cg);
      voice.sources.push(car, mod);
      if (cEnd > endAt) endAt = cEnd;
    }

    src.start(t0, rng() * 1.6);
    src.stop(nEnd + 0.015);
    voice.endAt = endAt + 0.02;
    voice.finish();
    return true;
  }

  // --- Key-Coherent Musical Stingers ---
  function triggerStinger(kind = 'discovery', opts = {}) {
    if (disposed || paused || (ctx.state && ctx.state !== 'running')) return false;
    const t0 = nowOf(ctx) + 0.02;
    const v = clamp(opts.volume ?? 0.9, 0.05, 1);

    if (kind === 'victory' || kind === 'won') {
      // Soaring D Lydian cathedral chord bloom (D3, A3, E4, F#4, A4, D5)
      const notes = [D3, semi(D3, 7), semi(D3, 14), semi(D3, 16), semi(D3, 19), semi(D3, 24)];
      notes.forEach((f, i) => {
        playFeltNote(t0 + i * 0.095, f, v * (0.95 - i * 0.06), 3.6, (i - 2.5) * 0.18, 4);
      });
      playCrystalChime(t0 + 0.34, semi(D4, 16), v * 0.85, 3.2, 0.42, 4);
      playCrystalChime(t0 + 0.52, semi(D4, 19), v * 0.78, 3.4, -0.38, 4);
      return true;
    }

    if (kind === 'level_unlock' || kind === 'lvl') {
      // Ascending Dorian fifth & ninth unlock motif
      const seq = [D4, semi(D4, 7), semi(D4, 14), semi(D4, 16)];
      seq.forEach((f, i) => {
        playFeltNote(t0 + i * 0.11, f * 0.5, v * 0.8, 2.5, (i - 1.5) * 0.22, 4);
        playCrystalChime(t0 + i * 0.11 + 0.02, f, v * 0.75, 2.2, -(i - 1.5) * 0.22, 4);
      });
      return true;
    }

    if (kind === 'boss_intro' || kind === 'boss_phase') {
      // Ominous Phrygian brass/reese stab + seismic sub-kick
      playBossKick(t0, v);
      playReeseSwell(t0, D2, v * 0.95, 2.6, -0.25, 4);
      playReeseSwell(t0 + 0.02, semi(D2, 1), v * 0.78, 2.4, 0.28, 4);
      playIndustrialMetal(t0, v, true);
      return true;
    }

    // Default: 'discovery' / 'relic' — intimate Dorian harmonic bell + felt piano motif
    const motif = [semi(D3, 7), semi(D4, 2), semi(D4, 4), semi(D4, 9)];
    motif.forEach((f, i) => {
      playFeltNote(t0 + i * 0.13, f, v * 0.78, 2.4, (i - 1.5) * 0.24, 4);
    });
    playCrystalChime(t0 + 0.28, semi(D4, 14), v * 0.68, 2.6, 0.3, 4);
    return true;
  }

  // --- Adaptive Parameter & Scheduler Engine ---
  let phraseTimer = null;
  let bossTimer = null;
  let bossStep = 0;
  let dreamPhraseIdx = 0;

  const DREAM_VOICINGS = [
    [0, 7, 14],      // D add9 open
    [5, 12, 16],     // G maj7 / Dorian IV
    [3, 10, 14],     // F maj7 / Dorian III
    [9, 14, 19],     // B min7 / A5 suspension
  ];
  const SKY_VOICINGS = [
    [0, 7, 16, 18],  // D Lydian (#11)
    [4, 11, 14, 19], // F# min / D maj9
    [7, 14, 18, 23], // A maj9 luminous
    [2, 9, 16, 19],  // E9 open sky
  ];
  const BOSS_BASS_STEPS = [0, 0, 1, 0, 7, 0, 6, 3, 0, 0, 1, 0, 8, 7, 5, 1];

  function applyMood(t, rampDur = 1.6) {
    const lit = mood.lit;
    const dark = mood.dark;
    const sky = mood.sky;
    const boss = mood.boss;
    const nightmare = Math.max(mood.nightmare, dark * 0.75);
    const room = mood.roomSize;
    const deep = Math.max(mood.depth, mood.lava * 0.8, (1 - lit) * 0.55);

    const theme = currentTheme();
    const dreamWeight = clamp((1 - boss * 0.92) * (1 - nightmare * 0.85) * (0.45 + lit * 0.55 + sky * 0.4));

    // Master tonal ceiling opens with sky & boss rage, darkens in nightmare
    const masterCut = safeF(2400 + sky * 3200 + boss * 2800 - nightmare * 900);
    rampParam(masterLP.frequency, masterCut, t, rampDur);

    // Reverb hall size & feedback scale smoothly with roomSize & sky
    const hallSpace = clamp(room * 0.6 + sky * 0.55 - boss * 0.35, 0.12, 1);
    rampParam(revSend.gain, 0.28 + hallSpace * 0.42, t, rampDur);
    if (revWet._fbL && revWet._fbR) {
      const fb = clamp(0.28 + hallSpace * 0.34, 0.2, 0.64);
      rampParam(revWet._fbL.gain, fb, t, rampDur);
      rampParam(revWet._fbR.gain, fb * 0.96, t, rampDur);
      const dampCut = safeF(1600 + sky * 2400 - nightmare * 700);
      rampParam(revWet._dampL.frequency, dampCut, t, rampDur);
      rampParam(revWet._dampR.frequency, dampCut * 0.88, t, rampDur);
    }

    // Ethereal Dorian/Lydian Pad
    const padCut = safeF(320 + lit * 420 + sky * 1100 + room * 260 - nightmare * 180);
    const padLevel = clamp((0.032 + dreamWeight * 0.085 + sky * 0.095) * (1 - boss * 0.68), 0, 0.22);
    rampParam(padLP.frequency, padCut, t, rampDur);
    rampParam(padGain.gain, padLevel, t, rampDur);

    // Lydian F#3 sky bloom
    rampParam(skyGain.gain, clamp(sky * 0.38 * (1 - boss * 0.85), 0, 0.4), t, rampDur * 1.4);

    // Deep descent warm sub-drone
    const subLevel = clamp((0.024 + deep * 0.075 + boss * 0.065 + nightmare * 0.045) * (1 - sky * 0.55), 0, 0.18);
    const subCut = safeF(105 + deep * 65 + boss * 80 + mood.lava * 45);
    rampParam(subGain.gain, subLevel, t, rampDur);
    rampParam(subLP.frequency, subCut, t, rampDur);
    // Subtle pitch detune in deep/nightmare/boss
    rampParam(subB.frequency, safeF(D2 + 0.14 + nightmare * 0.55 + boss * 0.42), t, rampDur);

    // Nightmare micro-detuned pulse & dark shadow oscillator
    const dreadLevel = clamp((nightmare * 0.075 + boss * 0.045) * (1 - sky * 0.9), 0, 0.12);
    rampParam(dreadGain.gain, dreadLevel, t, rampDur);
    rampParam(dreadLP.frequency, safeF(130 + nightmare * 210 + boss * 260), t, rampDur);
    rampParam(breathLfo.frequency, theme === 'nightmare' ? 0.26 : theme === 'boss' ? 0.45 : 0.09, t, rampDur);

    // Start/stop boss rhythm engine smoothly when boss tension crosses threshold
    if (boss > 0.08 && !bossTimer && !isOffline && !paused) {
      scheduleBossTick(true);
    } else if (boss <= 0.08 && bossTimer) {
      clearTimeout(bossTimer);
      timers.delete(bossTimer);
      bossTimer = null;
    }
  }

  function runAmbientPhrase() {
    if (disposed || paused || (ctx.state && ctx.state !== 'running')) return;
    const t0 = nowOf(ctx) + 0.04;
    const theme = currentTheme();

    if (theme === 'boss') {
      // Boss brass/reese swell rides over the beat
      const rage = clamp(Math.max(mood.boss, mood.bossRage));
      const root = rng() < 0.7 ? D2 : semi(D2, 1);
      playReeseSwell(t0, root, 0.55 + rage * 0.4, 3.4, (rng() - 0.5) * 0.5, 2);
      return;
    }

    if (theme === 'nightmare') {
      // Ominous low cello/reese swell + eerie sparse high glass harmonics
      const root = rng() < 0.55 ? D2 : semi(D2, rng() < 0.5 ? 1 : 6);
      playReeseSwell(t0, root, 0.52 + mood.nightmare * 0.35, 4.6, (rng() - 0.5) * 0.65, 2);
      if (rng() < 0.72) {
        const glassSemis = [14, 15, 20, 22, 25]; // E5, F5, Bb5, C6, Eb6 eerie glass harmonics
        const gs = glassSemis[Math.floor(rng() * glassSemis.length)];
        playGlassHarmonic(t0 + 0.8 + rng() * 1.2, semi(D4, gs), 0.5 + mood.nightmare * 0.35, 3.4, (rng() - 0.5) * 1.2, 1);
      }
      return;
    }

    if (theme === 'deep') {
      // Bowed metallic resonance + distant pool harmonic fifth
      const deepNotes = [D2, semi(D2, 3), semi(D2, 5), semi(D2, 7)];
      const f0 = deepNotes[Math.floor(rng() * deepNotes.length)];
      playBowedMetal(t0, f0, 0.55 + mood.depth * 0.3, 5.2, (rng() - 0.5) * 0.8, 2);
      if (rng() < 0.6) {
        playFeltNote(t0 + 1.1, f0 * 2, 0.42, 3.2, (rng() - 0.5) * 0.7, 1);
      }
      return;
    }

    // Dream or Sky mode: luminous felt-piano voicing + crystalline harmonic chimes
    const pool = theme === 'sky' || mood.sky > 0.25 ? SKY_VOICINGS : DREAM_VOICINGS;
    const chord = pool[dreamPhraseIdx % pool.length];
    dreamPhraseIdx++;
    const openness = clamp(0.45 + mood.sky * 0.55 + mood.roomSize * 0.3);

    for (let i = 0; i < chord.length; i++) {
      const f = semi(D3, chord[i]);
      const delay = i * (0.24 + rng() * 0.14);
      const pan = (i / Math.max(1, chord.length - 1) - 0.5) * 0.8;
      playFeltNote(t0 + delay, f, 0.55 + openness * 0.28, 2.8 + openness * 1.2, pan, 2);
    }
    // Crystalline chimes breathe more vividly as roomSize and sky open up
    if (rng() < 0.42 + openness * 0.48) {
      const chimePool = mood.sky > 0.25 ? MUSIC_THEMES.sky.scaleSemis : MUSIC_THEMES.dream.scaleSemis;
      const s = chimePool[Math.floor(rng() * chimePool.length)];
      playCrystalChime(t0 + 0.75 + rng() * 0.9, semi(D4, s), 0.42 + openness * 0.38, 2.5 + openness, (rng() - 0.5) * 1.1, 1);
    }
  }

  function scheduleNextPhrase(isFirst = false) {
    if (disposed || isOffline) return;
    const theme = currentTheme();
    let delayMs;
    if (isFirst) {
      delayMs = 450;
    } else if (theme === 'boss') {
      delayMs = 3600 + rng() * 1400;
    } else if (theme === 'nightmare') {
      delayMs = 4400 + rng() * 2800;
    } else if (theme === 'deep') {
      delayMs = 5200 + rng() * 3200;
    } else {
      delayMs = 3600 + rng() * 2400;
    }

    phraseTimer = scheduleTimeout(() => {
      phraseTimer = null;
      if (disposed) return;
      if (!paused && (!ctx.state || ctx.state === 'running')) {
        runAmbientPhrase();
      }
      scheduleNextPhrase(false);
    }, delayMs);
  }

  function runBossStep() {
    if (disposed || paused || mood.boss <= 0.08 || (ctx.state && ctx.state !== 'running')) return;
    const t0 = nowOf(ctx) + 0.025;
    const rage = clamp(Math.max(mood.boss, mood.bossRage));
    const bpm = MUSIC_THEMES.boss.baseBpm + rage * (MUSIC_THEMES.boss.maxBpm - MUSIC_THEMES.boss.baseBpm);
    const stepDur = 60 / bpm / 4; // 16th-note grid
    const s = bossStep % 16;
    bossStep++;

    // Driving dark rhythmic bass ostinato
    const semiOff = BOSS_BASS_STEPS[s];
    const playBass = (s % 2 === 0) || (rage > 0.42 && (s === 3 || s === 7 || s === 11 || s === 15));
    if (playBass) {
      playBossBassStep(t0, semi(D2, semiOff), 0.52 + rage * 0.42, stepDur * (s % 4 === 0 ? 1.7 : 1.15), rage);
    }

    // Seismic sub-kick (4-on-floor + rage double kicks)
    if (s === 0 || s === 8 || (rage > 0.35 && s === 12) || (rage > 0.68 && (s === 6 || s === 14))) {
      playBossKick(t0, 0.55 + rage * 0.42);
    }

    // Metallic industrial percussion & anvil accents
    if (s === 4 || s === 12) {
      playIndustrialMetal(t0, 0.45 + rage * 0.48, true);
    } else if (rage > 0.25 && s % 2 === 1) {
      playIndustrialMetal(t0, 0.28 + rage * 0.34, false);
    }

    // Harmonic brass/reese swell on bar 1
    if (s === 0 && (bossStep % 32 === 1)) {
      playReeseSwell(t0, semi(D2, rage > 0.6 ? 1 : 7), 0.48 + rage * 0.38, stepDur * 14, (rng() - 0.5) * 0.5, 2);
    }
  }

  function scheduleBossTick(immediate = false) {
    if (disposed || isOffline || mood.boss <= 0.08) return;
    const rage = clamp(Math.max(mood.boss, mood.bossRage));
    const bpm = MUSIC_THEMES.boss.baseBpm + rage * (MUSIC_THEMES.boss.maxBpm - MUSIC_THEMES.boss.baseBpm);
    const stepMs = (60 / bpm / 4) * 1000;

    bossTimer = scheduleTimeout(() => {
      bossTimer = null;
      if (disposed || mood.boss <= 0.08) return;
      if (!paused && (!ctx.state || ctx.state === 'running')) {
        runBossStep();
      }
      scheduleBossTick(false);
    }, immediate ? 40 : stepMs);
  }

  // --- Public Control Methods ---
  function updateOutputGain(dur = 0.08) {
    if (disposed) return;
    const target = muted || paused ? 0 : masterVolume;
    rampParam(masterGain.gain, target, nowOf(ctx), dur);
  }

  function setMood(nextMood) {
    if (disposed || !nextMood || typeof nextMood !== 'object') return;
    const setField = (k) => {
      if (nextMood[k] !== undefined) {
        mood[k] = clamp(typeof nextMood[k] === 'boolean' ? (nextMood[k] ? 1 : 0) : nextMood[k], 0, 1);
      }
    };
    setField('lit');
    setField('dark');
    setField('ice');
    setField('lava');
    setField('boss');
    setField('sky');
    setField('dream');
    setField('nightmare');
    setField('roomSize');
    setField('depth');
    setField('bossRage');
    if (nextMood.big !== undefined && nextMood.roomSize === undefined) {
      mood.roomSize = clamp(nextMood.big, 0, 1);
    }
    applyMood(nowOf(ctx), 1.4);
  }

  function setMuted(flag) {
    muted = !!flag;
    updateOutputGain(0.06);
  }

  function setVolume(v) {
    masterVolume = clamp(v, 0, 1.2);
    updateOutputGain(0.08);
  }

  function pause() {
    if (disposed || paused) return;
    paused = true;
    updateOutputGain(0.08);
  }

  function resume() {
    if (disposed) return;
    paused = false;
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      ctx.resume().catch(() => {});
    }
    updateOutputGain(0.12);
    if (mood.boss > 0.08 && !bossTimer && !isOffline) {
      scheduleBossTick(true);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearAllTimers();
    phraseTimer = null;
    bossTimer = null;

    const t = nowOf(ctx);
    rampParam(masterGain.gain, 0, t, 0.04);

    for (const v of [...activeVoices]) v.cleanup();
    activeVoices.clear();
    for (const s of persistentSources) safeStop(s);
    for (const n of ownedNodes) safeDisconnect(n);
    persistentSources.length = 0;
    ownedNodes.length = 0;
  }

  // Initialize continuous beds and phrase scheduler
  applyMood(tInit, 1.0);
  if (isOffline) {
    // Deterministic offline rendering preview (runs one immediate musical phrase)
    runAmbientPhrase();
  } else {
    scheduleNextPhrase(true);
  }

  return {
    setMood,
    set: setMood, // Backward-compatible alias for the-dungeon makeMusic().set()
    triggerStinger,
    setMuted,
    setVolume,
    pause,
    resume,
    stop: dispose, // Backward-compatible alias for the-dungeon makeMusic().stop()
    dispose,
    // Expose single-step hooks for deterministic headless/offline tests without needing real timers
    _tickPhrase: runAmbientPhrase,
    _tickBoss: runBossStep,
    getState() {
      pruneVoices(nowOf(ctx));
      return {
        theme: currentTheme(),
        mood: { ...mood },
        activeVoices: activeVoices.size,
        muted,
        paused,
        disposed,
      };
    },
  };
}

/**
 * Create a VERY RARE Diegetic 3D In-World Ceiling PA Speaker / Hallway Intercom Music Engine
 * (harmony-audio@0.7.0 — Pure Blood 0.0.26 WASM orchestral/organ/bell voice kernel).
 *
 * ZERO continuous non-diegetic background music EVER! Pure chamber ambience dominates 90%+ of gameplay.
 * Only when entering a rare room (~8-12% probability, strictly gated by a 210-360s silence cooldown)
 * does a brief 25-55s haunting distant music.ce-net.com phrase play from a real 3D world coordinate:
 *   Blood WASM Orchestral/Organ/Bell Buffer -> 380-3400 Hz PA Horn Bandpass + 1.35 kHz Nasal Horn Peak
 *   -> Asymmetric Transformer Saturation -> Concrete Wall Occlusion -> 3D PannerNode
 *   -> VERY HIGH Reverb Send (0.85-0.94 wet into ray-traced PBR Convolver / <= 0.18 dry).
 *
 * @param {BaseAudioContext} ctx Web Audio context
 * @param {AudioNode} reverbSend Room ray-traced PBR convolver wet send node
 * @param {object} [options]
 */
export function createDiegeticSpeakerMusic(ctx, reverbSend = null, options = {}) {
  const rng = createRng(options.seed ?? null);
  const roomProbability = clamp(
    options.roomProbability ?? DIEGETIC_SPEAKER_DEFAULTS.roomProbability,
    0.0,
    1.0
  );
  const minCooldownSec = Math.max(0, Number(options.minCooldownSec ?? DIEGETIC_SPEAKER_DEFAULTS.minCooldownSec));
  const maxCooldownSec = Math.max(minCooldownSec, Number(options.maxCooldownSec ?? DIEGETIC_SPEAKER_DEFAULTS.maxCooldownSec));
  const minDurationSec = clamp(Number(options.minDurationSec ?? DIEGETIC_SPEAKER_DEFAULTS.minDurationSec), 5, 90);
  const maxDurationSec = clamp(Number(options.maxDurationSec ?? DIEGETIC_SPEAKER_DEFAULTS.maxDurationSec), minDurationSec, 120);
  const baseWetSend = clamp(
    Number(options.wetSend ?? DIEGETIC_SPEAKER_DEFAULTS.wetSendDefault),
    DIEGETIC_SPEAKER_DEFAULTS.wetSendMin,
    DIEGETIC_SPEAKER_DEFAULTS.wetSendMax
  );
  const baseDrySend = clamp(
    Number(options.drySend ?? DIEGETIC_SPEAKER_DEFAULTS.drySendDefault),
    0.02,
    DIEGETIC_SPEAKER_DEFAULTS.drySendMax
  );
  const maxDist = clamp(Number(options.maxDistance ?? 54), 12, 160);
  const refDist = clamp(Number(options.refDistance ?? 3.5), 1, 16);

  let disposed = false;
  let muted = false;
  let paused = false;
  let masterVolume = clamp(options.volume ?? 0.85, 0, 1.2);
  let active = false;
  let speakerPos = null;
  let activeRoomId = null;
  let startedAt = -1;
  let endsAt = -1;
  let cooldownUntil = Number(options.initialCooldownSec ?? 0);
  let transmissionsCount = 0;
  let roomRollsCount = 0;
  let lastPhraseKind = 0;
  let lastUsedBloodWasm = false;
  let currentWetSend = baseWetSend;
  let currentDrySend = baseDrySend;
  let currentDistanceM = 0;
  let currentOcclusion = computeOcclusion({});
  let currentMood = { dark: 0, nightmare: 0, sky: 0, depth: 0, boss: 0, lit: 0.7 };
  let activeSource = null;
  let fallbackOscs = [];
  let stopTimer = null;

  const visitedRooms = new Set();

  if (!ctx) {
    return {
      mode: 'diegetic-pa-speaker',
      onRoomEnter: () => ({ spawned: false, reason: 'no-ctx' }),
      triggerSpeaker: () => ({ spawned: false, reason: 'no-ctx' }),
      updateListener: () => null,
      tick: () => false,
      setMood(m) { if (m && typeof m === 'object') currentMood = { ...currentMood, ...m }; },
      set(m) { if (m && typeof m === 'object') currentMood = { ...currentMood, ...m }; },
      triggerStinger: () => false,
      setMuted(v) { muted = !!v; },
      setVolume(v) { masterVolume = clamp(v, 0, 1.2); },
      pause() { paused = true; },
      resume() { paused = false; },
      stop() { disposed = true; active = false; },
      dispose() { disposed = true; active = false; },
      getState: () => ({
        mode: 'diegetic-pa-speaker',
        nonDiegeticActive: false,
        active: false,
        activeVoices: 0,
        speakerPos: null,
        wetSend: currentWetSend,
        drySend: currentDrySend,
        roomProbability,
        minCooldownSec,
        maxCooldownSec,
        minDurationSec,
        maxDurationSec,
        muted,
        paused,
        disposed,
      }),
    };
  }

  const wetDest = reverbSend || ctx.destination;
  const dryDest = options.dryOut || wetDest;
  const sr = clamp(Number(ctx.sampleRate) || 44100, 12000, 96000);
  const nyq = Math.min(18000, sr * 0.44);
  const ownedNodes = [];

  // 1) PA Ceiling Speaker Horn Bandpass Chain (380-3400 Hz + 1.35 kHz nasal throat peak + mild transformer saturation)
  const srcBus = ctx.createGain();
  srcBus.gain.value = 1;

  const paHighpass = ctx.createBiquadFilter();
  paHighpass.type = 'highpass';
  paHighpass.frequency.value = DIEGETIC_SPEAKER_DEFAULTS.hornHighpassHz;
  paHighpass.Q.value = 0.85;

  const paLowpass = ctx.createBiquadFilter();
  paLowpass.type = 'lowpass';
  paLowpass.frequency.value = Math.min(nyq, DIEGETIC_SPEAKER_DEFAULTS.hornLowpassHz);
  paLowpass.Q.value = 0.90;

  const paResonance = ctx.createBiquadFilter();
  paResonance.type = 'peaking';
  paResonance.frequency.value = Math.min(nyq, DIEGETIC_SPEAKER_DEFAULTS.hornResonanceHz);
  paResonance.Q.value = 2.3;
  paResonance.gain.value = DIEGETIC_SPEAKER_DEFAULTS.hornResonanceDb;

  const paSat = ctx.createWaveShaper();
  const satCurve = new Float32Array(513);
  for (let i = 0; i < 513; i++) {
    const x = (i / 512) * 2 - 1;
    satCurve[i] = clamp((Math.tanh((x + 0.05) * 1.65) - Math.tanh(0.05 * 1.65)) / Math.tanh(1.7), -1, 1);
  }
  paSat.curve = satCurve;
  paSat.oversample = 'none';

  // 2) Dynamic Concrete Wall Transmission Occlusion Stage
  const occLowpass = ctx.createBiquadFilter();
  occLowpass.type = 'lowpass';
  occLowpass.frequency.value = Math.min(nyq, 3400);
  occLowpass.Q.value = 0.85;

  const occLowShelf = ctx.createBiquadFilter();
  occLowShelf.type = 'lowshelf';
  occLowShelf.frequency.value = 220;
  occLowShelf.gain.value = 0;

  const occGain = ctx.createGain();
  occGain.gain.value = 1;

  // 3) 3D World-Positioned PannerNode (with graceful StereoPanner + distance gain fallback)
  const has3dPanner = typeof ctx.createPanner === 'function';
  const panner = has3dPanner
    ? ctx.createPanner()
    : (typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : ctx.createGain());
  if (has3dPanner) {
    try {
      panner.panningModel = options.compact ? 'equalpower' : 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = refDist;
      panner.maxDistance = maxDist;
      panner.rolloffFactor = 1.35;
    } catch {}
  }

  const distanceGain = ctx.createGain();
  distanceGain.gain.value = 1;

  const masterSpeakerGain = ctx.createGain();
  masterSpeakerGain.gain.value = 0;

  // 4) VERY HIGH Reverb Send Split (0.85-0.94 wet / <= 0.18 dry — dissolves into distant hall reverb!)
  const wetSendGain = ctx.createGain();
  wetSendGain.gain.value = baseWetSend;

  const drySendGain = ctx.createGain();
  drySendGain.gain.value = baseDrySend;

  srcBus.connect(paHighpass);
  paHighpass.connect(paLowpass);
  paLowpass.connect(paResonance);
  paResonance.connect(paSat);
  paSat.connect(occLowpass);
  occLowpass.connect(occLowShelf);
  occLowShelf.connect(occGain);
  occGain.connect(panner);
  panner.connect(distanceGain);
  distanceGain.connect(masterSpeakerGain);

  masterSpeakerGain.connect(wetSendGain);
  wetSendGain.connect(wetDest);

  masterSpeakerGain.connect(drySendGain);
  drySendGain.connect(dryDest);

  ownedNodes.push(
    srcBus, paHighpass, paLowpass, paResonance, paSat,
    occLowpass, occLowShelf, occGain, panner, distanceGain,
    masterSpeakerGain, wetSendGain, drySendGain
  );

  function setPannerPosition(pos, t) {
    if (!has3dPanner || !Array.isArray(pos) || pos.length < 3) return;
    const x = Number(pos[0]) || 0;
    const y = Number(pos[1]) || 0;
    const z = Number(pos[2]) || 0;
    try {
      if (panner.positionX && panner.positionX.setValueAtTime) {
        panner.positionX.setValueAtTime(x, t);
        panner.positionY.setValueAtTime(y, t);
        panner.positionZ.setValueAtTime(z, t);
      } else if (typeof panner.setPosition === 'function') {
        panner.setPosition(x, y, z);
      }
    } catch {}
  }

  function stopActiveTransmission(startCooldown = true) {
    if (stopTimer) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
    const t = nowOf(ctx);
    rampParam(masterSpeakerGain.gain, 0, t, 0.25);
    if (activeSource) {
      safeStop(activeSource, t + 0.05);
      safeDisconnect(activeSource);
      activeSource = null;
    }
    for (const o of fallbackOscs) {
      safeStop(o, t + 0.05);
      safeDisconnect(o);
    }
    fallbackOscs.length = 0;
    if (active && startCooldown) {
      const cd = minCooldownSec + rng() * (maxCooldownSec - minCooldownSec);
      cooldownUntil = Math.max(cooldownUntil, t + cd);
    }
    active = false;
  }

  function choosePhraseKind() {
    if (currentMood.nightmare > 0.35 || currentMood.dark > 0.55) return 0; // Haunting bowed cello/viola
    if (currentMood.sky > 0.35) return 2; // Distant celesta/carillon bells
    return rng() < 0.55 ? 1 : (rng() < 0.5 ? 0 : 2); // Cathedral pipe organ / bowed strings / distant bells
  }

  function startTransmission(pos, durationSec, opts = {}) {
    stopActiveTransmission(false);
    const t = nowOf(ctx);
    const dur = clamp(durationSec, minDurationSec, maxDurationSec);
    speakerPos = Array.isArray(pos) && pos.length >= 3
      ? [Number(pos[0]) || 0, Number(pos[1]) || 3.4, Number(pos[2]) || 0]
      : [8, 3.6, 8];
    setPannerPosition(speakerPos, t);

    const phraseKind = opts.phraseKind !== undefined ? (opts.phraseKind | 0) : choosePhraseKind();
    lastPhraseKind = phraseKind;
    const rootHz = phraseKind === 0 ? D3 * 0.5 : phraseKind === 1 ? D3 : D4;
    const phraseDur = Math.min(dur, options.compact ? 6.5 : 8.0);
    const nSamples = Math.max(2048, Math.min(384000, Math.floor(phraseDur * sr)));
    const seed = ((opts.seed ?? Math.floor(rng() * 0x7fffffff)) >>> 0) || 0xA11CE777;

    const dsp = getBloodDspSync();
    let usedBlood = false;
    if (dsp && typeof ctx.createBuffer === 'function' && typeof ctx.createBufferSource === 'function') {
      const rendered = dsp.renderPaPhrase(nSamples, sr, phraseKind, rootHz, 2.6, 1.25, seed);
      if (rendered && rendered[0]?.length > 0) {
        const buf = ctx.createBuffer(2, rendered[0].length, sr);
        if (buf.copyToChannel) {
          buf.copyToChannel(rendered[0], 0);
          buf.copyToChannel(rendered[1], 1);
        } else {
          buf.getChannelData(0).set(rendered[0]);
          buf.getChannelData(1).set(rendered[1]);
        }
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = dur > phraseDur + 0.5;
        src.connect(srcBus);
        src.start(t);
        try { src.stop(t + dur + 0.15); } catch {}
        src.onended = () => {
          if (activeSource === src) stopActiveTransmission(true);
        };
        activeSource = src;
        usedBlood = true;
      }
    }

    if (!usedBlood && typeof ctx.createOscillator === 'function') {
      // Seamless JS fallback if WASM has not loaded yet
      const ratios = phraseKind === 2 ? [1, 2.003, 2.756] : [1, 1.4983, 2.0];
      for (const r of ratios) {
        const osc = ctx.createOscillator();
        osc.type = phraseKind === 0 ? 'sawtooth' : 'triangle';
        osc.frequency.setValueAtTime(clamp(rootHz * r, 40, nyq * 0.8), t);
        const g = ctx.createGain();
        g.gain.value = 0.18 / ratios.length;
        osc.connect(g);
        g.connect(srcBus);
        osc.start(t);
        try { osc.stop(t + dur + 0.15); } catch {}
        fallbackOscs.push(osc, g);
      }
    }

    lastUsedBloodWasm = usedBlood;
    active = true;
    startedAt = t;
    endsAt = t + dur;
    transmissionsCount++;

    // Smooth fade-in through ceiling PA speaker (no click)
    const targetGain = muted || paused ? 0 : masterVolume * 0.58;
    rampParam(masterSpeakerGain.gain, targetGain, t, 0.55);

    if (typeof ctx.startRendering !== 'function' && !opts.noTimers) {
      stopTimer = setTimeout(() => {
        stopTimer = null;
        if (!disposed && active) stopActiveTransmission(true);
      }, Math.floor(dur * 1000));
    }

    return {
      spawned: true,
      reason: 'rare-pa-transmission',
      roomId: activeRoomId,
      speakerPos: [...speakerPos],
      durationSec: Number(dur.toFixed(2)),
      phraseKind,
      wetSend: Number(currentWetSend.toFixed(3)),
      drySend: Number(currentDrySend.toFixed(3)),
      bloodWasm: usedBlood,
      has3dPanner,
    };
  }

  function triggerSpeaker(pos, opts = {}) {
    if (disposed) return { spawned: false, reason: 'disposed' };
    const t = nowOf(ctx);
    if (!opts.force && active) {
      return { spawned: false, reason: 'already-active', speakerPos: speakerPos ? [...speakerPos] : null };
    }
    if (!opts.force && t < cooldownUntil) {
      return {
        spawned: false,
        reason: 'cooldown',
        cooldownRemainingSec: Number((cooldownUntil - t).toFixed(2)),
      };
    }
    const dur = opts.durationSec != null
      ? clamp(Number(opts.durationSec), minDurationSec, maxDurationSec)
      : minDurationSec + rng() * (maxDurationSec - minDurationSec);
    return startTransmission(pos, dur, opts);
  }

  function onRoomEnter(roomId, pos, opts = {}) {
    if (disposed) return { spawned: false, reason: 'disposed' };
    const id = roomId != null ? String(roomId) : `room-${roomRollsCount}`;
    const t = nowOf(ctx);
    if (active && t >= endsAt) {
      stopActiveTransmission(true);
    }
    if (active) {
      return { spawned: false, reason: 'already-active', roomId: activeRoomId };
    }
    if (visitedRooms.has(id) && !opts.allowRevisit) {
      return { spawned: false, reason: 'already-visited', roomId: id };
    }
    visitedRooms.add(id);
    if (visitedRooms.size > 256) {
      const oldest = visitedRooms.values().next().value;
      visitedRooms.delete(oldest);
    }

    if (!opts.force && t < cooldownUntil) {
      return {
        spawned: false,
        reason: 'cooldown',
        roomId: id,
        cooldownRemainingSec: Number((cooldownUntil - t).toFixed(2)),
      };
    }

    roomRollsCount++;
    const roll = opts.force ? 0 : rng();
    if (roll > roomProbability) {
      return {
        spawned: false,
        reason: 'rare-roll-silent',
        roomId: id,
        roll: Number(roll.toFixed(4)),
        threshold: roomProbability,
      };
    }
    activeRoomId = id;
    return triggerSpeaker(pos, { ...opts, force: true });
  }

  function updateListener(listenerPos, listenerRight = [1, 0], occlusionOrSpec = null) {
    if (disposed) return null;
    const t = nowOf(ctx);
    if (active && t >= endsAt) {
      stopActiveTransmission(true);
    }
    if (!speakerPos || !Array.isArray(listenerPos) || listenerPos.length < 3) return null;

    const dx = speakerPos[0] - listenerPos[0];
    const dy = speakerPos[1] - listenerPos[1];
    const dz = speakerPos[2] - listenerPos[2];
    const dist = Math.hypot(dx, dy, dz);
    currentDistanceM = dist;

    // Update WebAudio listener if supported
    if (has3dPanner && ctx.listener) {
      try {
        if (ctx.listener.positionX && ctx.listener.positionX.setValueAtTime) {
          ctx.listener.positionX.setValueAtTime(listenerPos[0], t);
          ctx.listener.positionY.setValueAtTime(listenerPos[1], t);
          ctx.listener.positionZ.setValueAtTime(listenerPos[2], t);
        } else if (typeof ctx.listener.setPosition === 'function') {
          ctx.listener.setPosition(listenerPos[0], listenerPos[1], listenerPos[2]);
        }
      } catch {}
    } else if (panner.pan && Array.isArray(listenerRight)) {
      const rx = Number(listenerRight[0]) || 1;
      const rz = Number(listenerRight.length >= 3 ? listenerRight[2] : listenerRight[1]) || 0;
      const rLen = Math.hypot(rx, rz) || 1;
      const pan = dist > 0.05 ? clamp(((dx * (rx / rLen) + dz * (rz / rLen)) / dist) * 0.9, -0.92, 0.92) : 0;
      rampParam(panner.pan, pan, t, 0.06);
    }

    // Distance attenuation & concrete wall occlusion dissolve direct dry signal into haunting hall reverb!
    const distNorm = clamp((dist - refDist) / Math.max(1, maxDist - refDist), 0, 1);
    const distAtten = dist >= maxDist ? 0.01 : clamp(refDist / (refDist + 1.35 * Math.max(0, dist - refDist)), 0.04, 1.0);
    rampParam(distanceGain.gain, has3dPanner ? clamp(0.45 + 0.55 * distAtten, 0.08, 1.0) : distAtten, t, 0.08);

    const occ = occlusionOrSpec
      ? (occlusionOrSpec.transmissionDb ? occlusionOrSpec : computeOcclusion({ ...occlusionOrSpec, distanceM: dist }))
      : computeOcclusion({ distanceM: dist });
    currentOcclusion = occ;

    // Combine PA horn ceiling (3400 Hz) with concrete wall occlusion lowpass
    const mergedLp = Math.min(DIEGETIC_SPEAKER_DEFAULTS.hornLowpassHz, occ.lowpassHz, nyq);
    applyOcclusionToNodes({ ...occ, lowpassHz: mergedLp }, {
      lowpass: occLowpass,
      lowShelf: occLowShelf,
      gain: occGain,
    }, t, 0.08);

    // As listener walks away or behind concrete walls: dry drops toward 0.02, wet climbs toward 0.94!
    const wallMuffle = occ.occluded ? clamp(1 - occ.transmissionLinear.high, 0.2, 1.0) : 0;
    currentWetSend = clamp(
      baseWetSend + distNorm * 0.03 + wallMuffle * 0.03,
      DIEGETIC_SPEAKER_DEFAULTS.wetSendMin,
      DIEGETIC_SPEAKER_DEFAULTS.wetSendMax
    );
    currentDrySend = clamp(
      baseDrySend * (1 - distNorm * 0.72) * (1 - wallMuffle * 0.75),
      0.015,
      DIEGETIC_SPEAKER_DEFAULTS.drySendMax
    );
    rampParam(wetSendGain.gain, currentWetSend, t, 0.08);
    rampParam(drySendGain.gain, currentDrySend, t, 0.08);

    return {
      distanceM: Number(dist.toFixed(2)),
      occluded: Boolean(occ.occluded),
      lowpassHz: Math.round(mergedLp),
      wetSend: Number(currentWetSend.toFixed(3)),
      drySend: Number(currentDrySend.toFixed(3)),
      paHornMidGain: Number(paHornEqGain(1350, 1350, dist, occ.transmissionDb?.high || 0).toFixed(3)),
    };
  }

  function tick(nowOverride = null) {
    if (disposed || !active) return false;
    const t = nowOverride != null ? Number(nowOverride) : nowOf(ctx);
    if (t >= endsAt) {
      stopActiveTransmission(true);
      return true;
    }
    return false;
  }

  function setMood(m) {
    if (disposed || !m || typeof m !== 'object') return;
    for (const k of ['dark', 'nightmare', 'sky', 'depth', 'boss', 'lit']) {
      if (m[k] !== undefined) currentMood[k] = clamp(typeof m[k] === 'boolean' ? (m[k] ? 1 : 0) : m[k], 0, 1);
    }
    // NEVER starts non-diegetic background music!
  }

  function updateGain() {
    if (disposed) return;
    const t = nowOf(ctx);
    const target = active && !muted && !paused ? masterVolume * 0.58 : 0;
    rampParam(masterSpeakerGain.gain, target, t, 0.08);
  }

  function dispose() {
    if (disposed) return;
    stopActiveTransmission(false);
    disposed = true;
    for (const n of ownedNodes) safeDisconnect(n);
    ownedNodes.length = 0;
    visitedRooms.clear();
  }

  return {
    mode: 'diegetic-pa-speaker',
    onRoomEnter,
    triggerSpeaker,
    updateListener,
    tick,
    setMood,
    set: setMood,
    triggerStinger: () => false, // Pure ambience — zero non-diegetic music stingers!
    setMuted(flag) { muted = !!flag; updateGain(); },
    setVolume(v) { masterVolume = clamp(v, 0, 1.2); updateGain(); },
    pause() { paused = true; updateGain(); },
    resume() { paused = false; updateGain(); },
    stop: dispose,
    dispose,
    getState() {
      const t = nowOf(ctx);
      if (active && t >= endsAt) stopActiveTransmission(true);
      return {
        mode: 'diegetic-pa-speaker',
        nonDiegeticActive: false,
        active,
        activeVoices: active ? (activeSource ? 1 : fallbackOscs.length) : 0,
        roomId: activeRoomId,
        speakerPos: speakerPos ? [...speakerPos] : null,
        startedAt,
        endsAt,
        cooldownRemainingSec: Math.max(0, Number((cooldownUntil - t).toFixed(2))),
        transmissionsCount,
        roomRollsCount,
        phraseKind: lastPhraseKind,
        wetSend: Number(currentWetSend.toFixed(3)),
        drySend: Number(currentDrySend.toFixed(3)),
        distanceM: Number(currentDistanceM.toFixed(2)),
        occluded: Boolean(currentOcclusion?.occluded),
        lowpassHz: Math.min(DIEGETIC_SPEAKER_DEFAULTS.hornLowpassHz, currentOcclusion?.lowpassHz || 3400),
        hornBandpassHz: [DIEGETIC_SPEAKER_DEFAULTS.hornHighpassHz, DIEGETIC_SPEAKER_DEFAULTS.hornLowpassHz],
        roomProbability,
        minCooldownSec,
        maxCooldownSec,
        minDurationSec,
        maxDurationSec,
        has3dPanner,
        bloodWasm: lastUsedBloodWasm || Boolean(getBloodDspSync()),
        muted,
        paused,
        disposed,
      };
    },
  };
}

export const makeMusic = createGameMusic;
export default createGameMusic;
