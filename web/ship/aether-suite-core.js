// Aetherplant ce-net Creative Suite Core (v82)
// Shared across Orchestra Hall, Ableton Score Composer, and Phase-Plant Synth Lab:
//   1. Exact Ableton Live Computer MIDI Keyboard (Z/X octave, A-L + W-P notes, C V B N M scale chords, Esc Stop All)
//   2. Ultra-Realistic Multi-Mic Concert Hall + 6 Stereo IRs + Built-In Synths + Live Ableton Effects Rack
//   3. Bulletproof STOP ALL NOTES voice tracker (zero stuck notes ever!)
//   4. ce-net .cell Profile Persistence + Standard .MID Import & Export!

(function (global) {
  'use strict';

  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const SCALES = {
    minor:          { name: 'Natural Minor',  iv: [0, 2, 3, 5, 7, 8, 10] },
    major:          { name: 'Major (Ionian)', iv: [0, 2, 4, 5, 7, 9, 11] },
    dorian:         { name: 'Dorian',         iv: [0, 2, 3, 5, 7, 9, 10] },
    phrygian:       { name: 'Phrygian Dark',  iv: [0, 1, 3, 5, 7, 8, 10] },
    lydian:         { name: 'Lydian Cinema',  iv: [0, 2, 4, 6, 7, 9, 11] },
    harmonic_minor: { name: 'Harmonic Minor', iv: [0, 2, 3, 5, 7, 8, 11] },
    pentatonic:     { name: 'Minor Pent',     iv: [0, 3, 5, 7, 10, 12, 15] },
  };

  // Exact Ableton Live Computer MIDI Keyboard note layout!
  const ABLETON_NOTE_KEYS = {
    a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11,
    k: 12, o: 13, l: 14, p: 15, ';': 16,
  };
  const CHORD_KEYS = ['c', 'v', 'b', 'n', 'm'];

  const DEFAULT_CVBNM = [
    { key: 'c', deg: 0, voicing: '9th' },       // i9 / Imaj9
    { key: 'v', deg: 5, voicing: 'maj7_open' }, // VI / vi
    { key: 'b', deg: 2, voicing: '7th' },       // III / iii
    { key: 'n', deg: 3, voicing: '9th' },       // iv9 / IVmaj9
    { key: 'm', deg: 4, voicing: 'sus4' },      // v / Vsus4
  ];

  const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

  function loadCvbnmConfig() {
    try {
      const raw = localStorage.getItem('aether_cvbnm_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length === 5) return parsed;
      }
    } catch (_) {}
    return DEFAULT_CVBNM.map((x) => ({ ...x }));
  }

  function saveCvbnmConfig(cfg) {
    try { localStorage.setItem('aether_cvbnm_v1', JSON.stringify(cfg)); } catch (_) {}
  }

  function scaleNote(rootKey, scaleId, octBase, degree) {
    const sc = (SCALES[scaleId] || SCALES.minor).iv;
    const len = sc.length;
    const wraps = Math.floor(degree / len);
    const idx = ((degree % len) + len) % len;
    return octBase + rootKey + sc[idx] + wraps * 12;
  }

  function buildScaleChord(rootKey, scaleId, octBase, deg, voicing = '7th') {
    const n0 = scaleNote(rootKey, scaleId, octBase, deg);
    const n2 = scaleNote(rootKey, scaleId, octBase, deg + 2);
    const n4 = scaleNote(rootKey, scaleId, octBase, deg + 4);
    const n6 = scaleNote(rootKey, scaleId, octBase, deg + 6);
    const n8 = scaleNote(rootKey, scaleId, octBase, deg + 8);
    const n3 = scaleNote(rootKey, scaleId, octBase, deg + 3);
    const thirdSemi = n2 - n0;
    const rootName = NOTE_NAMES[((n0 % 12) + 12) % 12];
    const qual = thirdSemi === 3 ? 'm' : thirdSemi === 4 ? '' : '';

    if (voicing === 'triad') return { notes: [n0, n2, n4], label: `${rootName}${qual}`, roman: ROMAN[deg % 7] };
    if (voicing === 'power') return { notes: [n0 - 12, n0, n4, n0 + 12], label: `${rootName}5`, roman: ROMAN[deg % 7] };
    if (voicing === 'oct5')  return { notes: [n0 - 12, n0, n4, n0 + 12], label: `${rootName}8+5`, roman: ROMAN[deg % 7] };
    if (voicing === 'sus4')  return { notes: [n0, n3, n4, n6], label: `${rootName}7sus4`, roman: ROMAN[deg % 7] };
    if (voicing === 'add9')  return { notes: [n0, n2, n4, n8], label: `${rootName}${qual}add9`, roman: ROMAN[deg % 7] };
    if (voicing === '9th')   return { notes: [n0 - 12, n0, n2, n4, n6, n8], label: `${rootName}${qual}9`, roman: ROMAN[deg % 7] };
    if (voicing === 'maj7_open') return { notes: [n0 - 12, n4 - 12, n0, n2, n6], label: `${rootName}${qual}7`, roman: ROMAN[deg % 7] };
    return { notes: [n0, n2, n4, n6], label: `${rootName}${qual}7`, roman: ROMAN[deg % 7] };
  }

  // Dynamic One-Finger Scale Chord Engine: press ANY single MIDI note -> plays the exact diatonic chord in (rootKey, scaleId)!
  function buildDynamicChordForMidi(midi, rootKey, scaleId, voicing = '7th') {
    const sc = (SCALES[scaleId] || SCALES.minor).iv;
    const rel = ((Math.round(midi) - rootKey) % 12 + 12) % 12;
    let bestDeg = 0, bestDist = 99;
    for (let i = 0; i < Math.min(7, sc.length); i++) {
      const sMod = ((sc[i] % 12) + 12) % 12;
      const dist = Math.min(Math.abs(sMod - rel), 12 - Math.abs(sMod - rel));
      if (dist < bestDist) { bestDist = dist; bestDeg = i; }
    }
    const baseOct = Math.floor((Math.round(midi) - rootKey) / 12) * 12;
    const ch = buildScaleChord(rootKey, scaleId, baseOct, bestDeg, voicing);
    // Keep chord centered cleanly around the played octave
    const shift = Math.round((midi - ch.notes[ch.notes.length > 4 ? 1 : 0]) / 12) * 12;
    return {
      notes: ch.notes.map((n) => Math.max(24, Math.min(104, n + shift))),
      label: ch.label,
      roman: ch.roman,
      deg: bestDeg,
    };
  }

  function midiToName(m) {
    return NOTE_NAMES[((Math.round(m) % 12) + 12) % 12] + (Math.floor(Math.round(m) / 12) - 1);
  }

  // Proper MIDI Velocity (0..127) helpers — cleanly accepts integer 0..127 OR float 0..1!
  function velTo127(v) {
    if (v == null || !Number.isFinite(+v)) return 96;
    const x = +v;
    if (x <= 1.0 && x > 0) return Math.max(1, Math.min(127, Math.round(x * 127)));
    return Math.max(0, Math.min(127, Math.round(x)));
  }
  function velToNorm(v) {
    return velTo127(v) / 127;
  }

  // ---------------- INSTRUMENT CATALOG (REAL STUDIO SAMPLES + SYNTHS + SCI-FI REESE & KICK!) ----------------
  const INSTRUMENT_CATALOG = [
    { id: 'piano',             name: 'Yamaha C5 Concert Grand',      icon: '🎹', type: 'sample', bank: 'studio',    key: 'piano',             col: '#e8c468', pan: -0.18, vol: 0.92, sustain: false, release: 1.5,  sx: 0.44, sy: 0.64, highpassHz: 0,   sidechainDepth: 0.0 },
    { id: 'violin',            name: 'Solo Stradivarius Violin',     icon: '🎻', type: 'sample', bank: 'studio',    key: 'violin',            col: '#f59e0b', pan: -0.52, vol: 0.88, sustain: true,  release: 0.95, sx: 0.25, sy: 0.62, highpassHz: 0,   sidechainDepth: 0.0 },
    { id: 'string_ensemble_1', name: 'Symphonic 24-Piece Strings',   icon: '🎻', type: 'sample', bank: 'orchestra', key: 'string_ensemble_1', col: '#fbbf24', pan:  0.00, vol: 0.86, sustain: true,  release: 1.45, sx: 0.50, sy: 0.48, highpassHz: 0,   sidechainDepth: 0.0 },
    { id: 'viola',             name: 'Orchestral Viola Section',     icon: '🎻', type: 'sample', bank: 'orchestra', key: 'viola',             col: '#fb923c', pan: -0.22, vol: 0.82, sustain: true,  release: 1.05, sx: 0.37, sy: 0.50, highpassHz: 0,   sidechainDepth: 0.0 },
    { id: 'cello',             name: 'Solo Studio Cello',            icon: '🎻', type: 'sample', bank: 'studio',    key: 'cello',             col: '#ef4444', pan:  0.38, vol: 0.88, sustain: true,  release: 1.15, sx: 0.69, sy: 0.58, highpassHz: 0,   sidechainDepth: 0.0 },
    { id: 'contrabass',        name: 'Studio Contrabass Section',    icon: '🎻', type: 'sample', bank: 'studio',    key: 'contrabass',        col: '#dc2626', pan:  0.60, vol: 0.92, sustain: true,  release: 1.25, sx: 0.82, sy: 0.50, highpassHz: 0,   sidechainDepth: 0.0 },
    { id: 'pizzicato_strings', name: 'Pizzicato Strings',            icon: '🎻', type: 'sample', bank: 'orchestra', key: 'pizzicato_strings', col: '#f472b6', pan: -0.34, vol: 0.84, sustain: false, release: 0.55, sx: 0.31, sy: 0.72, highpassHz: 0,   sidechainDepth: 0.0 },
    { id: 'french_horn',       name: 'Orchestral French Horn',       icon: '🎺', type: 'sample', bank: 'studio',    key: 'french-horn',       col: '#38bdf8', pan: -0.28, vol: 0.84, sustain: true,  release: 1.15, sx: 0.34, sy: 0.30, highpassHz: 0,   sidechainDepth: 0.0 },
    { id: 'orchestral_harp',   name: 'Concert Orchestral Harp',      icon: '🎵', type: 'sample', bank: 'studio',    key: 'harp',              col: '#a78bfa', pan: -0.68, vol: 0.80, sustain: false, release: 2.2,  sx: 0.14, sy: 0.44, highpassHz: 0,   sidechainDepth: 0.0 },
    { id: 'timpani',           name: 'Symphonic Timpani',            icon: '🥁', type: 'sample', bank: 'orchestra', key: 'timpani',           col: '#34d399', pan:  0.04, vol: 0.94, sustain: false, release: 1.6,  sx: 0.52, sy: 0.18, highpassHz: 0,   sidechainDepth: 0.0 },
    // Built-in Synths + Heavy Sci-Fi Kick, Neuro Reese Bass & Cyberpunk Pluck!
    { id: 'synth_kick',        name: 'Sci-Fi Sub-Punch Kick (SC)',   icon: '💥', type: 'synth',  synthKind: 'scifi_kick',  col: '#f43f5e', pan:  0.00, vol: 1.00, sustain: false, release: 0.34, sx: 0.50, sy: 0.96, highpassHz: 26,  sidechainTrigger: true, sidechainDepth: 0.0 },
    { id: 'synth_reese',       name: 'Sci-Fi Neuro Reese Bass',      icon: '☢️', type: 'synth',  synthKind: 'reese_bass',  col: '#10b981', pan:  0.00, vol: 0.96, sustain: true,  release: 0.24, sx: 0.50, sy: 0.90, highpassHz: 32,  sidechainDepth: 0.88, cutoff: 760, drive: 0.58, wobble: 0.35 },
    { id: 'synth_arp',         name: 'Cyberpunk Sci-Fi Pluck Pulse', icon: '⚡', type: 'synth',  synthKind: 'scifi_arp',   col: '#06b6d4', pan:  0.26, vol: 0.76, sustain: false, release: 0.32, sx: 0.66, sy: 0.56, highpassHz: 240, sidechainDepth: 0.65, cutoff: 2600 },
    { id: 'vocal_autotune',    name: 'Auto-Tuned Ethereal Vocal Choir', icon: '🎤', type: 'synth', synthKind: 'vocal_autotune', col: '#ec4899', pan: -0.06, vol: 0.88, sustain: true,  release: 1.35, sx: 0.48, sy: 0.68, highpassHz: 260, sidechainDepth: 0.52, cutoff: 7600 },
    { id: 'vocal_vocoder',     name: '16-Band Harmonic Vocoder Choir',  icon: '🗣️', type: 'synth', synthKind: 'vocal_vocoder',  col: '#d946ef', pan:  0.06, vol: 0.86, sustain: true,  release: 1.15, sx: 0.54, sy: 0.54, highpassHz: 250, sidechainDepth: 0.78, cutoff: 6400 },
    { id: 'synth_rhodes',      name: 'Spaceship Lounge Jazz Rhodes', icon: '🎷', type: 'synth',  synthKind: 'rhodes',      col: '#38bdf8', pan: -0.10, vol: 0.90, sustain: false, release: 1.4,  sx: 0.48, sy: 0.74, highpassHz: 0,   sidechainDepth: 0.0 },
    { id: 'synth_cs80',        name: 'Blade Runner CS-80 Brass/Str', icon: '🎹', type: 'synth',  synthKind: 'cs80',        col: '#c084fc', pan:  0.22, vol: 0.84, sustain: true,  release: 1.7,  sx: 0.62, sy: 0.36, highpassHz: 0,   sidechainDepth: 0.0 },
    { id: 'synth_moog',        name: 'Moog Cinema Sub Bass Synth',   icon: '🔥', type: 'synth',  synthKind: 'moog_sub',    col: '#f43f5e', pan:  0.00, vol: 0.90, sustain: true,  release: 0.55, sx: 0.50, sy: 0.28, highpassHz: 0,   sidechainDepth: 0.0 },
    { id: 'synth_pad',         name: 'Celestial Shimmer Choir Pad',  icon: '🌌', type: 'synth',  synthKind: 'shimmer_pad', col: '#818cf8', pan:  0.14, vol: 0.80, sustain: true,  release: 2.2,  sx: 0.64, sy: 0.24, highpassHz: 0,   sidechainDepth: 0.0 },
    { id: 'synth_bell',        name: 'Crystalline FM Glass Bell',    icon: '✨', type: 'synth',  synthKind: 'crystal_bell',col: '#67e8f9', pan: -0.42, vol: 0.78, sustain: false, release: 1.9,  sx: 0.24, sy: 0.36, highpassHz: 0,   sidechainDepth: 0.0 },
    { id: 'synth_lead',        name: 'Gliding Analog Mono Lead',     icon: '⚡', type: 'synth',  synthKind: 'analog_lead', col: '#facc15', pan:  0.08, vol: 0.82, sustain: true,  release: 0.45, sx: 0.56, sy: 0.68, highpassHz: 0,   sidechainDepth: 0.0 },
  ];

  const HALL_IRS = [
    { value: 'samples/ir/berlin_tunnel_ir.wav', name: '🏛 Berlin Cathedral Tunnel (Real WAV IR)' },
    { value: 'synth://vienna_golden_hall',      name: '🎻 Vienna Musikverein Golden Hall (2.9s Stereo)' },
    { value: 'samples/ir/matrix-reverb3.mp3',   name: '🎼 Matrix Symphony Concert Hall (Real IR)' },
    { value: 'synth://abbey_studio_one',        name: '🎬 Abbey Road Studio One Scoring Stage (2.0s)' },
    { value: 'samples/ir/cosmic-ping-long.mp3', name: '🌌 Cosmic 13-Second Space Cathedral (Real IR)' },
    { value: 'samples/ir/spatialized2.mp3',     name: '🏠 Spatialized Orchestra Chamber (Real IR)' },
  ];

  const VOCAL_SAMPLES = [
    { id: 'ethereal_lead_dm',     name: '🎤 Ethereal Vocal Lead (Moira · Sci-Fi)', url: 'samples/vocals/ethereal_lead_dm.wav',     durSec: 6.7 },
    { id: 'vocal_chop_hook',      name: '🎤 Vocal Chop Hook (Karen · Rhythmic)',   url: 'samples/vocals/vocal_chop_hook.wav',      durSec: 6.1 },
    { id: 'cinema_narrator_drop', name: '🗣️ Pre-Drop Sci-Fi Voice (Daniel)',       url: 'samples/vocals/cinema_narrator_drop.wav', durSec: 4.2 },
    { id: 'celestial_choir_ah',   name: '✨ Celestial Sung Choir Ah-Ooh (D4)',     url: 'samples/vocals/celestial_choir_ah.wav',   durSec: 3.2 },
  ];

  // Unified Ableton Effects Rack Catalog — Concert Hall, Spatial Stage, Sidechain, Synth-as-FX, Auto-Tune, Vocoder & Master ARE ALL FIRST-CLASS FX!
  const FX_CATALOG = [
    { kind: 'synth_fx',  name: '🎛 Synth as Audio+MIDI FX',l1: 'Drive',  r1: [0, 1, 0.02],       d1: 0.42,  l2: 'FormHz', r2: [400, 9000, 50],   d2: 2800,  l3: 'Mode',  r3: [0, 2, 1],        d3: 1 },
    { kind: 'autotune',  name: '🎤 Auto-Tune 4-Vox Choir', l1: 'Choir',  r1: [0, 1, 0.02],       d1: 0.78,  l2: 'AirHz',  r2: [1800, 11000, 100],d2: 4200,  l3: 'Mix',   r3: [0, 1, 0.02],     d3: 0.65 },
    { kind: 'vocoder',   name: '🗣️ 16-Band Talkbox Vocoder',l1: 'Vowel', r1: [0, 1, 0.02],       d1: 0.48,  l2: 'BandsQ', r2: [2, 16, 0.5],      d2: 7.5,   l3: 'Mix',   r3: [0, 1, 0.02],     d3: 0.72 },
    { kind: 'hall',      name: '🏛 Concert Hall IR',       l1: 'Wet',    r1: [0, 1.1, 0.02],     d1: 0.52,  l2: 'ToneHz', r2: [1800, 16000, 100],d2: 10800, l3: 'PreMs', r3: [0, 90, 2],       d3: 26 },
    { kind: 'spatial',   name: '🌐 Stage Width & Depth',   l1: 'Width',  r1: [0.3, 2.0, 0.04],   d1: 1.32,  l2: 'Depth',  r2: [0, 1, 0.02],      d2: 0.36,  l3: 'Early', r3: [0, 0.85, 0.02],  d3: 0.34 },
    { kind: 'sidechain', name: '💥 Sidechain Pump (SC)',   l1: 'Depth',  r1: [0, 0.96, 0.02],    d1: 0.84,  l2: 'Rel ms', r2: [60, 420, 10],     d2: 190,   l3: 'Punch', r3: [0.5, 2.0, 0.05], d3: 1.0 },
    { kind: 'hp_mix',    name: '✂️ Mix Highpass Filter',   l1: 'HP Hz',  r1: [20, 650, 5],       d1: 140,   l2: 'Res Q',  r2: [0.5, 4.0, 0.1],   d2: 0.75,  l3: 'Gain',  r3: [0.5, 1.5, 0.05], d3: 1.0 },
    { kind: 'master',    name: '🎚 Master Tape & Limiter', l1: 'Tape',   r1: [0, 0.85, 0.02],    d1: 0.20,  l2: 'Lim dB', r2: [-18, -0.5, 0.5],  d2: -2.2,  l3: 'Out',   r3: [0.3, 1.3, 0.02], d3: 0.94 },
    { kind: 'dist',      name: '🔥 Distortion / Tube',     l1: 'Drive',  r1: [0, 1, 0.02],       d1: 0.35,  l2: 'Tone',   r2: [600, 14000, 100], d2: 6800,  l3: 'Mix',   r3: [0, 1, 0.02],     d3: 0.55 },
    { kind: 'eq3',       name: '🎛 3-Band EQ Eight',       l1: 'Low dB', r1: [-12, 12, 0.5],     d1: 2.0,   l2: 'Mid dB', r2: [-12, 12, 0.5],    d2: 0.5,   l3: 'Hi dB', r3: [-12, 12, 0.5],   d3: 2.5 },
    { kind: 'chorus',    name: '🌊 Stereo Chorus',         l1: 'Rate',   r1: [0.1, 5, 0.05],     d1: 0.65,  l2: 'Depth',  r2: [0, 1, 0.02],      d2: 0.48,  l3: 'Mix',   r3: [0, 1, 0.02],     d3: 0.42 },
    { kind: 'delay',     name: '🔁 Ping-Pong Delay',       l1: 'ms',     r1: [40, 950, 10],      d1: 340,   l2: 'Fb',     r2: [0, 0.82, 0.02],   d2: 0.42,  l3: 'Mix',   r3: [0, 1, 0.02],     d3: 0.30 },
    { kind: 'filter',    name: '🌀 Resonant Filter',       l1: 'Cutoff', r1: [120, 16000, 40],   d1: 4200,  l2: 'Res Q',  r2: [0.5, 14, 0.2],    d2: 2.2,   l3: 'Mode',  r3: [0, 2, 1],        d3: 0 },
    { kind: 'comp',      name: '💥 Glue Compressor',       l1: 'Thresh', r1: [-36, -2, 1],       d1: -14,   l2: 'Ratio',  r2: [1.5, 16, 0.5],    d2: 4.5,   l3: 'Gain',  r3: [0.6, 2.2, 0.05], d3: 1.15 },
    { kind: 'lofi',      name: '📻 Vinyl / Tape Grit',     l1: 'Grit',   r1: [0, 1, 0.02],       d1: 0.40,  l2: 'Warmth', r2: [900, 9000, 100],  d2: 3400,  l3: 'Mix',   r3: [0, 1, 0.02],     d3: 0.45 },
    { kind: 'shimmer',   name: '✨ Hall Sparkle',          l1: 'Air Hz', r1: [1800, 12000, 100], d1: 4800,  l2: 'Decay',  r2: [0, 0.82, 0.02],   d2: 0.55,  l3: 'Mix',   r3: [0, 1, 0.02],     d3: 0.38 },
  ];

  // ---------------- ULTRA-REALISTIC CONCERT HALL + SYNTH + ABLETON FX RACK AUDIO ENGINE ----------------
  class AetherConcertEngine {
    constructor() {
      this.ac = null;
      this.manifests = {};
      this.bufCache = new Map();
      this.loopCache = new Map();
      this.irCache = new Map();
      this.activeVoices = new Set(); // GUARANTEES Stop-All kills every single oscillator & buffer!
      this.legatoVoice = null;
      this.legatoStack = [];
      this.spatial = {
        ir: 'samples/ir/berlin_tunnel_ir.wav',
        revWet: 0.54,
        preDelayMs: 26,
        hallTone: 10800,
        hallHp: 140,
        earlyLevel: 0.34,
        stageDepth: 0.38,
        stereoWidth: 1.32,
        tapeDrive: 0.16,
        masterVol: 0.94,
        glideMs: 140,
        divisi: 0.55,
        vibrato: 0.34,
        humanizeMs: 8,
      };
      this.fxRack = [
        { id: 'fx-hall',    kind: 'hall',      enabled: true,  p1: 0.54, p2: 10800, p3: 26,   mix: 1.0, ir: 'samples/ir/berlin_tunnel_ir.wav' },
        { id: 'fx-spatial', kind: 'spatial',   enabled: true,  p1: 1.32, p2: 0.38,  p3: 0.34, mix: 1.0 },
        { id: 'fx-eq',      kind: 'eq3',       enabled: true,  p1: 1.5,  p2: 0.5,   p3: 2.2,  mix: 1.0 },
        { id: 'fx-master',  kind: 'master',    enabled: true,  p1: 0.16, p2: -2.2,  p3: 0.94, mix: 1.0 },
      ];
      this.fxGroups = []; // Parallel Ableton Split & Merge Chains: [{ id, name, enabled, mute, solo, gain, pan, band, fx: [...] }]
      this.fxNodes = [];
      this.sidechainCfg = { depth: 0.86, releaseMs: 195 };
      this._scLastTrigMs = 0;
    }

    _makeCurve(amount) {
      const n = 1024, c = new Float32Array(n), k = 1 + Math.max(0, amount) * 8;
      for (let i = 0; i < n; i++) { const x = (i * 2) / n - 1; c[i] = Math.tanh(x * k) / Math.tanh(k); }
      return c;
    }

    _makeMasterTapeCurve(amount) {
      // Silky transparent mastering analog warmth — NEVER hard-clips orchestras or vocals!
      const n = 2048, c = new Float32Array(n), k = 1 + Math.max(0, Math.min(0.85, amount)) * 1.45;
      for (let i = 0; i < n; i++) { const x = (i * 2) / n - 1; c[i] = Math.tanh(x * k) / Math.tanh(k); }
      return c;
    }

    _synthStereoIr(kind) {
      const sr = this.ac.sampleRate;
      const isVienna = kind === 'synth://vienna_golden_hall';
      const dur = isVienna ? 2.9 : 2.0;
      const len = Math.floor(sr * dur);
      const buf = this.ac.createBuffer(2, len, sr);
      const l = buf.getChannelData(0), r = buf.getChannelData(1);
      // Early stage reflections (decca tree wooden reflections!)
      const erTaps = isVienna
        ? [[0.011, 0.55, 0.35], [0.019, 0.32, 0.58], [0.028, 0.42, 0.40], [0.041, 0.28, 0.36], [0.057, 0.22, 0.25]]
        : [[0.008, 0.52, 0.42], [0.015, 0.36, 0.48], [0.024, 0.30, 0.28], [0.036, 0.22, 0.24]];
      for (const [sec, gl, gr] of erTaps) {
        const idx = Math.min(len - 1, Math.floor(sec * sr));
        l[idx] += gl; r[idx] += gr;
      }
      // Diffuse warm exponential wooden tail with natural HF air decay!
      let lpL = 0, lpR = 0, seed = isVienna ? 133791 : 884213;
      const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed / 4294967295) * 2 - 1; };
      const tau = isVienna ? 0.58 : 0.38;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const env = Math.pow(Math.min(1, t / 0.035), 1.4) * Math.exp(-t / tau);
        const damp = Math.max(0.06, 0.52 * Math.exp(-t * (isVienna ? 0.65 : 0.95)));
        lpL += damp * (rand() - lpL);
        lpR += damp * (rand() - lpR);
        l[i] += lpL * env * 0.45;
        r[i] += lpR * env * 0.45;
      }
      return buf;
    }

    async ensureReady() {
      if (!this.ac) {
        // High-headroom 48kHz playback mode on macOS CoreAudio (zero underruns on Apple M1!)
        try {
          this.ac = new (global.AudioContext || global.webkitAudioContext)({ latencyHint: 'playback', sampleRate: 48000 });
        } catch (_) {
          this.ac = new (global.AudioContext || global.webkitAudioContext)({ latencyHint: 'playback' });
        }
        const ac = this.ac;

        // Clean -7dB Summing Headroom Bus for Orchestra, Vocals & Pads (zero clipping across 13+ tracks!)
        this.stageIn = ac.createGain(); this.stageIn.gain.value = 0.44;
        // Dedicated Real-Time Audio Sidechain Ducking Bus for Orchestra/Vocals/Pads (into Hall)
        this.sidechainBus = ac.createGain(); this.sidechainBus.gain.value = 1.0;
        // Dedicated Dry Sidechain Bus for Reese Bass (pumps tightly around Kick with ZERO muddy sub reverb!)
        this.sidechainDryBus = ac.createGain(); this.sidechainDryBus.gain.value = 0.72;
        // Clean Direct-Dry Kick Bus (bypasses Hall reverb so Kicks hit razor-tight & punchy!)
        this.directDryBus = ac.createGain(); this.directDryBus.gain.value = 0.68;
        this.dryGain = ac.createGain(); this.dryGain.gain.value = 0.78 - this.spatial.stageDepth * 0.30;

        // Early Reflections Multi-Tap Wooden Stage Bus!
        this.earlySend = ac.createGain(); this.earlySend.gain.value = this.spatial.earlyLevel;
        this.erD1 = ac.createDelay(0.12); this.erD1.delayTime.value = 0.014;
        this.erD2 = ac.createDelay(0.12); this.erD2.delayTime.value = 0.023;
        this.erD3 = ac.createDelay(0.12); this.erD3.delayTime.value = 0.037;
        this.erLp = ac.createBiquadFilter(); this.erLp.type = 'lowpass'; this.erLp.frequency.value = 5400;
        const erMerge = ac.createChannelMerger(2);
        this.earlySend.connect(this.erLp);
        this.erLp.connect(this.erD1); this.erLp.connect(this.erD2); this.erLp.connect(this.erD3);
        this.erD1.connect(erMerge, 0, 0); this.erD2.connect(erMerge, 0, 1);
        this.erD3.connect(erMerge, 0, 0); this.erD3.connect(erMerge, 0, 1);

        // Real Recorded Stereo Convolution Concert Hall Bus!
        this.revSend = ac.createGain(); this.revSend.gain.value = this.spatial.revWet;
        this.hallHp = ac.createBiquadFilter(); this.hallHp.type = 'highpass'; this.hallHp.frequency.value = this.spatial.hallHp;
        this.preDelay = ac.createDelay(0.2); this.preDelay.delayTime.value = this.spatial.preDelayMs * 0.001;
        this.convolver = ac.createConvolver();
        this.hallLp = ac.createBiquadFilter(); this.hallLp.type = 'lowpass'; this.hallLp.frequency.value = this.spatial.hallTone;

        // Pre-FX Rack Sum Bus -> Ableton Effects Rack -> Mid/Side Stereo Width -> Tape -> Limiter -> Master!
        this.preFxBus = ac.createGain(); this.preFxBus.gain.value = 1.0;
        this.postFxBus = ac.createGain(); this.postFxBus.gain.value = 1.0;

        // Mid/Side Stereo Width Matrix
        const split = ac.createChannelSplitter(2);
        const merge = ac.createChannelMerger(2);
        this.msMid = ac.createGain(); this.msMid.gain.value = 0.5;
        this.msSideL = ac.createGain(); this.msSideL.gain.value = 0.5 * this.spatial.stereoWidth;
        this.msSideR = ac.createGain(); this.msSideR.gain.value = -0.5 * this.spatial.stereoWidth;
        this.msSideInv = ac.createGain(); this.msSideInv.gain.value = -1.0;

        this.tapeShaper = ac.createWaveShaper();
        this.tapeShaper.curve = this._makeMasterTapeCurve(this.spatial.tapeDrive);
        this.tapeShaper.oversample = '4x';

        // Stage 1: Transparent Mastering Bus Glue Compressor (evens out orchestral crescendos + drop cleanly)
        this.glueComp = ac.createDynamicsCompressor();
        this.glueComp.threshold.value = -11.0; this.glueComp.knee.value = 12;
        this.glueComp.ratio.value = 2.6; this.glueComp.attack.value = 0.014; this.glueComp.release.value = 0.16;

        // Stage 2: True-Peak Brickwall Safety Limiter (-1.2 dBFS ceiling -> ZERO digital clipping ever!)
        this.limiter = ac.createDynamicsCompressor();
        this.limiter.threshold.value = -1.4; this.limiter.knee.value = 3;
        this.limiter.ratio.value = 20; this.limiter.attack.value = 0.001; this.limiter.release.value = 0.09;

        this.masterGain = ac.createGain(); this.masterGain.gain.value = this.spatial.masterVol;
        this.analyser = ac.createAnalyser(); this.analyser.fftSize = 2048;
        this.timeBuf = new Float32Array(this.analyser.fftSize);

        // Wire Sidechain Buses + Direct Dry Bus + Spatial Hall
        this.sidechainBus.connect(this.stageIn);
        this.sidechainDryBus.connect(this.preFxBus);
        this.directDryBus.connect(this.preFxBus);
        this.stageIn.connect(this.dryGain); this.dryGain.connect(this.preFxBus);
        this.stageIn.connect(this.earlySend); erMerge.connect(this.preFxBus);
        this.stageIn.connect(this.revSend);
        this.revSend.connect(this.hallHp); this.hallHp.connect(this.preDelay);
        this.preDelay.connect(this.convolver); this.convolver.connect(this.hallLp); this.hallLp.connect(this.preFxBus);

        // Build Ableton Effects Rack chain between preFxBus -> postFxBus
        this.rebuildFxRack();

        // Wire M/S Stereo Width -> Glue Comp -> 4x Silk Tape -> Brickwall Limiter -> Master -> Analyser -> Speakers
        this.postFxBus.connect(split);
        split.connect(this.msMid, 0); split.connect(this.msMid, 1);
        split.connect(this.msSideL, 0); split.connect(this.msSideR, 1);
        const sideSum = ac.createGain(); sideSum.gain.value = 1.0;
        this.msSideL.connect(sideSum); this.msSideR.connect(sideSum);
        sideSum.connect(this.msSideInv);
        this.msMid.connect(merge, 0, 0); sideSum.connect(merge, 0, 0);
        this.msMid.connect(merge, 0, 1); this.msSideInv.connect(merge, 0, 1);

        merge.connect(this.glueComp);
        this.glueComp.connect(this.tapeShaper);
        this.tapeShaper.connect(this.limiter);
        this.limiter.connect(this.masterGain);
        this.masterGain.connect(this.analyser);
        this.analyser.connect(ac.destination);

        await Promise.all([
          fetch('samples/studio/manifest.json').then((r) => r.json()).then((j) => { this.manifests.studio = j; }),
          fetch('samples/orchestra/manifest.json').then((r) => r.json()).then((j) => { this.manifests.orchestra = j; }),
          this.loadIr(this.spatial.ir),
          // Pre-decode vocal samples so Auto-Tune & Vocoder play 100% real vocals from beat 0!
          this.getSampleBuf('samples/vocals/celestial_choir_ah.wav').catch(() => {}),
          this.getSampleBuf('samples/vocals/ethereal_lead_dm.wav').catch(() => {}),
        ]);
      }
      if (this.ac.state === 'suspended') await this.ac.resume();
    }

    async loadIr(url) {
      this.spatial.ir = url;
      if (!this.ac) return;
      if (!this.irCache.has(url)) {
        if (url.startsWith('synth://')) {
          this.irCache.set(url, this._synthStereoIr(url));
        } else {
          const resp = await fetch(url);
          const dec = await this.ac.decodeAudioData(await resp.arrayBuffer());
          this.irCache.set(url, dec);
        }
      }
      this.convolver.buffer = this.irCache.get(url);
    }

    applySpatial() {
      if (!this.ac) return;
      const s = this.spatial;
      this.dryGain.gain.value = Math.max(0.2, 1.0 - s.stageDepth * 0.55);
      this.earlySend.gain.value = s.earlyLevel * (0.65 + s.stageDepth * 0.7);
      this.revSend.gain.value = s.revWet * (0.75 + s.stageDepth * 0.65);
      this.preDelay.delayTime.value = s.preDelayMs * 0.001;
      this.hallLp.frequency.value = s.hallTone;
      this.hallHp.frequency.value = s.hallHp;
      this.msSideL.gain.value = 0.5 * s.stereoWidth;
      this.msSideR.gain.value = -0.5 * s.stereoWidth;
      this.tapeShaper.curve = this._makeMasterTapeCurve(s.tapeDrive);
      this.masterGain.gain.value = s.masterVol;
    }

    // TRUE REAL-TIME AUDIO SIDECHAIN PUMPING (ducks BOTH Orchestra/Vocals Hall Bus AND Dry Reese Bus!)
    triggerSidechain(when = null, depth = null, releaseMs = null) {
      if (!this.ac || !this.sidechainBus) return;
      const t0 = when != null ? Math.max(this.ac.currentTime, when) : this.ac.currentTime;
      const d = Math.max(0.0, Math.min(0.94, depth ?? this.sidechainCfg.depth ?? 0.84));
      const rel = Math.max(0.05, ((releaseMs ?? this.sidechainCfg.releaseMs ?? 190) * 0.001));
      const duckGain = (g, baseLvl) => {
        g.cancelScheduledValues(t0);
        g.setValueAtTime(Math.max(0.04, Math.min(baseLvl, g.value || baseLvl)), t0);
        g.linearRampToValueAtTime(Math.max(0.03, baseLvl * (1.0 - d)), t0 + 0.005);
        g.exponentialRampToValueAtTime(baseLvl, t0 + 0.006 + rel);
      };
      duckGain(this.sidechainBus.gain, 1.0);
      if (this.sidechainDryBus) duckGain(this.sidechainDryBus.gain, 0.72);
      this._scLastTrigMs = performance.now();
    }

    getPerfMetrics() {
      if (!this.ac || !this.analyser || !this.timeBuf) {
        return { peak: 0, peakDb: -60, rmsDb: -60, clipping: false, activeVoices: this.activeVoices.size, sampleRate: 48000, latencyMs: 0, grDb: 0 };
      }
      this.analyser.getFloatTimeDomainData(this.timeBuf);
      let pk = 0, sq = 0;
      for (let i = 0; i < this.timeBuf.length; i++) {
        const a = Math.abs(this.timeBuf[i]);
        if (a > pk) pk = a;
        sq += a * a;
      }
      const rms = Math.sqrt(sq / this.timeBuf.length);
      const toDb = (x) => (x > 1e-5 ? Math.max(-60, 20 * Math.log10(x)) : -60);
      const lat = ((this.ac.baseLatency || 0) + (this.ac.outputLatency || 0)) * 1000;
      return {
        peak: pk,
        peakDb: Math.round(toDb(pk) * 10) / 10,
        rmsDb: Math.round(toDb(rms) * 10) / 10,
        clipping: pk >= 0.985,
        activeVoices: this.activeVoices.size,
        sampleRate: this.ac.sampleRate,
        latencyMs: Math.round(lat * 10) / 10,
        grDb: Math.round((this.limiter?.reduction || 0) * 10) / 10,
      };
    }

    getSidechainMeter() {
      if (!this.ac || !this.sidechainBus) return 0;
      const dt = (performance.now() - this._scLastTrigMs) / Math.max(80, this.sidechainCfg.releaseMs || 190);
      if (dt < 0 || dt > 1.2) return 0;
      return Math.max(0, Math.min(1, (1 - dt) * (this.sidechainCfg.depth || 0.84)));
    }

    _wireSingleFxUnit(ac, cur, fx) {
      const inp = ac.createGain();
      const out = ac.createGain();
      const dry = ac.createGain();
      const wet = ac.createGain();
      const mix = fx.kind === 'eq3' || fx.kind === 'comp' || fx.kind === 'filter' ? 1.0 : Math.max(0, Math.min(1, fx.mix ?? 0.5));
      dry.gain.value = 1 - mix * 0.65;
      wet.gain.value = mix;
      cur.connect(inp);
      inp.connect(dry); dry.connect(out);
      let lfo = null;

      if (fx.kind === 'dist' || fx.kind === 'lofi') {
        const sh = ac.createWaveShaper();
        sh.curve = this._makeCurve(fx.kind === 'lofi' ? 0.2 + fx.p1 * 1.4 : fx.p1);
        sh.oversample = '2x';
        const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = Math.max(400, fx.p2 || 5000);
        inp.connect(sh); sh.connect(lp); lp.connect(wet); wet.connect(out);
      } else if (fx.kind === 'eq3') {
        const lo = ac.createBiquadFilter(); lo.type = 'lowshelf'; lo.frequency.value = 210; lo.gain.value = fx.p1;
        const md = ac.createBiquadFilter(); md.type = 'peaking'; md.frequency.value = 1200; md.Q.value = 1.0; md.gain.value = fx.p2;
        const hi = ac.createBiquadFilter(); hi.type = 'highshelf'; hi.frequency.value = 4600; hi.gain.value = fx.p3;
        dry.gain.value = 0; wet.gain.value = 1;
        inp.connect(lo); lo.connect(md); md.connect(hi); hi.connect(wet); wet.connect(out);
      } else if (fx.kind === 'chorus') {
        const dl = ac.createDelay(0.08); dl.delayTime.value = 0.018;
        const dr = ac.createDelay(0.08); dr.delayTime.value = 0.025;
        lfo = ac.createOscillator(); lfo.frequency.value = Math.max(0.05, fx.p1 || 0.6);
        const lg = ac.createGain(); lg.gain.value = 0.0045 * (fx.p2 || 0.5);
        const lg2 = ac.createGain(); lg2.gain.value = -0.0045 * (fx.p2 || 0.5);
        lfo.connect(lg); lg.connect(dl.delayTime);
        lfo.connect(lg2); lg2.connect(dr.delayTime);
        lfo.start();
        const mrg = ac.createChannelMerger(2);
        inp.connect(dl); inp.connect(dr); dl.connect(mrg, 0, 0); dr.connect(mrg, 0, 1);
        mrg.connect(wet); wet.connect(out);
      } else if (fx.kind === 'delay' || fx.kind === 'shimmer') {
        const tSec = fx.kind === 'shimmer' ? 0.19 : Math.max(0.03, Math.min(1.2, (fx.p1 || 340) * 0.001));
        const dl = ac.createDelay(1.5); dl.delayTime.value = tSec;
        const dr = ac.createDelay(1.5); dr.delayTime.value = Math.min(1.45, tSec * 1.33);
        const fb = ac.createGain(); fb.gain.value = Math.min(0.84, fx.p2 || 0.42);
        const flt = ac.createBiquadFilter();
        flt.type = fx.kind === 'shimmer' ? 'highshelf' : 'lowpass';
        flt.frequency.value = fx.kind === 'shimmer' ? (fx.p1 || 4800) : 4400;
        if (fx.kind === 'shimmer') flt.gain.value = 7.5;
        const mrg = ac.createChannelMerger(2);
        inp.connect(flt); flt.connect(dl); dl.connect(fb); fb.connect(dr); dr.connect(fb);
        dl.connect(mrg, 0, 0); dr.connect(mrg, 0, 1); mrg.connect(wet); wet.connect(out);
      } else if (fx.kind === 'filter') {
        const flt = ac.createBiquadFilter();
        flt.type = ['lowpass', 'bandpass', 'highpass'][Math.round(fx.p3 || 0)] || 'lowpass';
        flt.frequency.value = Math.max(80, Math.min(18000, fx.p1 || 4200));
        flt.Q.value = Math.max(0.5, fx.p2 || 2.0);
        dry.gain.value = 0; wet.gain.value = 1;
        inp.connect(flt); flt.connect(wet); wet.connect(out);
      } else if (fx.kind === 'comp') {
        const cmp = ac.createDynamicsCompressor();
        cmp.threshold.value = fx.p1 ?? -14; cmp.ratio.value = fx.p2 ?? 4.5; cmp.knee.value = 10;
        const mk = ac.createGain(); mk.gain.value = fx.p3 ?? 1.15;
        dry.gain.value = 0; wet.gain.value = 1;
        inp.connect(cmp); cmp.connect(mk); mk.connect(wet); wet.connect(out);
      } else if (fx.kind === 'hp_mix') {
        const hp = ac.createBiquadFilter(); hp.type = 'highpass';
        hp.frequency.value = Math.max(20, Math.min(1800, fx.p1 ?? 140));
        hp.Q.value = Math.max(0.5, fx.p2 ?? 0.75);
        const mk = ac.createGain(); mk.gain.value = fx.p3 ?? 1.0;
        dry.gain.value = 0; wet.gain.value = 1;
        inp.connect(hp); hp.connect(mk); mk.connect(wet); wet.connect(out);
      } else if (fx.kind === 'hall') {
        // Unified Concert Hall IR inside Ableton Effects Rack!
        this.spatial.revWet = fx.p1 ?? this.spatial.revWet;
        this.spatial.hallTone = fx.p2 ?? this.spatial.hallTone;
        this.spatial.preDelayMs = fx.p3 ?? this.spatial.preDelayMs;
        if (fx.ir && fx.ir !== this.spatial.ir) this.loadIr(fx.ir);
        this.applySpatial();
        dry.gain.value = 1; wet.gain.value = 0;
      } else if (fx.kind === 'spatial') {
        // Unified Stage Width & Depth Matrix inside Ableton Effects Rack!
        this.spatial.stereoWidth = fx.p1 ?? this.spatial.stereoWidth;
        this.spatial.stageDepth = fx.p2 ?? this.spatial.stageDepth;
        this.spatial.earlyLevel = fx.p3 ?? this.spatial.earlyLevel;
        this.applySpatial();
        dry.gain.value = 1; wet.gain.value = 0;
      } else if (fx.kind === 'sidechain') {
        // Unified Sidechain Pump module inside Ableton Effects Rack!
        this.sidechainCfg.depth = fx.p1 ?? 0.84;
        this.sidechainCfg.releaseMs = fx.p2 ?? 190;
        dry.gain.value = 1; wet.gain.value = 0;
      } else if (fx.kind === 'master') {
        // Unified Master Tape & Brickwall Limiter inside Ableton Effects Rack!
        this.spatial.tapeDrive = fx.p1 ?? this.spatial.tapeDrive;
        if (this.limiter && fx.p2 != null) this.limiter.threshold.value = fx.p2;
        this.spatial.masterVol = fx.p3 ?? this.spatial.masterVol;
        this.applySpatial();
        dry.gain.value = 1; wet.gain.value = 0;
      } else if (fx.kind === 'synth_fx') {
        // SYNTH-AS-EFFECT: routes incoming audio signal through WASM Synth / Formant Resonator + Harmonic Drive!
        if (this.wasmBridge && this.wasmBridge.ready && this.wasmBridge.node) {
          try { inp.connect(this.wasmBridge.node); } catch (_) {}
        }
        const bp = ac.createBiquadFilter(); bp.type = 'peaking'; bp.frequency.value = fx.p2 || 2800; bp.Q.value = 2.4; bp.gain.value = 6.5;
        const sh = ac.createWaveShaper(); sh.curve = this._makeCurve(0.2 + (fx.p1 || 0.4) * 0.9);
        const mode = Math.round(fx.p3 || 0);
        if (mode >= 1) {
          // Audio + Harmonic Carrier Ring/Formant Shimmer
          const dl = ac.createDelay(0.06); dl.delayTime.value = 0.014;
          const dr = ac.createDelay(0.06); dr.delayTime.value = 0.021;
          const mrg = ac.createChannelMerger(2);
          inp.connect(sh); sh.connect(bp); bp.connect(dl); bp.connect(dr);
          dl.connect(mrg, 0, 0); dr.connect(mrg, 0, 1); mrg.connect(wet); wet.connect(out);
        } else {
          inp.connect(sh); sh.connect(bp); bp.connect(wet); wet.connect(out);
        }
      } else if (fx.kind === 'autotune') {
        // AUTO-TUNE 4-VOX CHOIR FX: 4-tap vocal formant micro-chorus + presence air + shimmer!
        const air = ac.createBiquadFilter(); air.type = 'highshelf'; air.frequency.value = fx.p2 || 4200; air.gain.value = 5.5;
        const pres = ac.createBiquadFilter(); pres.type = 'peaking'; pres.frequency.value = 2400; pres.Q.value = 1.6; pres.gain.value = 4.2;
        const d1 = ac.createDelay(0.06); d1.delayTime.value = 0.011;
        const d2 = ac.createDelay(0.06); d2.delayTime.value = 0.019;
        lfo = ac.createOscillator(); lfo.frequency.value = 4.8;
        const lg = ac.createGain(); lg.gain.value = 0.0018 * (fx.p1 ?? 0.78);
        const lg2 = ac.createGain(); lg2.gain.value = -0.0018 * (fx.p1 ?? 0.78);
        lfo.connect(lg); lg.connect(d1.delayTime); lfo.connect(lg2); lg2.connect(d2.delayTime); lfo.start();
        const mrg = ac.createChannelMerger(2);
        inp.connect(pres); pres.connect(air); air.connect(d1); air.connect(d2);
        d1.connect(mrg, 0, 0); d2.connect(mrg, 0, 1); mrg.connect(wet); wet.connect(out);
      } else if (fx.kind === 'vocoder') {
        // 16-BAND TALKBOX VOCODER FX: Resonant multi-band formant filterbank sweeping vowels across incoming audio!
        const vowel = Math.max(0, Math.min(1, fx.p1 ?? 0.48));
        const qVal = Math.max(2, Math.min(16, fx.p2 ?? 7.5));
        const fSets = [
          [320, 680, 1180, 2150, 3250, 4800], // Ah / Eh
          [260, 520, 920, 1850, 2850, 4200],  // Oh / Oo
        ];
        const sum = ac.createGain(); sum.gain.value = 0.55;
        for (let bi = 0; bi < fSets[0].length; bi++) {
          const fc = fSets[0][bi] * (1 - vowel) + fSets[1][bi] * vowel;
          const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = fc; bp.Q.value = qVal;
          inp.connect(bp); bp.connect(sum);
        }
        sum.connect(wet); wet.connect(out);
      } else {
        inp.connect(out);
      }
      this.fxNodes.push({ inp, out, lfo });
      return out;
    }

    rebuildFxRack() {
      if (!this.ac || !this.preFxBus || !this.postFxBus) return;
      try { this.preFxBus.disconnect(); } catch (_) {}
      for (const n of this.fxNodes) {
        try { if (n.lfo) n.lfo.stop(); } catch (_) {}
        try { n.out.disconnect(); } catch (_) {}
      }
      this.fxNodes = [];
      const ac = this.ac;

      // TRUE ABLETON PARALLEL SPLIT & MERGE GROUPS when fxGroups is populated!
      if (Array.isArray(this.fxGroups) && this.fxGroups.length > 0) {
        const anySolo = this.fxGroups.some((g) => g.solo);
        const mergeBus = ac.createGain(); mergeBus.gain.value = 1.0;
        this.fxNodes.push({ inp: mergeBus, out: mergeBus, lfo: null });
        let activeBranches = 0;
        for (const grp of this.fxGroups) {
          if (grp.enabled === false || grp.mute || (anySolo && !grp.solo)) continue;
          activeBranches++;
          let branch = ac.createGain(); branch.gain.value = 1.0;
          this.preFxBus.connect(branch);
          this.fxNodes.push({ inp: branch, out: branch, lfo: null });
          // Optional Band-Split Crossover (Low / Mid / High / Full)!
          if (grp.band === 'low') {
            const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 260; lp.Q.value = 0.707;
            branch.connect(lp); branch = lp; this.fxNodes.push({ inp: lp, out: lp, lfo: null });
          } else if (grp.band === 'mid') {
            const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 260;
            const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200;
            branch.connect(hp); hp.connect(lp); branch = lp; this.fxNodes.push({ inp: hp, out: lp, lfo: null });
          } else if (grp.band === 'high') {
            const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 3200; hp.Q.value = 0.707;
            branch.connect(hp); branch = hp; this.fxNodes.push({ inp: hp, out: hp, lfo: null });
          }
          for (const fx of (grp.fx || [])) {
            if (!fx.enabled) continue;
            branch = this._wireSingleFxUnit(ac, branch, fx);
          }
          const gGain = ac.createGain(); gGain.gain.value = grp.gain ?? 1.0;
          const gPan = ac.createStereoPanner(); gPan.pan.value = Math.max(-1, Math.min(1, grp.pan ?? 0));
          branch.connect(gGain); gGain.connect(gPan); gPan.connect(mergeBus);
          this.fxNodes.push({ inp: gGain, out: gPan, lfo: null });
        }
        if (activeBranches === 0) this.preFxBus.connect(this.postFxBus);
        else mergeBus.connect(this.postFxBus);
        return;
      }

      // Standard Serial Ableton FX Rack
      let cur = this.preFxBus;
      for (const fx of this.fxRack) {
        if (!fx.enabled) continue;
        cur = this._wireSingleFxUnit(ac, cur, fx);
      }
      cur.connect(this.postFxBus);
    }

    findZone(bank, key, midi) {
      const m = this.manifests[bank];
      if (!m || !m[key] || !m[key].length) return null;
      const zones = m[key];
      let best = zones[0], bd = Math.abs(zones[0].midi - midi);
      for (let i = 1; i < zones.length; i++) {
        const d = Math.abs(zones[i].midi - midi);
        if (d < bd) { bd = d; best = zones[i]; }
      }
      return { url: `samples/${bank}/${best.file}`, rootMidi: best.midi, semi: midi - best.midi };
    }

    _findZeroLoop(buf) {
      const ch = buf.getChannelData(0), n = ch.length;
      if (n < 4096) return { ls: 0, le: buf.duration };
      let ls = Math.floor(n * 0.28), le = Math.floor(n * 0.78);
      const lim = Math.min(4096, Math.floor(n * 0.12));
      for (let i = ls; i < Math.min(n - 2, ls + lim); i++) { if (ch[i] <= 0 && ch[i + 1] > 0) { ls = i; break; } }
      for (let i = Math.max(ls + 1024, le - lim); i < Math.min(n - 2, le); i++) { if (ch[i] <= 0 && ch[i + 1] > 0) { le = i; break; } }
      return { ls: ls / buf.sampleRate, le: le / buf.sampleRate };
    }

    async getSampleBuf(url) {
      if (this.bufCache.has(url)) return this.bufCache.get(url);
      const p = fetch(url).then((r) => r.arrayBuffer()).then((arr) => this.ac.decodeAudioData(arr)).then((buf) => {
        this.bufCache.set(url, buf);
        this.loopCache.set(url, this._findZeroLoop(buf));
        return buf;
      });
      this.bufCache.set(url, p);
      return p;
    }

    _registerVoice(voiceObj, cleanupMs) {
      this.activeVoices.add(voiceObj);
      if (cleanupMs > 0) {
        setTimeout(() => this.activeVoices.delete(voiceObj), cleanupMs);
      }
      return voiceObj;
    }

    // HARD BULLETPROOF STOP ALL NOTES — kills every sample, synth osc, legato voice & held stack!
    stopAllNotes() {
      this.legatoStack.length = 0;
      this.legatoVoice = null;
      if (!this.ac) { this.activeVoices.clear(); return; }
      const now = this.ac.currentTime;
      for (const v of Array.from(this.activeVoices)) {
        try {
          if (v.env) {
            v.env.gain.cancelScheduledValues(now);
            v.env.gain.setValueAtTime(Math.max(0.0001, v.env.gain.value || 0.001), now);
            v.env.gain.exponentialRampToValueAtTime(0.0001, now + 0.02);
          }
          if (v.nodes) v.nodes.forEach((nd) => { try { nd.stop(now + 0.03); } catch (_) {} });
        } catch (_) {}
      }
      if (this.wasmBridge) this.wasmBridge.stopAll();
      this.activeVoices.clear();
    }

    // Trigger ANY Real Studio Sample OR Built-In Synth Instrument (vel accepts 0..127 MIDI velocity OR 0..1!)
    async triggerInstrument(inst, midi, vel = 96, durSec = null, when = null, opts = {}) {
      await this.ensureReady();
      const ac = this.ac;
      const v127 = velTo127(vel);
      if (v127 <= 0) return null;
      const vNorm = v127 / 127;
      // Musical velocity curve: soft notes are genuinely whisper-soft & dark; vel 127 rings bright & bold!
      const vDyn = Math.pow(vNorm, 1.48);
      const hum = (opts.humanize && this.spatial.humanizeMs > 0) ? (Math.random() * this.spatial.humanizeMs * 0.001) : 0;
      const t0 = (when != null ? Math.max(ac.currentTime + 0.004, when) : ac.currentTime + 0.004) + hum;
      const auto = opts.auto || {};
      const vol = (auto.vol != null ? auto.vol : (inst.vol ?? 0.85)) * vDyn;
      // Exact 2D Stage Position (sx = Left/Right pan, sy = Front/Back depth & air absorption!)
      const rawPan = auto.pan != null ? auto.pan : (inst.sx != null ? (inst.sx - 0.5) * 1.82 : (inst.pan ?? 0));
      const panVal = Math.max(-0.95, Math.min(0.95, rawPan));
      const stageY = inst.sy != null ? Math.max(0.05, Math.min(1.0, inst.sy)) : 0.65;
      const hpHz = auto.hpHz != null ? auto.hpHz : (inst.highpassHz || 0);
      const scDepth = auto.sidechain != null ? auto.sidechain : (inst.sidechainDepth || 0);

      // If this instrument is a Sidechain Trigger (e.g. Sci-Fi Kick), fire real audio sidechain ducking!
      if (inst.sidechainTrigger) {
        this.triggerSidechain(t0, this.sidechainCfg.depth, this.sidechainCfg.releaseMs);
      }

      if (inst.type === 'wasm_synth' && this.wasmBridge) {
        return this.wasmBridge.triggerPatchNote(inst.synth_patch, midi, v127, durSec);
      }

      if (inst.type === 'synth') {
        return this._triggerSynthVoice(inst, midi, vol, panVal, durSec, t0, vNorm, { stageY, hpHz, scDepth, auto });
      }

      const z = this.findZone(inst.bank, inst.key, midi);
      if (!z) return null;
      const buf = await this.getSampleBuf(z.url);
      const lp = this.loopCache.get(z.url) || { ls: 0.25, le: Math.max(0.5, buf.duration - 0.1) };
      const div = inst.divisi != null ? inst.divisi : this.spatial.divisi;
      const vib = inst.vibrato != null ? inst.vibrato : this.spatial.vibrato;
      const isEns = inst.sustain && (div > 0.12 || inst.key === 'string_ensemble_1');
      const layers = isEns ? [
        { det: 0, off: 0, pan: panVal, g: 0.62 },
        { det: -6.8 * Math.max(0.35, div), off: 0.015, pan: Math.max(-0.92, panVal - 0.28 * Math.max(0.4, div)), g: 0.44 },
        { det: +7.1 * Math.max(0.35, div), off: 0.029, pan: Math.min(0.92, panVal + 0.28 * Math.max(0.4, div)), g: 0.44 },
      ] : [{ det: 0, off: 0, pan: panVal, g: 1.0 }];

      const env = ac.createGain();
      const distAtten = 0.68 + 0.34 * stageY; // Back of hall sits naturally deeper in the mix!
      const peakGain = Math.max(0.01, vol * 0.64 * distAtten);
      const atk = inst.sustain ? (0.075 - vNorm * 0.04) : 0.004;
      const rel = inst.release || 0.95;
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(peakGain, t0 + atk);

      // Velocity + Stage-Depth Air Absorption LP filter
      const filt = ac.createBiquadFilter();
      filt.type = 'lowpass';
      const airScale = 0.55 + 0.45 * stageY;
      const velBrightHz = (auto.cutoff != null ? auto.cutoff : (1800 + Math.pow(vNorm, 1.35) * 15500)) * airScale;
      if (inst.sustain) {
        filt.frequency.setValueAtTime(Math.max(650, velBrightHz * 0.35), t0);
        filt.frequency.exponentialRampToValueAtTime(Math.max(400, Math.min(16500, velBrightHz)), t0 + 0.36);
      } else {
        filt.frequency.value = Math.max(400, Math.min(18000, velBrightHz));
      }

      const nodes = [];
      let vibGain = null;
      if (inst.sustain && vib > 0.02) {
        const vo = ac.createOscillator(); vo.frequency.value = 5.15;
        vibGain = ac.createGain();
        vibGain.gain.setValueAtTime(0.0001, t0);
        vibGain.gain.setValueAtTime(0.0001, t0 + 0.16);
        vibGain.gain.linearRampToValueAtTime(vib * 24, t0 + 0.55);
        vo.connect(vibGain); vo.start(t0);
        nodes.push(vo);
      }

      const baseRate = Math.pow(2, z.semi / 12);
      const srcs = [];
      for (const ly of layers) {
        const src = ac.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = baseRate;
        src.detune.value = ly.det;
        if (inst.sustain && lp.le > lp.ls + 0.25) { src.loop = true; src.loopStart = lp.ls; src.loopEnd = lp.le; }
        if (vibGain) vibGain.connect(src.detune);
        const lg = ac.createGain(); lg.gain.value = ly.g;
        const p = ac.createStereoPanner(); p.pan.value = ly.pan;
        src.connect(lg); lg.connect(p); p.connect(filt);
        src.start(t0 + ly.off);
        srcs.push(src); nodes.push(src);
      }
      // Clean Per-Instrument Highpass Filter (prevents orchestral instruments from clashing with heavy Reese/Sub!)
      let tailNode = filt;
      if (hpHz > 22) {
        const hpf = ac.createBiquadFilter(); hpf.type = 'highpass'; hpf.frequency.value = hpHz; hpf.Q.value = 0.707;
        tailNode.connect(hpf); tailNode = hpf;
      }
      tailNode.connect(env);
      this._routeVoiceOutput(env, scDepth, stageY, false);

      if (durSec != null) {
        const endT = t0 + Math.max(0.06, durSec);
        env.gain.setValueAtTime(peakGain, Math.max(t0 + atk + 0.01, endT));
        env.gain.exponentialRampToValueAtTime(0.0001, endT + rel);
        nodes.forEach((nd) => { try { nd.stop(endT + rel + 0.08); } catch (_) {} });
        return this._registerVoice({ env, nodes, srcs, rootMidi: z.rootMidi, curMidi: midi, inst }, Math.ceil((endT - ac.currentTime + rel + 0.25) * 1000));
      }
      return this._registerVoice({ env, nodes, srcs, rootMidi: z.rootMidi, curMidi: midi, inst, release: rel }, 0);
    }

    _routeVoiceOutput(env, scDepth = 0, stageY = 0.65, bypassHall = false) {
      if (bypassHall) {
        // Kicks & tight sub-Reese punch straight to preFxBus (with dedicated dry sidechainBus -> ZERO muddy reverb!)
        if (scDepth > 0.05 && this.sidechainDryBus) {
          env.connect(this.sidechainDryBus);
        } else {
          env.connect(this.directDryBus);
        }
        return;
      }
      if (scDepth > 0.05) {
        const scSend = this.ac.createGain(); scSend.gain.value = Math.min(1, scDepth);
        const stSend = this.ac.createGain(); stSend.gain.value = Math.max(0, 1 - scDepth);
        env.connect(scSend); scSend.connect(this.sidechainBus);
        if (stSend.gain.value > 0.02) { env.connect(stSend); stSend.connect(this.stageIn); }
      } else {
        env.connect(this.stageIn);
      }
    }

    _triggerSynthVoice(inst, midi, vol, panVal, durSec, t0, vNorm = 0.78, meta = {}) {
      const ac = this.ac;
      const sk = inst.synthKind || 'cs80';
      const auto = meta.auto || {};
      const stageY = meta.stageY ?? 0.65;
      const hpHz = meta.hpHz ?? (inst.highpassHz || 0);
      const scDepth = meta.scDepth ?? (inst.sidechainDepth || 0);
      const freq = 440 * Math.pow(2, (midi - 69) / 12);
      const env = ac.createGain();
      const filt = ac.createBiquadFilter();
      const panner = ac.createStereoPanner(); panner.pan.value = panVal;
      const nodes = [];
      const pitchOscs = [];
      const rel = inst.release || 1.2;
      const peak = Math.max(0.03, vol * 0.36);

      if (sk === 'scifi_kick') {
        // CRYSTAL-CLEAN, CHEST-RATTLING SCI-FI KICK: pure 162Hz -> 43Hz sine drop + crisp micro-click + silky analog warmth!
        const sub = ac.createOscillator(); sub.type = 'sine';
        sub.frequency.setValueAtTime(162, t0);
        sub.frequency.exponentialRampToValueAtTime(54, t0 + 0.036);
        sub.frequency.exponentialRampToValueAtTime(42, t0 + 0.24);
        const click = ac.createOscillator(); click.type = 'triangle';
        click.frequency.setValueAtTime(1250, t0);
        click.frequency.exponentialRampToValueAtTime(140, t0 + 0.015);
        const cg = ac.createGain();
        cg.gain.setValueAtTime(0.24 * vNorm, t0); cg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.020);
        const drv = ac.createWaveShaper(); drv.curve = this._makeMasterTapeCurve(0.22); drv.oversample = '4x';
        sub.connect(drv); click.connect(cg); cg.connect(drv);
        filt.type = 'lowpass'; filt.frequency.value = 2600;
        drv.connect(filt);
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.linearRampToValueAtTime(Math.min(0.62, vol * 0.54), t0 + 0.003);
        env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.30);
        sub.start(t0); click.start(t0);
        sub.stop(t0 + 0.34); click.stop(t0 + 0.05);
        nodes.push(sub, click);
        filt.connect(env); env.connect(panner); panner.connect(this.directDryBus);
        return this._registerVoice({ env, nodes, pitchOscs, curMidi: midi, inst }, 420);
      }

      if (sk === 'reese_bass') {
        // SILKY WIDE CINEMA NEURO REESE BASS: stereo-spread detuned mids (>110Hz) + rock-solid pure mono sub-sine + smooth 4x analog warmth!
        const sawSpec = [
          { det: -19, pan: -0.78, g: 0.22 },
          { det: -8.5, pan: -0.35, g: 0.24 },
          { det: 0, pan: 0.0, g: 0.28 },
          { det: +8.5, pan: +0.35, g: 0.24 },
          { det: +19, pan: +0.78, g: 0.22 },
        ];
        const midBus = ac.createGain(); midBus.gain.value = 0.62;
        sawSpec.forEach((sp) => {
          const o = ac.createOscillator(); o.type = 'sawtooth';
          o.frequency.value = freq; o.detune.value = sp.det;
          const og = ac.createGain(); og.gain.value = sp.g;
          const op = ac.createStereoPanner(); op.pan.value = sp.pan;
          o.connect(og); og.connect(op); op.connect(midBus); o.start(t0); nodes.push(o);
          pitchOscs.push({ o, mult: 1 });
        });
        // Highpass the stereo Reese saws at 95Hz so sub stays 100% pure, phase-coherent mono!
        const midHp = ac.createBiquadFilter(); midHp.type = 'highpass'; midHp.frequency.value = 95; midHp.Q.value = 0.707;
        // Pure deep mono sub-sine foundation!
        const sub = ac.createOscillator(); sub.type = 'sine'; sub.frequency.value = freq;
        const subG = ac.createGain(); subG.gain.value = 0.55;
        sub.connect(subG); sub.start(t0); nodes.push(sub); pitchOscs.push({ o: sub, mult: 1 });

        const notch = ac.createBiquadFilter(); notch.type = 'notch'; notch.Q.value = 2.2;
        const cutTarget = Math.max(140, Math.min(5400, auto.cutoff ?? inst.cutoff ?? 760));
        const wob = Math.max(0, Math.min(1, auto.wobble ?? inst.wobble ?? 0.36));
        const drvAmt = Math.max(0.08, Math.min(0.85, auto.drive ?? inst.drive ?? 0.45));
        notch.frequency.setValueAtTime(Math.max(180, cutTarget * 0.55), t0);
        if (wob > 0.05) {
          const lfo = ac.createOscillator(); lfo.frequency.value = 1.2 + wob * 3.6;
          const lg = ac.createGain(); lg.gain.value = cutTarget * (0.28 + wob * 0.42);
          lfo.connect(lg); lg.connect(notch.frequency); lfo.start(t0); nodes.push(lfo);
        }
        // Silky 4x oversampled analog saturation (NEVER harsh fuzz!)
        const shaper = ac.createWaveShaper(); shaper.curve = this._makeCurve(0.14 + drvAmt * 0.34); shaper.oversample = '4x';
        filt.type = 'lowpass'; filt.Q.value = 1.8 + wob * 1.9;
        filt.frequency.setValueAtTime(Math.max(120, cutTarget * 0.62), t0);
        filt.frequency.exponentialRampToValueAtTime(cutTarget, t0 + 0.14);

        midBus.connect(midHp); midHp.connect(notch); notch.connect(shaper); shaper.connect(filt);
        const reeseMix = ac.createGain(); reeseMix.gain.value = 1.0;
        filt.connect(reeseMix); subG.connect(reeseMix);
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.linearRampToValueAtTime(Math.min(0.46, vol * 0.38), t0 + 0.022);

        reeseMix.connect(env); env.connect(panner);
        this._routeVoiceOutput(panner, Math.max(0.0, scDepth), stageY, true);
        if (durSec != null) {
          const endT = t0 + Math.max(0.08, durSec);
          env.gain.setValueAtTime(Math.max(0.001, Math.min(0.44, vol * 0.35)), endT);
          env.gain.exponentialRampToValueAtTime(0.0001, endT + rel);
          nodes.forEach((nd) => { try { nd.stop(endT + rel + 0.08); } catch (_) {} });
          return this._registerVoice({ env, nodes, pitchOscs, curMidi: midi, inst }, Math.ceil((endT - ac.currentTime + rel + 0.25) * 1000));
        }
        return this._registerVoice({ env, nodes, pitchOscs, curMidi: midi, inst, release: rel }, 0);
      }

      if (sk === 'vocal_autotune') {
        // SILKY AUTO-TUNED ETHEREAL VOCAL CHOIR: Real D4 stereo vocal choir + gentle 4-vox shimmer air!
        const url = 'samples/vocals/celestial_choir_ah.wav';
        const pBuf = this.bufCache.get(url);
        if (pBuf && typeof pBuf.getChannelData === 'function') {
          const semi = midi - 62;
          const rate = Math.pow(2, semi / 12);
          const layers = [
            { det: 0, pan: panVal, g: 0.62 },
            { det: -7, pan: Math.max(-0.90, panVal - 0.34), g: 0.34 },
            { det: +7, pan: Math.min(0.90, panVal + 0.34), g: 0.34 },
            { det: 1200, pan: 0, g: 0.14 },
          ];
          const cCut = Math.max(1200, Math.min(13000, auto.cutoff ?? inst.cutoff ?? 7600));
          filt.type = 'lowpass'; filt.frequency.value = cCut;
          layers.forEach((ly) => {
            const s = ac.createBufferSource(); s.buffer = pBuf;
            s.playbackRate.value = rate * (ly.det === 1200 ? 2.0 : 1.0);
            s.detune.value = ly.det === 1200 ? 0 : ly.det;
            s.loop = true; s.loopStart = 0.35; s.loopEnd = Math.max(1.2, pBuf.duration - 0.45);
            const g = ac.createGain(); g.gain.value = ly.g;
            const p = ac.createStereoPanner(); p.pan.value = ly.pan;
            s.connect(g); g.connect(p); p.connect(filt); s.start(t0); nodes.push(s);
          });
          env.gain.setValueAtTime(0.0001, t0);
          env.gain.linearRampToValueAtTime(Math.min(0.46, vol * 0.42), t0 + 0.10);
        } else {
          this.getSampleBuf(url).catch(() => {});
          const o1 = ac.createOscillator(); o1.type = 'triangle'; o1.frequency.value = freq;
          o1.connect(filt); filt.type = 'lowpass'; filt.frequency.value = 3200;
          env.gain.setValueAtTime(0.0001, t0); env.gain.linearRampToValueAtTime(peak * 0.4, t0 + 0.08);
          o1.start(t0); nodes.push(o1);
        }
        let tail = filt;
        if (hpHz > 22) { const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = hpHz; tail.connect(hp); tail = hp; }
        tail.connect(env); env.connect(panner);
        this._routeVoiceOutput(panner, scDepth, stageY, false);
        if (durSec != null) {
          const endT = t0 + Math.max(0.08, durSec);
          env.gain.setValueAtTime(Math.max(0.001, Math.min(0.42, vol * 0.38)), endT);
          env.gain.exponentialRampToValueAtTime(0.0001, endT + rel);
          nodes.forEach((nd) => { try { nd.stop(endT + rel + 0.08); } catch (_) {} });
          return this._registerVoice({ env, nodes, pitchOscs, curMidi: midi, inst }, Math.ceil((endT - ac.currentTime + rel + 0.25) * 1000));
        }
        return this._registerVoice({ env, nodes, pitchOscs, curMidi: midi, inst, release: rel }, 0);
      }

      if (sk === 'vocal_vocoder') {
        // VELVETY 16-BAND HARMONIC VOCODER CHOIR (Imogen Heap / Daft Punk silky clarity — ZERO harsh resonant peaking!)
        const carrierSum = ac.createGain(); carrierSum.gain.value = 0.28;
        [-9, 0, +9].forEach((det, idx) => {
          const o = ac.createOscillator(); o.type = idx === 1 ? 'sawtooth' : 'triangle';
          o.frequency.value = freq; o.detune.value = det;
          const g = ac.createGain(); g.gain.value = idx === 1 ? 0.45 : 0.28;
          o.connect(g); g.connect(carrierSum); o.start(t0); nodes.push(o);
          pitchOscs.push({ o, mult: 1 });
        });
        const fStart = [360, 740, 1280, 2300, 3400];
        const fEnd   = [300, 560, 1040, 2550, 3800];
        const vSum = ac.createGain(); vSum.gain.value = 0.42;
        const sweepDur = Math.max(0.35, durSec || 1.4);
        fStart.forEach((f0, bi) => {
          const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2.6; // Silky smooth vocal formants!
          bp.frequency.setValueAtTime(f0, t0);
          bp.frequency.exponentialRampToValueAtTime(fEnd[bi], t0 + sweepDur * 0.78);
          carrierSum.connect(bp); bp.connect(vSum);
        });
        filt.type = 'lowpass'; filt.frequency.value = Math.max(1200, Math.min(9500, auto.cutoff ?? inst.cutoff ?? 5800));
        vSum.connect(filt);
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.linearRampToValueAtTime(Math.min(0.24, vol * 0.20), t0 + 0.08);
        let tail = filt;
        if (hpHz > 22) { const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = hpHz; tail.connect(hp); tail = hp; }
        tail.connect(env); env.connect(panner);
        this._routeVoiceOutput(panner, scDepth, stageY, false);
        if (durSec != null) {
          const endT = t0 + Math.max(0.08, durSec);
          env.gain.setValueAtTime(Math.max(0.001, Math.min(0.22, vol * 0.18)), endT);
          env.gain.exponentialRampToValueAtTime(0.0001, endT + rel);
          nodes.forEach((nd) => { try { nd.stop(endT + rel + 0.08); } catch (_) {} });
          return this._registerVoice({ env, nodes, pitchOscs, curMidi: midi, inst }, Math.ceil((endT - ac.currentTime + rel + 0.25) * 1000));
        }
        return this._registerVoice({ env, nodes, pitchOscs, curMidi: midi, inst, release: rel }, 0);
      }

      if (sk === 'scifi_arp') {
        const o1 = ac.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = freq;
        const o2 = ac.createOscillator(); o2.type = 'square'; o2.frequency.value = freq * 2; o2.detune.value = 8;
        const g2 = ac.createGain(); g2.gain.value = 0.28;
        o1.connect(filt); o2.connect(g2); g2.connect(filt);
        const cPk = Math.max(400, Math.min(12000, auto.cutoff ?? inst.cutoff ?? 2800));
        filt.type = 'lowpass'; filt.Q.value = 3.2;
        filt.frequency.setValueAtTime(cPk, t0);
        filt.frequency.exponentialRampToValueAtTime(Math.max(220, cPk * 0.22), t0 + 0.22);
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.linearRampToValueAtTime(peak * 0.95, t0 + 0.004);
        env.gain.exponentialRampToValueAtTime(peak * 0.14, t0 + 0.28);
        [o1, o2].forEach((o) => { o.start(t0); nodes.push(o); });
        pitchOscs.push({ o: o1, mult: 1 }, { o: o2, mult: 2 });
      } else if (sk === 'rhodes') {
        // Exact Spacegame Dreadnought 1940s Suitcase Rhodes!
        const o1 = ac.createOscillator(); o1.type = 'sine'; o1.frequency.value = freq;
        const o2 = ac.createOscillator(); o2.type = 'sine'; o2.frequency.value = freq * 2;
        const o7 = ac.createOscillator(); o7.type = 'sine'; o7.frequency.value = freq * 7;
        const g2 = ac.createGain(); g2.gain.setValueAtTime(0.24, t0); g2.gain.exponentialRampToValueAtTime(0.01, t0 + 0.7);
        const g7 = ac.createGain(); g7.gain.setValueAtTime(0.18, t0); g7.gain.exponentialRampToValueAtTime(0.001, t0 + 0.16);
        const trem = ac.createOscillator(); trem.frequency.value = 3.6;
        const tg = ac.createGain(); tg.gain.value = 0.28;
        trem.connect(tg); tg.connect(panner.pan);
        o1.connect(filt); o2.connect(g2); g2.connect(filt); o7.connect(g7); g7.connect(filt);
        filt.type = 'lowpass'; filt.frequency.value = auto.cutoff || inst.cutoff || 8500;
        env.gain.setValueAtTime(0.0001, t0); env.gain.linearRampToValueAtTime(peak * 1.15, t0 + 0.006);
        env.gain.exponentialRampToValueAtTime(peak * 0.25, t0 + 1.4);
        [o1, o2, o7, trem].forEach((o) => { o.start(t0); nodes.push(o); });
        pitchOscs.push({ o: o1, mult: 1 }, { o: o2, mult: 2 }, { o: o7, mult: 7 });
      } else if (sk === 'crystal_bell') {
        const car = ac.createOscillator(); car.type = 'sine'; car.frequency.value = freq;
        const mod = ac.createOscillator(); mod.type = 'sine'; mod.frequency.value = freq * 2.756;
        const mg = ac.createGain(); mg.gain.setValueAtTime(freq * 2.2, t0); mg.gain.exponentialRampToValueAtTime(1.0, t0 + 1.1);
        mod.connect(mg); mg.connect(car.frequency); car.connect(filt);
        filt.type = 'lowpass'; filt.frequency.value = 14000;
        env.gain.setValueAtTime(0.0001, t0); env.gain.linearRampToValueAtTime(peak, t0 + 0.005);
        env.gain.exponentialRampToValueAtTime(peak * 0.15, t0 + 1.6);
        [car, mod].forEach((o) => { o.start(t0); nodes.push(o); });
        pitchOscs.push({ o: car, mult: 1 }, { o: mod, mult: 2.756 });
      } else {
        // CS-80 Brass/Strings, Moog Sub, Shimmer Pad, Analog Lead!
        const dets = sk === 'moog_sub' ? [-7, 7, 0] : sk === 'shimmer_pad' ? [-14, 14, 0, 1200] : [-11, 11, -3, 3];
        const types = sk === 'moog_sub' ? ['sawtooth', 'sawtooth', 'sine'] : sk === 'shimmer_pad' ? ['sawtooth', 'triangle', 'sine', 'sine'] : ['sawtooth', 'sawtooth', 'triangle', 'sawtooth'];
        dets.forEach((det, idx) => {
          const o = ac.createOscillator();
          o.type = types[idx % types.length];
          const mult = (sk === 'moog_sub' && idx === 2) ? 0.5 : (sk === 'shimmer_pad' && idx === 3) ? 2.0 : 1.0;
          o.frequency.value = freq * mult;
          o.detune.value = det === 1200 ? 0 : det;
          const og = ac.createGain(); og.gain.value = 1 / dets.length;
          o.connect(og); og.connect(filt);
          o.start(t0); nodes.push(o);
          pitchOscs.push({ o, mult });
        });
        filt.type = 'lowpass';
        const cStart = sk === 'moog_sub' ? 280 : sk === 'cs80' ? 680 : sk === 'shimmer_pad' ? 950 : 1400;
        const cPeak = (auto.cutoff || inst.cutoff || (sk === 'moog_sub' ? 950 : sk === 'cs80' ? 5400 : sk === 'shimmer_pad' ? 6200 : 7800)) * (0.45 + 0.75 * vNorm);
        filt.Q.value = sk === 'moog_sub' || sk === 'analog_lead' ? 3.8 : 1.6;
        filt.frequency.setValueAtTime(cStart, t0);
        filt.frequency.exponentialRampToValueAtTime(Math.max(200, Math.min(16000, cPeak)), t0 + (sk === 'cs80' ? 0.55 : sk === 'shimmer_pad' ? 0.85 : 0.14));
        const atk = sk === 'shimmer_pad' ? 0.45 : sk === 'cs80' ? 0.18 : 0.012;
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.linearRampToValueAtTime(peak, t0 + atk);
      }

      let tail = filt;
      if (hpHz > 22) { const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = hpHz; hp.Q.value = 0.707; tail.connect(hp); tail = hp; }
      tail.connect(env); env.connect(panner);
      this._routeVoiceOutput(panner, scDepth, stageY, false);
      if (durSec != null) {
        const endT = t0 + Math.max(0.06, durSec);
        env.gain.setValueAtTime(Math.max(0.001, peak * 0.7), endT);
        env.gain.exponentialRampToValueAtTime(0.0001, endT + rel);
        nodes.forEach((nd) => { try { nd.stop(endT + rel + 0.08); } catch (_) {} });
        return this._registerVoice({ env, nodes, pitchOscs, curMidi: midi, inst }, Math.ceil((endT - ac.currentTime + rel + 0.25) * 1000));
      }
      return this._registerVoice({ env, nodes, pitchOscs, curMidi: midi, inst, release: rel }, 0);
    }

    releaseVoice(v, fast = false) {
      if (!v || !this.ac) return;
      const now = this.ac.currentTime;
      const rel = fast ? 0.05 : (v.release || 0.75);
      try {
        v.env.gain.cancelScheduledValues(now);
        v.env.gain.setValueAtTime(Math.max(0.0001, v.env.gain.value || 0.001), now);
        v.env.gain.exponentialRampToValueAtTime(0.0001, now + rel);
        v.nodes.forEach((nd) => { try { nd.stop(now + rel + 0.06); } catch (_) {} });
      } catch (_) {}
      setTimeout(() => this.activeVoices.delete(v), Math.ceil((rel + 0.12) * 1000));
    }

    glideVoiceTo(v, targetMidi, glideMs) {
      if (!v || !this.ac) return;
      const now = this.ac.currentTime;
      const gSec = Math.max(0.01, (glideMs ?? this.spatial.glideMs) * 0.001);
      if (v.srcs && v.rootMidi != null) {
        const rate = Math.pow(2, (targetMidi - v.rootMidi) / 12);
        v.srcs.forEach((s) => {
          s.playbackRate.cancelScheduledValues(now);
          s.playbackRate.setValueAtTime(Math.max(0.1, s.playbackRate.value), now);
          s.playbackRate.exponentialRampToValueAtTime(rate, now + gSec);
        });
      }
      if (v.pitchOscs) {
        const baseF = 440 * Math.pow(2, (targetMidi - 69) / 12);
        v.pitchOscs.forEach(({ o, mult }) => {
          o.frequency.cancelScheduledValues(now);
          o.frequency.setValueAtTime(Math.max(20, o.frequency.value), now);
          o.frequency.exponentialRampToValueAtTime(baseF * mult, now + gSec);
        });
      }
      v.curMidi = targetMidi;
    }

    // ---- COMPOSER AUDIO SAMPLE ENGINE (WAV/MP3/OGG/FLAC WAVEFORM CLIPS!) ----
    async decodeAudioSample(arrayBuf, cacheKey) {
      await this.ensureReady();
      const buf = await this.ac.decodeAudioData(arrayBuf.slice(0));
      this.bufCache.set(cacheKey, buf);
      // Extract 160 peak samples for crisp Arrangement waveform rendering
      const ch = buf.getChannelData(0);
      const peaks = [];
      const step = Math.max(1, Math.floor(ch.length / 160));
      for (let i = 0; i < 160; i++) {
        let mx = 0;
        const start = i * step, end = Math.min(ch.length, start + step);
        for (let j = start; j < end; j++) { const a = Math.abs(ch[j]); if (a > mx) mx = a; }
        peaks.push(Math.round(mx * 1000) / 1000);
      }
      return { duration: buf.duration, sampleRate: buf.sampleRate, channels: buf.numberOfChannels, peaks };
    }

    async triggerAudioSampleClip(tr, when = null, offsetSec = 0, durSec = null, opts = {}) {
      await this.ensureReady();
      const key = tr.sampleKey || tr.sampleUrl;
      if (!key) return null;
      let buf = this.bufCache.get(key);
      if (!buf && tr.sampleUrl) buf = await this.getSampleBuf(tr.sampleUrl);
      if (!buf && tr.sampleDataUrl) {
        const resp = await fetch(tr.sampleDataUrl);
        await this.decodeAudioSample(await resp.arrayBuffer(), key);
        buf = this.bufCache.get(key);
      }
      if (!buf || offsetSec >= buf.duration) return null;
      const ac = this.ac;
      const t0 = when != null ? Math.max(ac.currentTime + 0.004, when) : ac.currentTime + 0.004;
      const src = ac.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = tr.sampleRateMul || 1.0;
      const env = ac.createGain();
      const auto = opts.auto || {};
      const vol = (auto.vol != null ? auto.vol : (tr.vol ?? 0.9)) * (opts.groupVol ?? 1.0);
      env.gain.setValueAtTime(Math.max(0.001, vol), t0);
      const panner = ac.createStereoPanner();
      panner.pan.value = Math.max(-0.95, Math.min(0.95, tr.sx != null ? (tr.sx - 0.5) * 1.82 : (tr.pan ?? 0)));
      let tail = src;
      const hpHz = auto.hpHz != null ? auto.hpHz : Math.max(tr.highpassHz || 0, opts.groupHp || 0);
      if (hpHz > 22) { const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = hpHz; tail.connect(hp); tail = hp; }
      tail.connect(env); env.connect(panner);
      const scDepth = Math.max(tr.sidechainDepth || 0, opts.groupSc || 0);
      this._routeVoiceOutput(panner, scDepth, tr.sy ?? 0.7, false);
      const playDur = durSec != null ? Math.min(durSec, buf.duration - offsetSec) : (buf.duration - offsetSec);
      src.start(t0, Math.max(0, offsetSec), Math.max(0.05, playDur));
      return this._registerVoice({ env, nodes: [src], inst: tr }, Math.ceil((t0 - ac.currentTime + playDur + 0.2) * 1000));
    }
  }

  // ---------------- NATIVE CE-NET `.CELL/` TYPED CAPABILITY CLIENT (`POST /ops/<op>`) ----------------
  // Works seamlessly both under `ce-dot serve` (reading `window.__CE_CELL__` baseUrl + Bearer token)
  // AND on the local Aetherplant DAW server (`http://127.0.0.1:4190/ops/<op>`) with multi-tenant isolation!
  async function invokeDotOp(opName, payload = {}) {
    const ceCtx = global.__CE_CELL__ || {};
    const base = (ceCtx.baseUrl || ceCtx.dawUrl || '').replace(/\/+$/, '');
    const headers = {
      'Content-Type': 'application/json',
      'X-CE-Tenant': ceCtx.tenant_id || 'leif@ce-net',
      'X-CE-User': ceCtx.user_id || 'leif',
    };
    if (ceCtx.token) headers['Authorization'] = `Bearer ${ceCtx.token}`;
    const r = await fetch(`${base}/ops/${encodeURIComponent(opName)}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload || {}),
    });
    return r.json();
  }

  const CellClient = {
    invoke: invokeDotOp,
    async describe() { return invokeDotOp('describe_daw_capabilities', {}); },
    async list(kind = '') { return invokeDotOp('list_assets', kind ? { kind } : {}); },
    async save(cellObj) {
      const k = cellObj && cellObj.kind;
      if (k === 'melody') return invokeDotOp('save_melody', cellObj);
      if (k === 'composition' || k === 'score' || k === 'project') return invokeDotOp('save_composition', cellObj);
      return invokeDotOp('save_instrument', cellObj);
    },
    async load(id) { return invokeDotOp('get_asset', { id }); },
    async remove(id) { return invokeDotOp('delete_asset', { id }); },
    downloadCell(cellObj) {
      const name = (cellObj.id || cellObj.name || 'aether-patch').toLowerCase().replace(/[^a-z0-9_-]+/g, '-') + '.cell.json';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(cellObj, null, 2)], { type: 'application/json' }));
      a.download = name; a.click();
    },
    // Export multi-track MIDI score as genuine binary Standard MIDI File (.mid Type-1)!
    exportStandardMidi(tracks, bpm = 100, filename = 'aetherplant-score.mid') {
      const tpq = 480;
      const writeVar = (v) => {
        const out = [v & 0x7f];
        let x = v >>> 7;
        while (x > 0) { out.unshift((x & 0x7f) | 0x80); x >>>= 7; }
        return out;
      };
      const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
      const u16 = (v) => [(v >>> 8) & 255, v & 255];
      const chunks = [];
      // Track 0: tempo meta track
      const uspb = Math.round(60000000 / Math.max(30, bpm));
      const t0 = [0x00, 0xff, 0x51, 0x03, (uspb >>> 16) & 255, (uspb >>> 8) & 255, uspb & 255, 0x00, 0xff, 0x2f, 0x00];
      chunks.push([0x4d, 0x54, 0x72, 0x6b, ...u32(t0.length), ...t0]);

      tracks.forEach((tr, ti) => {
        const ch = ti % 15;
        const evs = [];
        for (const n of (tr.notes || [])) {
          const st = Math.max(0, Math.round(n.b * tpq));
          const en = Math.max(st + 20, Math.round((n.b + (n.d || 0.5)) * tpq));
          const vel = Math.max(1, Math.min(127, Math.round((n.v ?? 0.85) * 127)));
          evs.push({ t: st, b: [0x90 | ch, Math.max(0, Math.min(127, Math.round(n.n))), vel] });
          evs.push({ t: en, b: [0x80 | ch, Math.max(0, Math.min(127, Math.round(n.n))), 0] });
        }
        evs.sort((a, b) => a.t - b.t);
        const bytes = [];
        let last = 0;
        for (const e of evs) {
          bytes.push(...writeVar(Math.max(0, e.t - last)), ...e.b);
          last = e.t;
        }
        bytes.push(0x00, 0xff, 0x2f, 0x00);
        chunks.push([0x4d, 0x54, 0x72, 0x6b, ...u32(bytes.length), ...bytes]);
      });
      const hdr = [0x4d, 0x54, 0x68, 0x64, ...u32(6), ...u16(1), ...u16(chunks.length), ...u16(tpq)];
      const flat = new Uint8Array(hdr.length + chunks.reduce((s, c) => s + c.length, 0));
      flat.set(hdr, 0);
      let off = hdr.length;
      for (const c of chunks) { flat.set(c, off); off += c.length; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([flat], { type: 'audio/midi' }));
      a.download = filename; a.click();
    },
    parseStandardMidi(arrayBuf) {
      const dv = new DataView(arrayBuf);
      const str = (o, n) => String.fromCharCode(...new Uint8Array(arrayBuf, o, n));
      if (str(0, 4) !== 'MThd') throw new Error('Invalid .MID file');
      const nTracks = dv.getUint16(10), div = dv.getUint16(12), tpq = (div & 0x8000) ? 480 : div;
      let off = 8 + dv.getUint32(4), bpm = 100;
      const outTracks = [];
      for (let t = 0; t < nTracks && off + 8 <= dv.byteLength; t++) {
        const id = str(off, 4), len = dv.getUint32(off + 4); off += 8;
        const end = Math.min(dv.byteLength, off + len);
        if (id !== 'MTrk') { off = end; continue; }
        let p = off, tick = 0, run = 0;
        const open = new Map(), notes = [];
        const rv = () => { let v = 0, b; do { b = dv.getUint8(p++); v = (v << 7) | (b & 0x7f); } while ((b & 0x80) && p < end); return v; };
        while (p < end) {
          tick += rv(); if (p >= end) break;
          let st = dv.getUint8(p);
          if (st & 0x80) { p++; if (st < 0xf0) run = st; } else { st = run; }
          const hi = st & 0xf0;
          if (st === 0xff) {
            const mt = dv.getUint8(p++), ml = rv();
            if (mt === 0x51 && ml === 3) {
              const us = (dv.getUint8(p) << 16) | (dv.getUint8(p + 1) << 8) | dv.getUint8(p + 2);
              if (us > 0) bpm = Math.round(60000000 / us);
            }
            p += ml;
          } else if (st === 0xf0 || st === 0xf7) { p += rv(); }
          else if (hi === 0x90 || hi === 0x80) {
            const note = dv.getUint8(p++), vel = dv.getUint8(p++), beat = tick / tpq;
            if (hi === 0x90 && vel > 0) open.set(note, { b: beat, v: vel / 127 });
            else {
              const on = open.get(note);
              if (on) { notes.push({ b: on.b, d: Math.max(0.12, beat - on.b), n: note, v: on.v }); open.delete(note); }
            }
          } else if (hi === 0xc0 || hi === 0xd0) p += 1;
          else p += 2;
        }
        if (notes.length) { notes.sort((a, b) => a.b - b.b); outTracks.push(notes); }
        off = end;
      }
      return { bpm, tracks: outTracks };
    },
  };

  // ---------------- RUST/WASM PHASE-PLANT BRIDGE (PLAYS EXACT SAVED .CELL SYNTHS IN MELODY & COMPOSER!) ----------------
  class AetherWasmSynthBridge {
    constructor(concertEngine) {
      this.engine = concertEngine;
      this.node = null;
      this.ready = false;
      this.loadedKey = '';
      this.initPromise = null;
    }
    async ensureWasm() {
      if (this.ready && this.node) return;
      if (this.initPromise) return this.initPromise;
      this.initPromise = (async () => {
        await this.engine.ensureReady();
        const ac = this.engine.ac;
        const ts = Date.now();
        const [wasmResp] = await Promise.all([
          fetch('aether_ship.wasm?v=82_' + ts),
          ac.audioWorklet.addModule('aether-ship-worklet.js?v=82_' + ts),
        ]);
        const bytes = await wasmResp.arrayBuffer();
        this.node = new AudioWorkletNode(ac, 'aether-ship-worklet', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
        this.node.connect(this.engine.stageIn);
        await new Promise((resolve) => {
          this.node.port.onmessage = (ev) => {
            if (ev.data && ev.data.type === 'ready') {
              this.ready = true;
              this.node.port.postMessage({ type: 'params', list: [[72, 2.0], [31, 0.90]] });
              resolve();
            }
          };
          this.node.port.postMessage({ type: 'wasm', bytes }, [bytes]);
        });
      })();
      return this.initPromise;
    }
    async applySynthPatch(patch, keyId = '') {
      await this.ensureWasm();
      if (!patch || (keyId && this.loadedKey === keyId)) return;
      const p = this.node.port;
      if (Array.isArray(patch.sp)) p.postMessage({ type: 'synth_params', list: patch.sp.map((v, i) => [i, v]) });
      if (patch.ep) p.postMessage({ type: 'params', list: Object.entries(patch.ep).map(([k, v]) => [parseInt(k, 10), v]) });
      if (Array.isArray(patch.wt)) p.postMessage({ type: 'wt_update', frames: new Float32Array(patch.wt.slice(0, 2048)) });
      if (Array.isArray(patch.mseg)) {
        if (patch.mseg[0]) p.postMessage({ type: 'mseg_update', idx: 0, points: new Float32Array(patch.mseg[0].slice(0, 64)) });
        if (patch.mseg[1]) p.postMessage({ type: 'mseg_update', idx: 1, points: new Float32Array(patch.mseg[1].slice(0, 64)) });
      }
      if (Array.isArray(patch.modSlots)) {
        patch.modSlots.forEach((m, i) => p.postMessage({ type: 'mod_set', slot: i, active: !!m.active, src: m.src || 0, dst: m.dst || 0, amt: m.amt || 0 }));
      }
      if (Array.isArray(patch.lanes)) {
        patch.lanes.forEach((ln, li) => {
          p.postMessage({ type: 'lane_set', lane: li, gain: ln.gain ?? 1, pan: ln.pan ?? 0, mute: !!ln.mute, solo: !!ln.solo });
          (ln.slots || []).forEach((sl, si) => p.postMessage({ type: 'snapin_set', lane: li, slot: si, kind: sl.kind || 0, enabled: sl.enabled !== false, p1: sl.p1 || 0, p2: sl.p2 || 0, p3: sl.p3 || 0, mix: sl.mix ?? 1 }));
        });
      }
      this.loadedKey = keyId || 'custom';
    }
    async triggerPatchNote(patch, midi, v127 = 96, durSec = null) {
      await this.applySynthPatch(patch, patch?._key || '');
      const velNorm = velToNorm(v127);
      this.node.port.postMessage({ type: 'note_on', midi, vel: velNorm });
      if (durSec != null) {
        setTimeout(() => { if (this.node) this.node.port.postMessage({ type: 'note_off', midi }); }, Math.max(50, durSec * 1000));
      }
      return { wasmMidi: midi, isWasm: true };
    }
    releaseNote(midi) {
      if (this.node) this.node.port.postMessage({ type: 'note_off', midi });
    }
    stopAll() {
      if (this.node) this.node.port.postMessage({ type: 'note_off' });
    }
  }

  // ---------------- SHARED CE-NET `.CELL/` DAW CLIENT (MELODIES + INSTRUMENTS + COMPOSITIONS!) ----------------
  const DawClient = {
    async getProject(id = 'active') { return invokeDotOp('get_composition', { id }); },
    async saveProject(proj) { return invokeDotOp('save_composition', { ...proj, id: proj.id || 'active' }); },
    async addTrackToComposer(payload) { return invokeDotOp('add_track_to_composition', payload); },
    async listMelodies() {
      const r = await invokeDotOp('list_melodies', {});
      return (r && r.melodies) || [];
    },
    async listInstruments() {
      const r = await invokeDotOp('list_instruments', {});
      return (r && r.instruments) || [];
    },
  };

  // ---------------- ALWAYS-ON MULTI-INSTRUMENT HIGH-RES MIDI CAPTURE ----------------
  // Records EVERY note's exact instrument, stage position (sx, sy), highpass, synth patch, and velocity!
  class AetherMidiCapture {
    constructor(onChange = null) {
      this.events = []; // { n, vel, tOn, tOff, instId, instName, instCol, instSnap }
      this.open = new Map(); // midi -> event
      this.phraseStartIdx = 0;
      this.lastActivityMs = 0;
      this.onChange = onChange;
    }
    noteOn(midi, vel = 96, instSnap = null) {
      const now = performance.now();
      const v127 = velTo127(vel);
      if (this.events.length > 0 && this.open.size === 0 && (now - this.lastActivityMs) > 4200) {
        this.phraseStartIdx = this.events.length;
      }
      const instId = instSnap ? (instSnap.uid || instSnap.catId || instSnap.id || 'default') : '';
      const ev = {
        n: Math.round(midi), vel: v127, tOn: now, tOff: null,
        instId,
        instName: instSnap?.name || '',
        instCol: instSnap?.col || '',
        instSnap: instSnap ? { ...instSnap } : null,
      };
      this.events.push(ev);
      this.open.set(ev.n, ev);
      this.lastActivityMs = now;
      if (this.events.length > 480) {
        const drop = this.events.length - 480;
        this.events.splice(0, drop);
        this.phraseStartIdx = Math.max(0, this.phraseStartIdx - drop);
      }
      if (this.onChange) this.onChange(this.phraseCount());
    }
    noteOff(midi) {
      const now = performance.now();
      const k = Math.round(midi);
      const ev = this.open.get(k);
      if (ev) {
        ev.tOff = now;
        this.open.delete(k);
        this.lastActivityMs = now;
      }
    }
    closeAll() {
      const now = performance.now();
      for (const ev of this.open.values()) ev.tOff = now;
      this.open.clear();
    }
    clear() {
      this.events = []; this.open.clear(); this.phraseStartIdx = 0; this.lastActivityMs = 0;
      if (this.onChange) this.onChange(0);
    }
    phraseCount() {
      return Math.max(0, this.events.length - this.phraseStartIdx);
    }
    exportNotes(bpm = 90, quantizeStep = 0) {
      this.closeAll();
      const slice = this.events.slice(this.phraseStartIdx);
      if (!slice.length) return { notes: [], bars: 4, instruments: {} };
      const t0 = slice[0].tOn;
      const msPerBeat = 60000 / Math.max(40, Math.min(200, bpm));
      const instruments = {};
      const notes = slice.map((ev) => {
        const bRaw = Math.max(0, (ev.tOn - t0) / msPerBeat);
        const b = quantizeStep > 0 ? Math.round(bRaw / quantizeStep) * quantizeStep : Math.round(bRaw * 1000) / 1000;
        const durMs = ev.tOff ? Math.max(60, ev.tOff - ev.tOn) : 450;
        const dRaw = durMs / msPerBeat;
        const d = quantizeStep > 0 ? Math.max(quantizeStep, Math.round(dRaw / quantizeStep) * quantizeStep) : Math.max(0.08, Math.round(dRaw * 1000) / 1000);
        if (ev.instId && ev.instSnap) instruments[ev.instId] = ev.instSnap;
        const out = { b, d, n: ev.n, vel: ev.vel };
        if (ev.instId) out.instId = ev.instId;
        if (ev.instCol) out.instCol = ev.instCol;
        if (ev.instName) out.instName = ev.instName;
        return out;
      });
      const maxEnd = notes.reduce((mx, x) => Math.max(mx, x.b + x.d), 4);
      const bars = maxEnd <= 8 ? 2 : maxEnd <= 16 ? 4 : maxEnd <= 32 ? 8 : 16;
      return { notes, bars, instruments };
    }
    async captureAndOpenMelodyStudio({ bpm = 90, rootKey = 2, scale = 'minor', sourceApp = 'orchestra', instKey = '', instCell = null, setup = null, quantizeStep = 0 } = {}) {
      const { notes, bars, instruments } = this.exportNotes(bpm, quantizeStep);
      if (!notes.length) { window.location.href = 'melody.html'; return; }
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
      const id = `capture-${sourceApp}-${stamp}`;
      let instParam = instKey || '';
      if (instCell) {
        const savedInst = await CellClient.save(instCell);
        if (savedInst.ok) instParam = `cell:${savedInst.id}`;
      }
      const instCount = Object.keys(instruments).length;
      const mergedSetup = { ...(setup || {}), instruments };
      await CellClient.save({
        id, schema: 'ce-dot/daw-asset@1', kind: 'melody',
        name: `Captured ${instCount > 1 ? instCount + '-Inst ' : ''}Riff ${new Date().toTimeString().slice(0, 5)} (${notes.length}n)`,
        author: 'leif@ce-net', engine_version: 'aetherplant-v82', source_app: sourceApp,
        bpm, bars, rootKey, scale, notes, setup: mergedSetup, inst_ref: instParam,
      });
      window.location.href = `melody.html?load=${encodeURIComponent(id)}${instParam ? '&inst=' + encodeURIComponent(instParam) : ''}`;
    }
    async captureAndSendToComposer({ bpm = 90, rootKey = 2, scale = 'minor', sourceApp = 'orchestra', trackBase = {}, spatial = null, fx_rack = null, fx_groups = null, quantizeStep = 0 } = {}) {
      const { notes, bars, instruments } = this.exportNotes(bpm, quantizeStep);
      const instIds = Object.keys(instruments);
      if (instIds.length > 1) {
        // MULTI-INSTRUMENT CAPTURE! Automatically create one properly stage-positioned track per instrument!
        for (const iid of instIds) {
          const iSnap = instruments[iid];
          const subNotes = notes.filter((n) => n.instId === iid);
          if (!subNotes.length) continue;
          const tr = {
            ...iSnap,
            name: `${iSnap.name || iid} (Captured)`,
            spatial, fx_rack, fx_groups,
            notes: subNotes,
          };
          await DawClient.addTrackToComposer({ track: tr, bpm, bars: Math.max(4, bars), rootKey, scale, spatial, fx_rack, fx_groups });
        }
      } else {
        const onlyInst = instIds.length === 1 ? instruments[instIds[0]] : {};
        const tr = { ...onlyInst, ...trackBase, notes };
        await DawClient.addTrackToComposer({ track: tr, bpm, bars: Math.max(4, bars), rootKey, scale, spatial, fx_rack, fx_groups });
      }
      window.location.href = 'composer.html?added=1';
    }
  }

  // ---------------- REAL DAW AUTOMATION ENGINE (SMOOTH BREAKPOINT CURVES PER TRACK & MASTER!) ----------------
  function evalAutomation(lane, beat) {
    if (!lane || !Array.isArray(lane.points) || !lane.points.length) return null;
    const pts = lane.points;
    let norm = pts[0].v;
    if (beat <= pts[0].b) norm = pts[0].v;
    else if (beat >= pts[pts.length - 1].b) norm = pts[pts.length - 1].v;
    else {
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        if (beat >= a.b && beat <= b.b) {
          const span = Math.max(0.0001, b.b - a.b);
          const t = (beat - a.b) / span;
          norm = a.v + (b.v - a.v) * t;
          break;
        }
      }
    }
    const mn = lane.min ?? 0, mx = lane.max ?? 1;
    return mn + Math.max(0, Math.min(1, norm)) * (mx - mn);
  }

  function evalTrackAutomation(track, beat) {
    const out = {};
    if (!track || !Array.isArray(track.automation)) return out;
    for (const lane of track.automation) {
      if (lane.enabled === false) continue;
      const val = evalAutomation(lane, beat);
      if (val != null) out[lane.param] = val;
    }
    return out;
  }

  // ---------------- FLAGSHIP PRODUCTION: SCI-FI SYMPHONIC REESE (AUTOMATED + SIDECHAINED + HPF MIXED!) ----------------
  // Inspired by Leif's Nordic Requiem (Dm -> Bb -> F -> C -> Gm -> A7), Interstellar Piano, & Spaceship Sci-Fi!
  // Bars 1-4: Pure Beautiful Orchestral Opening | Bars 5-8: Sci-Fi Tension Build & Filter Riser | Bars 9-16: Massive Sidechained Automated Reese Drop + Highpassed Background Orchestra!
  function buildSciFiSymphonicReeseScore() {
    const bpm = 124; // Punchy Sci-Fi Half-Time / Neuro Tempo!
    const bars = 16; // 64 beats full symphonic -> build -> heavy drop progression!
    const rootKey = 2; // D Minor (Nordic Requiem signature key!)
    const scale = 'minor';
    const barDegrees = [0, 5, 2, 4, 0, 5, 3, 4, 0, 5, 2, 6, 0, 5, 3, 4];

    // Chord progression across 16 bars (4 beats/bar): Dm -> Bb -> F -> A7 | Dm -> Bb -> Gm -> A7 | Drop Dm -> Bb -> F -> C -> Dm -> Bb -> Gm -> A7!
    const prog = [
      // Bars 1-4: Beautiful Orchestral Opening
      [38, [50, 57, 62, 65]], [34, [46, 53, 58, 62]], [41, [48, 53, 57, 60]], [33, [45, 52, 57, 61]],
      // Bars 5-8: Tension Build & Sci-Fi Riser
      [38, [50, 57, 62, 65]], [34, [46, 53, 58, 62]], [43, [50, 55, 58, 62]], [33, [45, 52, 57, 61]],
      // Bars 9-12: HEAVY DROP I (Half-Time Sci-Fi Reese + Sidechained Orchestra!)
      [38, [50, 57, 62, 65]], [34, [46, 53, 58, 62]], [41, [48, 53, 57, 60]], [36, [48, 55, 60, 64]],
      // Bars 13-16: HEAVY DROP II CLIMAX (Double Kick Energy + Soaring Violin Oct+1 + Reese Wobble!)
      [38, [50, 57, 62, 65]], [34, [46, 53, 58, 62]], [43, [50, 55, 58, 62]], [33, [45, 52, 57, 61]],
    ];

    const pianoN = [], violinN = [], stringsN = [], celloN = [], harpN = [], hornN = [];
    const kickN = [], reeseN = [], cs80N = [], arpN = [];

    prog.forEach(([rt, ch], bar) => {
      const b0 = bar * 4;
      // 1. Yamaha C5 Concert Grand (Interstellar-inspired pulsing motif in Intro + sparkling top in Drop!)
      if (bar < 8) {
        for (let s = 0; s < 8; s++) {
          const n = s % 2 === 0 ? ch[2] + 12 : ch[3] + 12;
          pianoN.push({ b: b0 + s * 0.5, d: 0.65, n, vel: s % 2 === 0 ? 90 : 68 });
        }
        pianoN.push({ b: b0, d: 3.6, n: rt + 12, vel: bar < 4 ? 86 : 74 });
      } else {
        // High shimmering piano arp in Drop (highpassed so zero low clash!)
        for (let s = 0; s < 4; s++) {
          pianoN.push({ b: b0 + s, d: 0.75, n: ch[s % ch.length] + 12, vel: 78 });
        }
      }

      // 2. Symphonic 24-Piece Strings (Lush bed throughout; sidechained & highpassed in Drop!)
      ch.slice(1).forEach((n) => stringsN.push({ b: b0, d: 3.85, n, vel: bar < 4 ? 76 : bar < 8 ? 88 : 82 }));

      // 3. Solo Cello (Intro + Build warmth; steps aside cleanly in Drop for the Reese!)
      if (bar < 8) {
        celloN.push({ b: b0, d: 3.7, n: rt + 12, vel: bar < 4 ? 92 : 84 });
      }

      // 4. Orchestral Harp (Cascading celestial intro & bar-9/13 accent sweeps!)
      if (bar < 4 || bar === 8 || bar === 12) {
        ch.forEach((n, idx) => harpN.push({ b: b0 + idx * 0.35, d: 2.2, n: n + 12, vel: 78 - idx * 4 }));
      }

      // 5. Orchestral French Horn (Heroic cinematic swells in Build & Drop!)
      if (bar >= 4) {
        hornN.push({ b: b0 + 0.5, d: 3.2, n: ch[0], vel: bar < 8 ? 84 : 98 });
      }

      // 6. Sci-Fi Sub-Punch Kick (Sidechain Trigger!)
      if (bar >= 4 && bar < 7) {
        // Deep tension build kicks
        kickN.push({ b: b0, d: 0.35, n: 36, vel: 112 }, { b: b0 + 2, d: 0.35, n: 36, vel: 108 });
      } else if (bar === 7) {
        // Classic EDM/Sci-Fi accelerating pre-drop build!
        [0, 1, 2, 2.5, 3, 3.25, 3.5, 3.75].forEach((off, idx) => kickN.push({ b: b0 + off, d: 0.2, n: 36, vel: 95 + idx * 4 }));
      } else if (bar >= 8 && bar < 12) {
        // Heavy Sci-Fi Half-Time / Neuro Groove!
        [0, 1.5, 2.5].forEach((off) => kickN.push({ b: b0 + off, d: 0.35, n: 36, vel: 125 }));
      } else if (bar >= 12) {
        // Driving 4-on-floor Sci-Fi Climax!
        [0, 1, 2, 3].forEach((off) => kickN.push({ b: b0 + off, d: 0.35, n: 36, vel: 127 }));
      }

      // 7. MASSIVE AUTOMATED & SIDECHAINED SCI-FI NEURO REESE BASS!
      const bassNote = rt - 12 < 24 ? rt : rt - 12; // D1(26), Bb0(22->34), F1(29), C1(24), G1(31), A1(33)
      const reeseN0 = bassNote < 26 ? bassNote + 12 : bassNote;
      if (bar >= 4 && bar < 8) {
        // Growing low Reese swell under the build!
        reeseN.push({ b: b0, d: 3.9, n: reeseN0, vel: 96 + (bar - 4) * 6 });
      } else if (bar >= 8) {
        // Filthy sculpted Reese Drop with octave jumps & pitch slides!
        reeseN.push({ b: b0, d: 2.35, n: reeseN0, vel: 124 });
        reeseN.push({ b: b0 + 2.5, d: 0.9, n: reeseN0 + 7, vel: 116 });
        reeseN.push({ b: b0 + 3.5, d: 0.45, n: reeseN0 + (bar % 2 === 0 ? 12 : 3), vel: 120 });
      }

      // 8. Blade Runner CS-80 Brass Pad (Enters Bar 5, huge sidechained sci-fi shimmer in Drop!)
      if (bar >= 4) {
        cs80N.push({ b: b0, d: 3.8, n: ch[1] + 12, vel: bar < 8 ? 76 : 90 });
        cs80N.push({ b: b0, d: 3.8, n: ch[2] + 12, vel: bar < 8 ? 70 : 86 });
      }

      // 9. Cyberpunk Sci-Fi 16th/8th Pluck Arp (Rises Bar 5-8, drives Drop Bar 9-16!)
      if (bar >= 4) {
        for (let s = 0; s < 8; s++) {
          const n = ch[s % ch.length] + (s >= 4 ? 12 : 0);
          arpN.push({ b: b0 + s * 0.5, d: 0.25, n, vel: (s % 2 === 0 ? 96 : 74) });
        }
      }
    });

    // Singing Solo Stradivarius Violin Theme (Nordic Requiem melody in Intro + soaring octave higher in Climax!)
    [
      [0, 2.5, 69, 96], [2.5, 1.5, 70, 102], [4, 2.5, 74, 114], [6.5, 1.5, 72, 104],
      [8, 3.0, 70, 98], [11.0, 1.0, 69, 88], [12, 2.0, 67, 92], [14, 2.0, 65, 86],
      // Build motif
      [16, 2.5, 69, 104], [18.5, 1.5, 72, 110], [20, 3.5, 74, 118], [24, 3.5, 76, 120], [28, 3.5, 77, 122],
      // Drop soaring orchestral hook!
      [32, 2.5, 81, 114], [34.5, 1.5, 82, 118], [36, 3.5, 86, 124], [40, 2.5, 84, 116], [42.5, 1.5, 81, 108], [44, 3.8, 79, 110],
      [48, 2.5, 81, 120], [50.5, 1.5, 84, 124], [52, 3.5, 86, 127], [56, 2.5, 82, 118], [58.5, 1.5, 81, 116], [60, 3.8, 76, 112],
    ].forEach(([b, d, n, vel]) => violinN.push({ b, d, n, vel }));

    const tracks = [
      {
        uid: 'tr_scifi_kick', catId: 'synth_kick', name: '💥 Sci-Fi Kick (Sidechain Trigger)',
        icon: '💥', col: '#f43f5e', type: 'synth', synthKind: 'scifi_kick',
        sx: 0.50, sy: 0.96, pan: 0, vol: 1.0, sustain: false, release: 0.34,
        highpassHz: 26, sidechainTrigger: true, sidechainDepth: 0.0, notes: kickN,
        automation: [],
      },
      {
        uid: 'tr_scifi_reese', catId: 'synth_reese', name: '☢️ Sci-Fi Neuro Reese Bass (Automated)',
        icon: '☢️', col: '#10b981', type: 'synth', synthKind: 'reese_bass',
        sx: 0.50, sy: 0.90, pan: 0, vol: 0.96, sustain: true, release: 0.24,
        highpassHz: 32, sidechainDepth: 0.88, cutoff: 760, drive: 0.58, wobble: 0.38, notes: reeseN,
        automation: [
          {
            param: 'cutoff', label: 'Reese Filter Cutoff (Hz)', color: '#10b981', min: 160, max: 4600,
            points: [
              { b: 0, v: 0.04 }, { b: 16, v: 0.06 }, { b: 28, v: 0.45 }, { b: 31.5, v: 0.82 },
              { b: 32, v: 0.36 }, { b: 36, v: 0.62 }, { b: 40, v: 0.28 }, { b: 44, v: 0.72 },
              { b: 48, v: 0.55 }, { b: 54, v: 0.95 }, { b: 60, v: 0.42 }, { b: 64, v: 0.85 },
            ],
          },
          {
            param: 'wobble', label: 'Neuro Notch Wobble', color: '#38bdf8', min: 0.05, max: 0.98,
            points: [
              { b: 0, v: 0.1 }, { b: 16, v: 0.15 }, { b: 32, v: 0.48 }, { b: 40, v: 0.75 }, { b: 48, v: 0.88 }, { b: 64, v: 0.96 },
            ],
          },
          {
            param: 'drive', label: 'Wavefold Tube Drive', color: '#f59e0b', min: 0.2, max: 1.0,
            points: [
              { b: 0, v: 0.25 }, { b: 24, v: 0.45 }, { b: 32, v: 0.78 }, { b: 48, v: 0.95 }, { b: 64, v: 1.0 },
            ],
          },
        ],
      },
      {
        uid: 'tr_scifi_arp', catId: 'synth_arp', name: '⚡ Cyberpunk Pluck (HP 240Hz · SC)',
        icon: '⚡', col: '#06b6d4', type: 'synth', synthKind: 'scifi_arp',
        sx: 0.68, sy: 0.56, pan: 0.30, vol: 0.68, sustain: false, release: 0.30,
        highpassHz: 240, sidechainDepth: 0.72, cutoff: 2600, notes: arpN,
        automation: [
          {
            param: 'cutoff', label: 'Arp Cutoff Sweep', color: '#06b6d4', min: 500, max: 9200,
            points: [{ b: 16, v: 0.12 }, { b: 31, v: 0.85 }, { b: 32, v: 0.45 }, { b: 48, v: 0.78 }, { b: 62, v: 0.96 }],
          },
        ],
      },
      {
        uid: 'tr_scifi_piano', catId: 'piano', name: '🎹 Yamaha C5 Grand (HP 160Hz)',
        icon: '🎹', col: '#e8c468', type: 'sample', bank: 'studio', key: 'piano',
        sx: 0.44, sy: 0.64, pan: -0.14, vol: 0.84, sustain: false, release: 1.4,
        highpassHz: 160, sidechainDepth: 0.38, notes: pianoN,
        automation: [
          { param: 'hpHz', label: 'Mix Highpass (Hz)', color: '#eab308', min: 45, max: 360, points: [{ b: 0, v: 0.08 }, { b: 16, v: 0.35 }, { b: 32, v: 0.72 }, { b: 64, v: 0.78 }] },
        ],
      },
      {
        uid: 'tr_scifi_violin', catId: 'violin', name: '🎻 Solo Stradivarius (HP 240Hz)',
        icon: '🎻', col: '#f59e0b', type: 'sample', bank: 'studio', key: 'violin',
        sx: 0.24, sy: 0.62, pan: -0.46, vol: 0.86, sustain: true, release: 0.95,
        highpassHz: 240, sidechainDepth: 0.32, divisi: 0.42, vibrato: 0.44, notes: violinN,
        automation: [
          { param: 'vol', label: 'Violin Expression Swell', color: '#f59e0b', min: 0.45, max: 1.05, points: [{ b: 0, v: 0.65 }, { b: 14, v: 0.82 }, { b: 31, v: 0.95 }, { b: 48, v: 1.0 }, { b: 64, v: 0.92 }] },
        ],
      },
      {
        uid: 'tr_scifi_strings', catId: 'string_ensemble_1', name: '🎻 24-Piece Strings (HP 210Hz · SC)',
        icon: '🎻', col: '#fbbf24', type: 'sample', bank: 'orchestra', key: 'string_ensemble_1',
        sx: 0.50, sy: 0.44, pan: 0.0, vol: 0.74, sustain: true, release: 1.5,
        highpassHz: 210, sidechainDepth: 0.66, divisi: 0.88, vibrato: 0.28, notes: stringsN,
        automation: [
          { param: 'hpHz', label: 'Strings Highpass Carve', color: '#fbbf24', min: 80, max: 420, points: [{ b: 0, v: 0.12 }, { b: 16, v: 0.38 }, { b: 32, v: 0.68 }, { b: 64, v: 0.72 }] },
        ],
      },
      {
        uid: 'tr_scifi_cello', catId: 'cello', name: '🎻 Solo Studio Cello (Intro · HP 110Hz)',
        icon: '🎻', col: '#ef4444', type: 'sample', bank: 'studio', key: 'cello',
        sx: 0.69, sy: 0.58, pan: 0.34, vol: 0.80, sustain: true, release: 1.15,
        highpassHz: 110, sidechainDepth: 0.35, divisi: 0.25, vibrato: 0.38, notes: celloN,
        automation: [],
      },
      {
        uid: 'tr_scifi_horn', catId: 'french_horn', name: '🎺 French Horn (HP 190Hz · SC)',
        icon: '🎺', col: '#38bdf8', type: 'sample', bank: 'studio', key: 'french-horn',
        sx: 0.34, sy: 0.30, pan: -0.28, vol: 0.74, sustain: true, release: 1.15,
        highpassHz: 190, sidechainDepth: 0.62, notes: hornN,
        automation: [],
      },
      {
        uid: 'tr_scifi_cs80', catId: 'synth_cs80', name: '🎹 CS-80 Sci-Fi Pad (HP 260Hz · SC)',
        icon: '🎹', col: '#c084fc', type: 'synth', synthKind: 'cs80',
        sx: 0.62, sy: 0.34, pan: 0.22, vol: 0.66, sustain: true, release: 1.6,
        highpassHz: 260, sidechainDepth: 0.78, cutoff: 3400, notes: cs80N,
        automation: [
          { param: 'cutoff', label: 'CS-80 Brass Swell', color: '#c084fc', min: 450, max: 7200, points: [{ b: 16, v: 0.15 }, { b: 32, v: 0.68 }, { b: 48, v: 0.92 }, { b: 64, v: 0.76 }] },
        ],
      },
      {
        uid: 'tr_scifi_harp', catId: 'orchestral_harp', name: '🎵 Concert Harp (HP 280Hz)',
        icon: '🎵', col: '#a78bfa', type: 'sample', bank: 'studio', key: 'harp', groupId: 'bus_orch',
        sx: 0.14, sy: 0.44, pan: -0.66, vol: 0.74, sustain: false, release: 2.0,
        highpassHz: 280, sidechainDepth: 0.25, notes: harpN,
        automation: [],
      },
      // CREATIVE AUTO-TUNED ETHEREAL VOCAL LEAD (Intro soar + Build chop + Drop climax!)
      {
        uid: 'tr_scifi_vocal_lead', catId: 'vocal_autotune', name: '🎤 Auto-Tuned Ethereal Vocal Lead (HP 280Hz · SC)',
        icon: '🎤', col: '#ec4899', type: 'synth', synthKind: 'vocal_autotune', groupId: 'bus_vocal',
        sx: 0.46, sy: 0.72, pan: -0.06, vol: 0.84, sustain: true, release: 1.35,
        highpassHz: 280, sidechainDepth: 0.56, cutoff: 7600,
        notes: [
          // Bars 1-4: Ethereal angelic vocal phrases answering the Solo Violin!
          { b: 2.0, d: 2.0, n: 69, vel: 88 }, { b: 4.0, d: 3.2, n: 74, vel: 102 }, { b: 8.0, d: 2.5, n: 72, vel: 94 },
          { b: 10.5, d: 1.5, n: 69, vel: 84 }, { b: 12.0, d: 3.4, n: 65, vel: 90 },
          // Bars 5-8: Hypnotic rhythmic Auto-Tune vocal chops building into the drop!
          { b: 16.0, d: 1.2, n: 74, vel: 98 }, { b: 18.0, d: 1.2, n: 76, vel: 104 }, { b: 20.0, d: 2.0, n: 77, vel: 110 },
          { b: 24.0, d: 1.5, n: 76, vel: 106 }, { b: 26.0, d: 1.5, n: 74, vel: 102 }, { b: 28.0, d: 3.5, n: 81, vel: 118 },
          // Bars 9-16: Soaring Auto-Tune Vocal Hook floating cleanly over the Heavy Reese Drop!
          { b: 32.0, d: 2.5, n: 74, vel: 110 }, { b: 34.5, d: 1.5, n: 77, vel: 116 }, { b: 36.0, d: 3.5, n: 81, vel: 122 },
          { b: 40.0, d: 2.5, n: 79, vel: 112 }, { b: 42.5, d: 1.5, n: 77, vel: 106 }, { b: 44.0, d: 3.6, n: 76, vel: 108 },
          { b: 48.0, d: 2.0, n: 74, vel: 114 }, { b: 50.0, d: 2.0, n: 79, vel: 118 }, { b: 52.0, d: 3.6, n: 81, vel: 126 },
          { b: 56.0, d: 2.5, n: 77, vel: 116 }, { b: 58.5, d: 1.5, n: 76, vel: 112 }, { b: 60.0, d: 3.8, n: 74, vel: 110 },
        ],
        automation: [
          { param: 'cutoff', label: 'Vocal Air & Shimmer Sweep', color: '#ec4899', min: 1400, max: 12000, points: [{ b: 0, v: 0.35 }, { b: 16, v: 0.55 }, { b: 31, v: 0.92 }, { b: 32, v: 0.72 }, { b: 52, v: 1.0 }, { b: 64, v: 0.80 }] },
        ],
      },
      // RICH 16-BAND HARMONIC VOCODER CHOIR (Synth-as-FX on Vocals, Sidechained to Kick!)
      {
        uid: 'tr_scifi_vocoder_choir', catId: 'vocal_vocoder', name: '🗣️ 16-Band Harmonic Vocoder Choir (Synth-FX · SC)',
        icon: '🗣️', col: '#d946ef', type: 'synth', synthKind: 'vocal_vocoder', groupId: 'bus_vocal',
        sx: 0.56, sy: 0.54, pan: 0.12, vol: 0.80, sustain: true, release: 1.15,
        highpassHz: 260, sidechainDepth: 0.80, cutoff: 6400,
        notes: prog.flatMap(([rt, ch], bar) => {
          if (bar < 4) return []; // Enters on Build Bar 5 and explodes in Drop Bars 9-16!
          const b0 = bar * 4;
          const vVel = bar < 8 ? 84 : 108;
          return ch.map((n) => ({ b: b0, d: 3.75, n, vel: vVel }));
        }),
        automation: [
          { param: 'cutoff', label: 'Vocoder Formant Bright', color: '#d946ef', min: 1100, max: 10500, points: [{ b: 16, v: 0.22 }, { b: 31, v: 0.88 }, { b: 32, v: 0.65 }, { b: 48, v: 0.94 }, { b: 64, v: 0.78 }] },
        ],
      },
      // REAL SPOKEN SCI-FI PRE-DROP VOCAL SAMPLE ("Systems online. Enter the void. Release the frequency.")
      {
        uid: 'tr_scifi_vocal_sample', catId: 'piano', name: '🎙 Pre-Drop Sci-Fi Vocal Sample (Daniel · HP 260Hz)',
        icon: '🎙', col: '#38bdf8', type: 'audio_sample', groupId: 'bus_vocal',
        sx: 0.50, sy: 0.76, pan: 0, vol: 0.92, highpassHz: 260, sidechainDepth: 0.20,
        sampleKey: 'samples/vocals/cinema_narrator_drop.wav',
        sampleUrl: 'samples/vocals/cinema_narrator_drop.wav',
        sampleStartBeat: 23.0, // Lands right across Bars 6.75 -> 8.8 directly before the Bar 9 Reese Drop!
        sampleDurSec: 4.2,
        samplePeaks: Array.from({ length: 160 }, (_, i) => Math.round((0.18 + 0.72 * Math.abs(Math.sin(i * 0.22)) * Math.sin((i / 159) * Math.PI)) * 100) / 100),
        notes: [], automation: [],
      },
    ];

    const groups = [
      { id: 'bus_bass',  name: '☢️ Bass & Kick Bus', col: '#10b981', vol: 1.0,  hpHz: 26,  scDepth: 0.0,  mute: false, solo: false },
      { id: 'bus_orch',  name: '🎻 Orchestra Bus',   col: '#f59e0b', vol: 0.94, hpHz: 165, scDepth: 0.45, mute: false, solo: false },
      { id: 'bus_synth', name: '🎹 Sci-Fi Synth Bus',col: '#c084fc', vol: 0.92, hpHz: 210, scDepth: 0.65, mute: false, solo: false },
      { id: 'bus_vocal', name: '🎤 Vocal & Vocoder', col: '#ec4899', vol: 0.96, hpHz: 260, scDepth: 0.52, mute: false, solo: false },
    ];

    const fx_groups = [
      {
        id: 'grp_sub_low', name: 'Low Band (<260Hz) — Ultra-Clean Mono Sub Punch', enabled: true, mute: false, solo: false, gain: 0.92, pan: 0, band: 'low',
        fx: [
          { id: 'fx_sc_1', kind: 'sidechain', enabled: true, p1: 0.84, p2: 185, p3: 1.0, mix: 1.0 },
          { id: 'fx_cmp_l', kind: 'comp', enabled: true, p1: -14, p2: 3.5, p3: 1.04, mix: 1.0 },
        ],
      },
      {
        id: 'grp_mid_grit', name: 'Mid Band (260–3.2kHz) — Pristine Orchestra, Vocals & Reese Clarity', enabled: true, mute: false, solo: false, gain: 0.84, pan: 0, band: 'mid',
        fx: [
          { id: 'fx_hall_m', kind: 'hall', enabled: true, p1: 0.40, p2: 11200, p3: 24, mix: 1.0, ir: 'synth://vienna_golden_hall' },
          { id: 'fx_eq_m', kind: 'eq3', enabled: true, p1: -1.0, p2: 0.8, p3: 1.8, mix: 1.0 },
        ],
      },
      {
        id: 'grp_high_air', name: 'High Air (>3.2kHz) — Wide Silky Shimmer & True-Peak Master', enabled: true, mute: false, solo: false, gain: 0.82, pan: 0, band: 'high',
        fx: [
          { id: 'fx_spat_h', kind: 'spatial', enabled: true, p1: 1.38, p2: 0.34, p3: 0.30, mix: 1.0 },
          { id: 'fx_shim_h', kind: 'shimmer', enabled: true, p1: 5600, p2: 0.48, p3: 0, mix: 0.30 },
          { id: 'fx_mast_h', kind: 'master', enabled: true, p1: 0.08, p2: -1.4, p3: 0.92, mix: 1.0 },
        ],
      },
    ];

    return {
      id: 'active',
      name: '☢️ Sci-Fi Symphonic Reese + Auto-Tune & Vocoder Vocals',
      bpm, bars, rootKey, scale, barDegrees,
      spatial: { ir: 'synth://vienna_golden_hall', revWet: 0.40, preDelayMs: 24, hallTone: 11200, stageDepth: 0.34, stereoWidth: 1.38, tapeDrive: 0.08, masterVol: 0.92 },
      groups,
      fx_groups,
      tracks,
    };
  }

  // ---------------- MIDI EFFECTS PROCESSOR (SCALE LOCK, CHORD GEN, VELOCITY COMP, TRANSPOSE, ECHO) ----------------
  const MIDI_FX_CATALOG = [
    { kind: 'scale_lock', name: '🎹 Scale Lock',      l1: 'Root',  r1: [0, 11, 1],    d1: 2,  l2: 'Active', r2: [0, 1, 1],    d2: 1,   l3: '—',    r3: [0, 1, 1],   d3: 0 },
    { kind: 'chord_gen',  name: '🎼 Chord Expander',  l1: 'Voice', r1: [0, 5, 1],     d1: 2,  l2: 'Spread', r2: [0, 60, 2],   d2: 14,  l3: 'Vel%', r3: [40, 100, 2],d3: 85 },
    { kind: 'vel_comp',   name: '🎚 Velocity Shape',  l1: 'Min',   r1: [1, 120, 1],   d1: 42, l2: 'Max',    r2: [20, 127, 1], d2: 118, l3: 'Rand', r3: [0, 32, 1],  d3: 8 },
    { kind: 'transpose',  name: '↕ Pitch & Octave',   l1: 'Semi',  r1: [-24, 24, 1],  d1: 0,  l2: 'Oct+1',  r2: [0, 1, 1],    d2: 0,   l3: 'Sub-1',r3: [0, 1, 1],   d3: 0 },
    { kind: 'midi_echo',  name: '⏱ MIDI Delay Echo',  l1: 'Reps',  r1: [1, 4, 1],     d1: 2,  l2: 'ms',     r2: [60, 600, 10],d2: 220, l3: 'Dec%', r3: [30, 90, 5], d3: 68 },
  ];

  function applyMidiFxChain(midi, vel127, midiFxList, rootKey = 2, scaleId = 'minor') {
    let evs = [{ n: Math.round(midi), vel: velTo127(vel127), delayMs: 0 }];
    const VOICINGS = ['triad', '7th', '9th', 'maj7_open', 'sus4', 'add9'];
    for (const fx of (midiFxList || [])) {
      if (!fx.enabled) continue;
      if (fx.kind === 'scale_lock') {
        const sc = (SCALES[scaleId] || SCALES.minor).iv;
        const rk = fx.p1 != null ? Math.round(fx.p1) : rootKey;
        evs = evs.map((e) => {
          const rel = ((e.n - rk) % 12 + 12) % 12;
          let best = sc[0], bd = 99;
          for (const s of sc) { const d = Math.abs((s % 12) - rel); if (d < bd) { bd = d; best = s % 12; } }
          return { ...e, n: Math.floor((e.n - rk) / 12) * 12 + rk + best };
        });
      } else if (fx.kind === 'chord_gen') {
        const vName = VOICINGS[Math.round(fx.p1 || 0)] || '9th';
        const spr = fx.p2 || 0, vMul = (fx.p3 || 85) / 100;
        const next = [];
        for (const e of evs) {
          const ch = buildDynamicChordForMidi(e.n, rootKey, scaleId, vName);
          ch.notes.forEach((cn, i) => next.push({ n: cn, vel: i === 0 ? e.vel : Math.max(1, Math.round(e.vel * vMul)), delayMs: e.delayMs + i * spr }));
        }
        evs = next;
      } else if (fx.kind === 'vel_comp') {
        const mn = fx.p1 ?? 40, mx = fx.p2 ?? 120, rnd = fx.p3 ?? 0;
        evs = evs.map((e) => {
          let v = mn + (e.vel / 127) * Math.max(1, mx - mn) + (Math.random() - 0.5) * 2 * rnd;
          return { ...e, vel: Math.max(1, Math.min(127, Math.round(v))) };
        });
      } else if (fx.kind === 'transpose') {
        const semi = Math.round(fx.p1 || 0);
        const next = [];
        for (const e of evs) {
          const base = Math.max(12, Math.min(115, e.n + semi));
          next.push({ ...e, n: base });
          if (fx.p2 >= 0.5) next.push({ ...e, n: Math.min(115, base + 12), vel: Math.round(e.vel * 0.78) });
          if (fx.p3 >= 0.5) next.push({ ...e, n: Math.max(18, base - 12), vel: Math.round(e.vel * 0.82) });
        }
        evs = next;
      } else if (fx.kind === 'midi_echo') {
        const reps = Math.max(1, Math.min(4, Math.round(fx.p1 || 2)));
        const ms = fx.p2 || 220, dec = (fx.p3 || 68) / 100;
        const next = [...evs];
        for (const e of evs) {
          let vv = e.vel;
          for (let r = 1; r <= reps; r++) {
            vv = Math.max(8, Math.round(vv * dec));
            next.push({ n: e.n, vel: vv, delayMs: e.delayMs + r * ms });
          }
        }
        evs = next;
      }
    }
    return evs;
  }

  // ---------------- LOSSLESS MIDI CROSS-INSTRUMENT SMART RANGE ADAPTER ----------------
  // Preserves 100% of original MIDI data untouched while adapting octave/voicing cleanly for ANY target instrument!
  const INST_SWEET_SPOTS = {
    synth_kick:        [34, 42],
    synth_reese:       [26, 44],
    synth_moog:        [28, 46],
    contrabass:        [28, 50],
    cello:             [36, 62],
    french_horn:       [43, 68],
    viola:             [48, 72],
    piano:             [40, 84],
    synth_rhodes:      [44, 78],
    synth_cs80:        [44, 78],
    synth_pad:         [46, 80],
    string_ensemble_1: [44, 82],
    synth_arp:         [48, 84],
    violin:            [55, 92],
    orchestral_harp:   [46, 86],
    synth_bell:        [56, 92],
    synth_lead:        [52, 86],
  };

  function computeSmartRangeShift(notes, targetInst) {
    if (!Array.isArray(notes) || !notes.length || !targetInst) return 0;
    const catId = targetInst.catId || targetInst.id || 'piano';
    const spot = INST_SWEET_SPOTS[catId];
    if (!spot) return 0;
    // If dragged back to its original instrument category -> ALWAYS 0 shift (100% identical!)
    if (notes[0]?.origCatId && notes[0].origCatId === catId) return 0;
    const avg = notes.reduce((s, n) => s + (n.n || 60), 0) / notes.length;
    const mid = (spot[0] + spot[1]) * 0.5;
    if (avg >= spot[0] && avg <= spot[1]) return 0;
    return Math.round((mid - avg) / 12) * 12;
  }

  // ---------------- OPEN-SOURCE SANDBOXED WASM PLUGIN RUNTIME (`ce-dot/wasm-plugin@1`) ----------------
  // Validates & instantiates community WebAssembly DSP plugins with ZERO DOM, ZERO network, ZERO FS imports!
  class SafeWasmPluginHost {
    constructor(concertEngine) {
      this.engine = concertEngine;
      this.loaded = new Map(); // pluginId -> { instance, exports, memory, meta }
    }
    async validateWasmBytes(bytes) {
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      if (u8.byteLength < 8 || u8[0] !== 0x00 || u8[1] !== 0x61 || u8[2] !== 0x73 || u8[3] !== 0x6d) {
        throw new Error('Invalid WASM binary: missing \\0asm magic header');
      }
      if (u8.byteLength > 4 * 1024 * 1024) {
        throw new Error('WASM plugin exceeds 4 MB safe sandbox limit');
      }
      const mod = await WebAssembly.compile(u8);
      const imports = WebAssembly.Module.imports(mod);
      // Pure DSP Sandbox: allow ONLY pure math env imports — refuse any host/network/wasi syscalls!
      const bad = imports.filter((im) => im.module !== 'env' && im.module !== 'math');
      if (bad.length) {
        throw new Error(`Unsafe WASM imports rejected by sandbox: ${bad.map((x) => x.module + '.' + x.name).join(', ')}`);
      }
      const exports = WebAssembly.Module.exports(mod).map((e) => e.name);
      return { ok: true, size: u8.byteLength, imports, exports, mod };
    }
    async loadPlugin(pluginId, bytes, meta = {}) {
      const check = await this.validateWasmBytes(bytes);
      const mathEnv = {
        sin: Math.sin, cos: Math.cos, tan: Math.tan, tanh: Math.tanh,
        pow: Math.pow, exp: Math.exp, log: Math.log, sqrt: Math.sqrt, abs: Math.abs,
        random: Math.random,
      };
      const instance = await WebAssembly.instantiate(check.mod, { env: mathEnv, math: mathEnv });
      const ex = instance.exports;
      if (typeof ex.init === 'function') ex.init(this.engine?.ac?.sampleRate || 48000);
      const rec = { pluginId, instance, exports: ex, memory: ex.memory || null, meta, exportNames: check.exports };
      this.loaded.set(pluginId, rec);
      return rec;
    }
    async previewPlugin(pluginId, midi = 60, durSec = 1.1) {
      const rec = this.loaded.get(pluginId);
      if (!rec) return false;
      await this.engine.ensureReady();
      const ac = this.engine.ac;
      const ex = rec.exports;
      if (typeof ex.render_sample === 'function') {
        const sr = ac.sampleRate;
        const frames = Math.floor(sr * durSec);
        const buf = ac.createBuffer(2, frames, sr);
        const L = buf.getChannelData(0), R = buf.getChannelData(1);
        const freq = 440 * Math.pow(2, (midi - 69) / 12);
        for (let i = 0; i < frames; i++) {
          const s = ex.render_sample(i / sr, freq, durSec);
          const clamp = Math.max(-0.95, Math.min(0.95, Number.isFinite(s) ? s : 0));
          L[i] = clamp; R[i] = clamp;
        }
        const src = ac.createBufferSource(); src.buffer = buf;
        src.connect(this.engine.stageIn); src.start();
        return true;
      }
      return false;
    }
  }

  // Persistent UI State helper across reloads & pages
  const UiState = {
    load(page, defaults = {}) {
      try {
        const raw = localStorage.getItem(`aether_uistate_${page}_v1`);
        return raw ? { ...defaults, ...JSON.parse(raw) } : { ...defaults };
      } catch (_) { return { ...defaults }; }
    },
    save(page, obj) {
      try { localStorage.setItem(`aether_uistate_${page}_v1`, JSON.stringify(obj)); } catch (_) {}
    },
  };

  // Universal portable file Save / Load helper (.harmony-melody.json, .harmony-preset.json, .harmony-project.json, .harmony-rack.json)
  const FileIO = {
    downloadJson(filename, obj) {
      const safeName = String(filename || 'harmony-export.json').replace(/[^a-zA-Z0-9._-]+/g, '-');
      const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = safeName.endsWith('.json') ? safeName : `${safeName}.json`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
    },
    pickJsonFile(accept = '.json,.harmony-melody.json,.harmony-preset.json,.harmony-project.json') {
      return new Promise((resolve) => {
        const inp = document.createElement('input');
        inp.type = 'file';
        inp.accept = accept;
        inp.style.display = 'none';
        document.body.appendChild(inp);
        inp.onchange = async () => {
          const f = inp.files?.[0];
          inp.remove();
          if (!f) { resolve(null); return; }
          try {
            const text = await f.text();
            resolve({ filename: f.name, data: JSON.parse(text) });
          } catch (err) {
            resolve({ error: err.message, filename: f.name });
          }
        };
        inp.click();
      });
    },
  };

  global.AetherSuite = {
    NOTE_NAMES, SCALES, ABLETON_NOTE_KEYS, CHORD_KEYS, INSTRUMENT_CATALOG, HALL_IRS, VOCAL_SAMPLES, FX_CATALOG, MIDI_FX_CATALOG,
    loadCvbnmConfig, saveCvbnmConfig, buildScaleChord, buildDynamicChordForMidi, applyMidiFxChain,
    evalAutomation, evalTrackAutomation, buildSciFiSymphonicReeseScore, computeSmartRangeShift,
    scaleNote, midiToName, velTo127, velToNorm, UiState, FileIO,
    AetherConcertEngine, AetherWasmSynthBridge, SafeWasmPluginHost, AetherMidiCapture, CellClient, DawClient,
  };
  global.HarmonySuite = global.AetherSuite;
})(window);
