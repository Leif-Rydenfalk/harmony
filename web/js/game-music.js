// Harmony's game music runs exclusively through rare, in-world PA speakers.
import { getBloodDspSync } from './blood-dsp.js';
import { computeOcclusion, applyOcclusionToNodes, paHornEqGain, createPbrConvolverRig } from './pbr-acoustics.js';

const TAU = Math.PI * 2;
const LONG_HALL = { dims: [18, 9, 38], material: 'stone_ashlar' };

export const DIEGETIC_SPEAKER_DEFAULTS = Object.freeze({
  roomProbability: 0.10,
  minRoomProbability: 0.08,
  maxRoomProbability: 0.12,
  minCooldownSec: 210,
  maxCooldownSec: 360,
  minDurationSec: 25,
  maxDurationSec: 55,
  wetSendMin: 0.86,
  wetSendMax: 0.95,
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

// Tape transport speed modulates the whole phrase coherently. Native curves
// avoid running oscillators or timers between broadcasts.
function applyTapeMotion(param, base, start, duration) {
  const intervals = Math.ceil(48 * duration);
  const speed = new Float32Array(intervals + 1);
  for (let i = 0; i <= intervals; i++) {
    const t = TAU * duration * i / intervals;
    const wow = 0.00165 * Math.sin(0.52 * t + 0.15 * Math.sin(0.14 * t));
    const flutter = 0.00055 * Math.sin(6.1 * t);
    speed[i] = base * (1 + wow + flutter);
  }
  if (param.setValueCurveAtTime) {
    param.setValueCurveAtTime(speed, start, duration);
  } else {
    param.setValueAtTime(base, start);
    for (let i = 1; i <= intervals; i++) {
      param.linearRampToValueAtTime(speed[i], start + duration * i / intervals);
    }
  }
}

function validPosition(pos) {
  return (Array.isArray(pos) || ArrayBuffer.isView(pos)) && pos.length >= 3 &&
    Number.isFinite(pos[0]) && Number.isFinite(pos[1]) && Number.isFinite(pos[2]);
}

function themeFor(mood) {
  if (mood.boss > 0.12) return 'boss';
  if (mood.sky > 0.35) return 'sky';
  if (mood.nightmare > 0.35 || mood.dark > 0.55) return 'nightmare';
  if (mood.depth > 0.45 || mood.lava > 0.35 || mood.lit < 0.25) return 'deep';
  return 'dream';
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

// The legacy API keeps its destination and theme metadata. Neither a mood change
// nor old game-loop tick hooks can start playback. A PA needs a world position.
export function createGameMusic(ctx, out = null, options = {}) {
  const speaker = createDiegeticSpeakerMusic(ctx, options.reverbSend, {
    ...options, dryOut: options.dryOut || out,
  });
  return { ...speaker, _tickPhrase: () => false, _tickBoss: () => false };
}

/**
 * Rare wall PA transmissions. Pass a PBR rig's wetInput and options.dryOut
 * for a shared room return. Without a rig the speaker builds its own hall.
 * options.hallSpec accepts a room spec or ray probe for the hall reflections.
 * options.onSpeakerPosition([x, y, z], {roomId, durationSec}) runs once per
 * transmission, using the same coordinates (metres) as the PannerNode.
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
  let cooldownUntil = nowOf(ctx) + Math.max(0, Number(options.initialCooldownSec) || 0);
  let transmissionsCount = 0;
  let roomRollsCount = 0;
  let lastPhraseKind = 0;
  let lastUsedBloodWasm = false;
  let currentWetSend = baseWetSend;
  let currentDrySend = baseDrySend;
  let currentDistanceM = 0;
  let currentOcclusion = computeOcclusion({});
  const currentMood = {
    dark: 0, nightmare: 0, sky: 0, depth: 0, boss: 0, lit: 0.7,
    lava: 0, ice: 0, dream: 1, roomSize: 0.5, bossRage: 0,
  };
  const sources = [];
  let hall = null;

  const visitedRooms = new Set();

  if (!ctx) {
    return {
      mode: 'diegetic-pa-speaker',
      onRoomEnter: () => ({ spawned: false, reason: 'no-ctx' }),
      triggerSpeaker: () => ({ spawned: false, reason: 'no-ctx' }),
      updateListener: () => null,
      tick: () => false,
      setMood,
      set: setMood,
      triggerStinger: () => false,
      setMuted(v) { muted = !!v; },
      setVolume(v) { masterVolume = clamp(v, 0, 1.2); },
      pause() { paused = true; },
      resume() { paused = false; },
      stop() { disposed = true; active = false; },
      dispose() { disposed = true; active = false; },
      getState: () => ({
        mode: 'diegetic-pa-speaker',
        mood: { ...currentMood },
        theme: themeFor(currentMood),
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

  const dryDest = options.dryOut || ctx.destination;
  // A destination passed as the second argument is not itself a wet return.
  const roomSend = reverbSend && reverbSend !== dryDest && reverbSend !== ctx.destination
    ? reverbSend : null;
  const shareRoom = roomSend && (options.compact || !ctx.createConvolver);
  const sr = clamp(Number(ctx.sampleRate) || 44100, 12000, 96000);
  const nyq = Math.min(18000, sr * 0.44);
  const ownedNodes = [];

  // 1) Mild tube bias adds even harmonics. The horn after the tube removes
  // residual DC and leaves the industrial throat resonance around 1.35 kHz.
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
    satCurve[i] = clamp((Math.tanh(x * 1.24 + 0.08) - Math.tanh(0.08)) / 0.92, -1, 1);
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

  // 4) Split only after panning, distance attenuation and wall transmission.
  const wetSendGain = ctx.createGain();
  wetSendGain.gain.value = baseWetSend;

  const drySendGain = ctx.createGain();
  drySendGain.gain.value = baseDrySend;

  srcBus.connect(paSat);
  paSat.connect(paHighpass);
  paHighpass.connect(paLowpass);
  paLowpass.connect(paResonance);
  paResonance.connect(occLowpass);
  occLowpass.connect(occLowShelf);
  occLowShelf.connect(occGain);
  occGain.connect(panner);
  panner.connect(distanceGain);
  distanceGain.connect(masterSpeakerGain);

  masterSpeakerGain.connect(wetSendGain);

  masterSpeakerGain.connect(drySendGain);
  drySendGain.connect(dryDest);

  ownedNodes.push(
    srcBus, paHighpass, paLowpass, paResonance, paSat,
    occLowpass, occLowShelf, occGain, panner, distanceGain,
    masterSpeakerGain, wetSendGain, drySendGain
  );

  // Idle speakers never allocate an IR. A compact player with a shared rig
  // reuses its wet return. Full mode blends the current room and a long hall
  // with constant power, without cascading two reverbs or changing the SFX mix.
  if (roomSend) {
    const roomLevel = ctx.createGain();
    roomLevel.gain.value = shareRoom ? 1 : 0.6;
    wetSendGain.connect(roomLevel);
    roomLevel.connect(roomSend);
    ownedNodes.push(roomLevel);
  }
  function prepareHall(spec) {
    if (shareRoom) return;
    if (!hall) {
      hall = createPbrConvolverRig(ctx, dryDest, { compact: !!options.compact, maxEntries: 2 });
      const hallLevel = ctx.createGain();
      hallLevel.gain.value = roomSend ? 0.8 : 1;
      wetSendGain.connect(hallLevel);
      hallLevel.connect(hall.wetInput);
      ownedNodes.push(hallLevel);
    }
    hall.update(spec ?? options.hallSpec ?? LONG_HALL, { wet: 1 });
  }

  function setPannerPosition(pos, t) {
    if (!has3dPanner) return;
    const [x, y, z] = pos;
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
    const t = nowOf(ctx);
    rampParam(masterSpeakerGain.gain, 0, t, 0.25);
    for (const src of sources) {
      src.onended = null;
      safeStop(src, t);
      safeDisconnect(src);
    }
    sources.length = 0;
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
    if (active) stopActiveTransmission(false);
    const dur = clamp(durationSec, minDurationSec, maxDurationSec);
    const phraseKind = opts.phraseKind !== undefined ? clamp(opts.phraseKind | 0, 0, 2) : choosePhraseKind();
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
        src.loop = dur > buf.duration;
        sources.push(src);
        usedBlood = true;
      }
    }

    if (!usedBlood && typeof ctx.createOscillator === 'function') {
      // Seamless JS fallback if WASM has not loaded yet
      const ratios = phraseKind === 2 ? [1, 2.003, 2.756] : [1, 1.4983, 2.0];
      const count = clamp(Math.floor(options.maxVoices ?? 3), 1, 3);
      for (const r of ratios.slice(0, count)) {
        const osc = ctx.createOscillator();
        osc.type = phraseKind === 0 ? 'sawtooth' : 'triangle';
        osc.frequency.value = clamp(rootHz * r, 40, nyq * 0.8);
        sources.push(osc);
      }
    }
    if (!sources.length) return { spawned: false, reason: 'no-source' };

    // Sample the audio clock after building the phrase and IR. On slower
    // tablets this keeps the leading attack aligned with the mesh notification.
    prepareHall(opts.hallSpec);
    const t = nowOf(ctx);
    activeRoomId = opts.roomId ?? null;
    speakerPos = [pos[0], pos[1], pos[2]];
    setPannerPosition(speakerPos, t);
    currentDistanceM = 0;
    currentOcclusion = computeOcclusion({});
    currentWetSend = baseWetSend;
    currentDrySend = baseDrySend;
    wetSendGain.gain.setValueAtTime(baseWetSend, t);
    drySendGain.gain.setValueAtTime(baseDrySend, t);
    distanceGain.gain.setValueAtTime(1, t);
    panner.pan?.setValueAtTime(0, t);
    occLowShelf.gain.setValueAtTime(0, t);
    occLowpass.frequency.setValueAtTime(Math.min(nyq, DIEGETIC_SPEAKER_DEFAULTS.hornLowpassHz), t);
    occGain.gain.setValueAtTime(1, t);

    // An audio-clock envelope fades even if the game stops ticking or the
    // browser throttles timers. The hall rings out after the source stops.
    const level = usedBlood ? 1 : 0.18 / sources.length;
    srcBus.gain.cancelScheduledValues(t);
    srcBus.gain.setValueAtTime(level, t);
    srcBus.gain.setValueAtTime(level, t + dur - 0.45);
    srcBus.gain.linearRampToValueAtTime(0, t + dur);
    sources[0].onended = () => stopActiveTransmission(true);
    for (const src of sources) {
      applyTapeMotion(usedBlood ? src.playbackRate : src.frequency, usedBlood ? 1 : src.frequency.value, t, dur);
      src.connect(srcBus);
      src.start(t);
      src.stop(t + dur);
    }

    lastUsedBloodWasm = usedBlood;
    active = true;
    startedAt = t;
    endsAt = t + dur;
    transmissionsCount++;

    // Smooth fade-in through ceiling PA speaker (no click)
    const targetGain = muted || paused ? 0 : masterVolume * 0.58;
    rampParam(masterSpeakerGain.gain, targetGain, t, 0.55);

    const result = {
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
    const onPosition = opts.onSpeakerPosition ?? options.onSpeakerPosition;
    if (typeof onPosition === 'function') {
      try {
        onPosition([...speakerPos], { roomId: activeRoomId, durationSec: result.durationSec });
      } catch {
        // A renderer error must not leave the audio lifecycle half-started.
      }
    }
    return result;
  }

  function triggerSpeaker(pos, opts = {}) {
    if (disposed) return { spawned: false, reason: 'disposed' };
    if (!validPosition(pos)) return { spawned: false, reason: 'invalid-position' };
    if (ctx.state === 'closed') return { spawned: false, reason: 'closed' };
    const t = nowOf(ctx);
    if (active && t >= endsAt) stopActiveTransmission(true);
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
    if (!validPosition(pos)) return { spawned: false, reason: 'invalid-position' };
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
    if (!opts.force && roll >= roomProbability) {
      return {
        spawned: false,
        reason: 'rare-roll-silent',
        roomId: id,
        roll: Number(roll.toFixed(4)),
        threshold: roomProbability,
      };
    }
    return triggerSpeaker(pos, { ...opts, roomId: id, force: true });
  }

  function updateListener(listenerPos, listenerRight = [1, 0], occlusionOrSpec = null) {
    if (disposed) return null;
    const t = nowOf(ctx);
    if (active && t >= endsAt) {
      stopActiveTransmission(true);
    }
    if (!active || !validPosition(listenerPos)) return null;

    const dx = speakerPos[0] - listenerPos[0];
    const dy = speakerPos[1] - listenerPos[1];
    const dz = speakerPos[2] - listenerPos[2];
    const dist = Math.hypot(dx, dy, dz);
    currentDistanceM = dist;

    // Derive horizontal forward from the game's right vector, with +Y up.
    const rx = Number.isFinite(listenerRight?.[0]) ? listenerRight[0] : 1;
    const rz = Number(listenerRight?.length >= 3 ? listenerRight[2] : listenerRight?.[1]) || 0;
    const rLen = Math.hypot(rx, rz) || 1;
    if (has3dPanner && ctx.listener) {
      try {
        if (ctx.listener.positionX && ctx.listener.positionX.setValueAtTime) {
          ctx.listener.positionX.setValueAtTime(listenerPos[0], t);
          ctx.listener.positionY.setValueAtTime(listenerPos[1], t);
          ctx.listener.positionZ.setValueAtTime(listenerPos[2], t);
        } else if (typeof ctx.listener.setPosition === 'function') {
          ctx.listener.setPosition(listenerPos[0], listenerPos[1], listenerPos[2]);
        }
        if (ctx.listener.forwardX?.setValueAtTime) {
          ctx.listener.forwardX.setValueAtTime(rz / rLen, t);
          ctx.listener.forwardY.setValueAtTime(0, t);
          ctx.listener.forwardZ.setValueAtTime(-rx / rLen, t);
        } else {
          ctx.listener.setOrientation?.(rz / rLen, 0, -rx / rLen, 0, 1, 0);
        }
      } catch {}
    } else if (panner.pan && (Array.isArray(listenerRight) || ArrayBuffer.isView(listenerRight))) {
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

    // At a distance the direct path recedes into the hall.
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
    for (const k of Object.keys(currentMood)) {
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
    hall?.dispose();
    hall = null;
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
        mood: { ...currentMood },
        theme: themeFor(currentMood),
        active,
        activeVoices: sources.length,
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
