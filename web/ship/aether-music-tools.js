/**
 * aether-music-tools.js — Harmony Pro Music-Making Toolkit
 *
 * Shared zero-dependency music theory, Scale Fold, Chord Stamp, Instant Groove/Song
 * Builders, MIDI Clip Transforms, Tap Tempo, and Track Color Palette for Composer
 * & Melody Studio.
 */
(function (global) {
  'use strict';

  const SCALE_INTERVALS = {
    minor:          [0, 2, 3, 5, 7, 8, 10],
    major:          [0, 2, 4, 5, 7, 9, 11],
    dorian:         [0, 2, 3, 5, 7, 9, 10],
    phrygian:       [0, 1, 3, 5, 7, 8, 10],
    lydian:         [0, 2, 4, 6, 7, 9, 11],
    harmonic_minor: [0, 2, 3, 5, 7, 8, 11],
    pentatonic:     [0, 2, 4, 7, 9],
    melodic_minor:  [0, 2, 3, 5, 7, 9, 11],
    blues:          [0, 3, 5, 6, 7, 10],
    chromatic:      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  };

  const TRACK_COLORS = [
    '#38bdf8', '#f59e0b', '#34d399', '#a78bfa', '#fb7185', '#f472b6',
    '#22d3ee', '#eab308', '#4ade80', '#818cf8', '#fb923c', '#e879f9',
  ];

  function getScaleIntervals(scaleId) {
    return SCALE_INTERVALS[scaleId] || SCALE_INTERVALS.minor;
  }

  function isInScale(midi, rootKey, scaleId) {
    const ivs = getScaleIntervals(scaleId);
    const pc = (((Math.round(midi) - (rootKey || 0)) % 12) + 12) % 12;
    return ivs.includes(pc);
  }

  function snapMidiToScale(midi, rootKey, scaleId) {
    const m = Math.max(12, Math.min(108, Math.round(midi)));
    if (isInScale(m, rootKey, scaleId)) return m;
    for (let d = 1; d <= 6; d++) {
      if (m + d <= 108 && isInScale(m + d, rootKey, scaleId)) return m + d;
      if (m - d >= 12 && isInScale(m - d, rootKey, scaleId)) return m - d;
    }
    return m;
  }

  /**
   * Returns ordered MIDI pitches between minMidi and maxMidi (inclusive).
   * When folded === true, includes ONLY notes belonging to (rootKey, scaleId).
   */
  function getVisiblePitches(minMidi, maxMidi, rootKey, scaleId, folded) {
    const out = [];
    for (let m = Math.max(0, minMidi); m <= Math.min(127, maxMidi); m++) {
      if (!folded || isInScale(m, rootKey, scaleId)) out.push(m);
    }
    return out.length ? out : [60];
  }

  /**
   * Builds a musical chord starting from `rootMidi` snapped into `(rootKey, scaleId)`.
   * Modes: 'single' | 'triad' | '7th' | '9th' | 'sus4' | 'power' | 'octaves'
   */
  function buildStampChord(rootMidi, mode, rootKey, scaleId) {
    const base = Math.max(24, Math.min(108, Math.round(rootMidi)));
    if (!mode || mode === 'single') return [base];
    if (mode === 'power') return [base, Math.min(108, base + 7), Math.min(108, base + 12)];
    if (mode === 'octaves') return [base, Math.min(108, base + 12)];
    if (mode === 'sus4') return [base, Math.min(108, base + 5), Math.min(108, base + 7)];

    // Diatonic stacking inside the chosen scale!
    const allScale = getVisiblePitches(12, 114, rootKey, scaleId, true);
    let idx = 0, bestDist = 999;
    for (let i = 0; i < allScale.length; i++) {
      const dist = Math.abs(allScale[i] - base);
      if (dist < bestDist) { bestDist = dist; idx = i; }
    }
    const pick = (stepOff) => allScale[Math.min(allScale.length - 1, idx + stepOff)] || base;
    if (mode === 'triad') return [pick(0), pick(2), pick(4)];
    if (mode === '7th') return [pick(0), pick(2), pick(4), pick(6)];
    if (mode === '9th') return [pick(0), pick(2), pick(4), pick(6), pick(8)];
    return [base];
  }

  // ---- PRO MIDI NOTE TRANSFORMS (immutable, undo-safe) ----

  function cloneNotes(notes) {
    return (notes || []).map((n) => ({ ...n }));
  }

  function transposeNotes(notes, semis) {
    const s = Math.round(semis || 0);
    return cloneNotes(notes).map((n) => ({
      ...n,
      n: Math.max(12, Math.min(108, Math.round(n.n) + s)),
    }));
  }

  function snapNotesToScale(notes, rootKey, scaleId) {
    return cloneNotes(notes).map((n) => ({
      ...n,
      n: snapMidiToScale(n.n, rootKey, scaleId),
    }));
  }

  function strumNotes(notes, spreadBeats = 0.06, direction = 'up') {
    const arr = cloneNotes(notes);
    // Group notes starting within 0.05 beats of each other as chords
    const groups = [];
    const sorted = arr.slice().sort((a, b) => a.b - b.b || a.n - b.n);
    for (const n of sorted) {
      const g = groups.find((grp) => Math.abs(grp[0].b - n.b) < 0.05);
      if (g) g.push(n);
      else groups.push([n]);
    }
    for (const g of groups) {
      if (g.length < 2) continue;
      g.sort((a, b) => (direction === 'down' ? b.n - a.n : a.n - b.n));
      g.forEach((n, idx) => {
        const off = idx * spreadBeats;
        n.b = Math.round((n.b + off) * 1000) / 1000;
        n.d = Math.max(0.125, Math.round(Math.max(0.125, n.d - off * 0.5) * 1000) / 1000);
      });
    }
    return arr;
  }

  function reverseNotes(notes) {
    const arr = cloneNotes(notes);
    if (arr.length < 2) return arr;
    const minB = arr.reduce((m, n) => Math.min(m, n.b), Infinity);
    const maxB = arr.reduce((m, n) => Math.max(m, n.b + n.d), 0);
    return arr.map((n) => ({
      ...n,
      b: Math.max(0, Math.round((minB + (maxB - (n.b + n.d))) * 1000) / 1000),
    })).sort((a, b) => a.b - b.b);
  }

  function invertNotes(notes, rootKey, scaleId) {
    const arr = cloneNotes(notes);
    if (!arr.length) return arr;
    let lo = 127, hi = 0;
    for (const n of arr) { if (n.n < lo) lo = n.n; if (n.n > hi) hi = n.n; }
    const axis = (lo + hi) * 0.5;
    return arr.map((n) => {
      const mirrored = Math.round(axis * 2 - n.n);
      return {
        ...n,
        n: snapMidiToScale(Math.max(24, Math.min(104, mirrored)), rootKey, scaleId),
      };
    });
  }

  function scaleTimeNotes(notes, factor) {
    const arr = cloneNotes(notes);
    if (!arr.length || !factor || factor <= 0) return arr;
    const minB = arr.reduce((m, n) => Math.min(m, n.b), Infinity);
    return arr.map((n) => ({
      ...n,
      b: Math.max(0, Math.round((minB + (n.b - minB) * factor) * 1000) / 1000),
      d: Math.max(0.125, Math.round(n.d * factor * 1000) / 1000),
    }));
  }

  function arpeggiateChords(notes, stepBeats = 0.25, pattern = 'updown') {
    const arr = cloneNotes(notes);
    if (!arr.length) return arr;
    const sorted = arr.slice().sort((a, b) => a.b - b.b || a.n - b.n);
    const groups = [];
    for (const n of sorted) {
      const g = groups.find((grp) => Math.abs(grp[0].b - n.b) < 0.08);
      if (g) g.push(n);
      else groups.push([n]);
    }
    const out = [];
    for (const g of groups) {
      if (g.length < 2) {
        out.push(g[0]);
        continue;
      }
      g.sort((a, b) => a.n - b.n);
      const startB = g[0].b;
      const totalDur = g.reduce((mx, x) => Math.max(mx, x.d), stepBeats * g.length);
      const seq = pattern === 'updown' && g.length > 2
        ? [...g, ...g.slice(1, -1).reverse()]
        : pattern === 'down' ? [...g].reverse() : g;
      const steps = Math.max(g.length, Math.round(totalDur / stepBeats));
      for (let s = 0; s < steps; s++) {
        const src = seq[s % seq.length];
        const b = Math.round((startB + s * stepBeats) * 1000) / 1000;
        const d = Math.max(0.125, Math.round(stepBeats * 0.9 * 1000) / 1000);
        const vel = Math.max(40, Math.min(122, Math.round((src.vel || 92) * (s % 4 === 0 ? 1.05 : 0.88))));
        out.push({ ...src, b, d, vel });
      }
    }
    return out;
  }

  function quantizeNotes(notes, gridBeats = 0.5) {
    const g = Math.max(0.0625, Number(gridBeats) || 0.5);
    return cloneNotes(notes).map((n) => ({
      ...n,
      b: Math.max(0, Math.round(n.b / g) * g),
      d: Math.max(g * 0.5, Math.round(n.d / g) * g),
    }));
  }

  function humanizeNotes(notes, maxTimeBeats = 0.04, maxVelDelta = 14) {
    return cloneNotes(notes).map((n) => ({
      ...n,
      b: Math.max(0, Math.round((n.b + (Math.random() - 0.5) * 2 * maxTimeBeats) * 1000) / 1000),
      vel: Math.max(24, Math.min(126, Math.round((n.vel || 92) + (Math.random() - 0.5) * 2 * maxVelDelta))),
    }));
  }

  // ---- INSTANT MUSICAL GROOVE & SONG GENERATORS ----

  const VIBE_PRESETS = {
    cinematic_epic: {
      name: 'Cinematic Epic',
      bpm: 84,
      degrees: [0, 5, 2, 6],       // i - VI - III - VII
      voicing: '9th',
      chordRhythm: [[0, 3.85]],
      bassStyle: 'pedal',
      drumStyle: 'cinematic',
      arpStyle: 'ostinato',
    },
    liquid_dnb: {
      name: 'Liquid DnB',
      bpm: 174,
      degrees: [0, 5, 3, 4],       // i9 - VI9 - iv9 - v7
      voicing: '9th',
      chordRhythm: [[0, 1.75], [1.75, 2.15]],
      bassStyle: 'rolling_dnb',
      drumStyle: 'liquid_dnb',
      arpStyle: 'sparkle',
    },
    neosoul_jazz: {
      name: 'Neo-Soul Jazz',
      bpm: 92,
      degrees: [1, 4, 0, 5],       // ii9 - V9 - I9 - VI9
      voicing: '9th',
      chordRhythm: [[0, 1.4], [1.5, 0.9], [2.5, 1.4]],
      bassStyle: 'walking',
      drumStyle: 'boombap',
      arpStyle: 'topline',
    },
    lofi_chill: {
      name: 'Lofi Chill',
      bpm: 78,
      degrees: [3, 4, 0, 2],
      voicing: '7th',
      chordRhythm: [[0, 2.25], [2.5, 1.4]],
      bassStyle: 'pedal',
      drumStyle: 'boombap',
      arpStyle: 'topline',
    },
    euphoric_house: {
      name: 'Euphoric House',
      bpm: 124,
      degrees: [5, 6, 0, 2],
      voicing: '7th',
      chordRhythm: [[0, 0.65], [0.75, 0.65], [1.5, 0.9], [2.5, 0.65], [3.25, 0.65]],
      bassStyle: 'house_pulse',
      drumStyle: 'house',
      arpStyle: 'sparkle',
    },
    dark_techno: {
      name: 'Dark Techno',
      bpm: 132,
      degrees: [0, 0, 5, 6],
      voicing: 'power',
      chordRhythm: [[0, 0.45], [1.5, 0.45], [2.75, 0.45]],
      bassStyle: 'house_pulse',
      drumStyle: 'house',
      arpStyle: 'ostinato',
    },
    nordic_ambient: {
      name: 'Nordic Ambient',
      bpm: 68,
      degrees: [0, 3, 5, 4],
      voicing: 'sus4',
      chordRhythm: [[0, 3.9]],
      bassStyle: 'pedal',
      drumStyle: 'cinematic',
      arpStyle: 'topline',
    },
    pop_anthem: {
      name: 'Pop Anthem',
      bpm: 118,
      degrees: [0, 4, 5, 3],
      voicing: 'triad',
      chordRhythm: [[0, 1.85], [2, 1.85]],
      bassStyle: 'octave',
      drumStyle: 'garage',
      arpStyle: 'topline',
    },
  };

  function scaleDegreeMidi(rootKey, scaleId, octaveBase, deg) {
    const ivs = getScaleIntervals(scaleId);
    const len = ivs.length;
    const octShift = Math.floor(deg / len);
    const idx = ((deg % len) + len) % len;
    return octaveBase + (rootKey || 0) + octShift * 12 + ivs[idx];
  }

  function buildDegreeChord(rootKey, scaleId, octaveBase, deg, voicing) {
    const root = scaleDegreeMidi(rootKey, scaleId, octaveBase, deg);
    const raw = buildStampChord(root, voicing || '7th', rootKey, scaleId);
    // Smooth voice leading into comfortable mid register (48..76)
    return raw.map((n) => {
      let p = n;
      while (p > 76) p -= 12;
      while (p < 46) p += 12;
      return p;
    }).sort((a, b) => a - b);
  }

  function generateChordProgression(vibeId, rootKey, scaleId, bars = 8) {
    const v = VIBE_PRESETS[vibeId] || VIBE_PRESETS.cinematic_epic;
    const notes = [];
    for (let bar = 0; bar < bars; bar++) {
      const deg = v.degrees[bar % v.degrees.length];
      const ch = buildDegreeChord(rootKey, scaleId, 48, deg, v.voicing);
      for (const [off, dur] of v.chordRhythm) {
        ch.forEach((midi, idx) => {
          notes.push({
            b: Math.round((bar * 4 + off + idx * 0.025) * 1000) / 1000,
            d: dur,
            n: midi,
            vel: idx === 0 ? 92 : Math.max(66, 86 - idx * 4),
          });
        });
      }
    }
    return notes;
  }

  function extractBarRoots(chordNotes, bars, fallbackDegs, rootKey, scaleId) {
    const roots = [];
    for (let bar = 0; bar < bars; bar++) {
      const inBar = (chordNotes || []).filter((n) => n.b >= bar * 4 - 0.05 && n.b < (bar + 1) * 4 - 0.05);
      if (inBar.length) {
        let lowest = 127;
        for (const n of inBar) if (n.n < lowest) lowest = n.n;
        let bass = lowest;
        while (bass > 47) bass -= 12;
        while (bass < 31) bass += 12;
        roots.push(bass);
      } else {
        const deg = fallbackDegs[bar % fallbackDegs.length];
        let bass = scaleDegreeMidi(rootKey, scaleId, 36, deg);
        while (bass > 47) bass -= 12;
        roots.push(bass);
      }
    }
    return roots;
  }

  function generateBassline(vibeId, rootKey, scaleId, bars = 8, chordNotes = null) {
    const v = VIBE_PRESETS[vibeId] || VIBE_PRESETS.cinematic_epic;
    const roots = extractBarRoots(chordNotes, bars, v.degrees, rootKey, scaleId);
    const notes = [];
    for (let bar = 0; bar < bars; bar++) {
      const r = roots[bar];
      const b0 = bar * 4;
      if (v.bassStyle === 'rolling_dnb') {
        notes.push({ b: b0, d: 1.4, n: r, vel: 112 });
        notes.push({ b: b0 + 1.5, d: 0.9, n: r + 7, vel: 96 });
        notes.push({ b: b0 + 2.5, d: 1.35, n: r, vel: 108 });
      } else if (v.bassStyle === 'house_pulse') {
        for (let s = 0; s < 8; s++) {
          const off = s * 0.5;
          const oct = (s % 2 === 1) ? 12 : 0;
          notes.push({ b: b0 + off, d: 0.38, n: r + oct, vel: s % 2 === 0 ? 108 : 88 });
        }
      } else if (v.bassStyle === 'walking') {
        const fifth = snapMidiToScale(r + 7, rootKey, scaleId);
        const third = snapMidiToScale(r + 3, rootKey, scaleId);
        const approach = snapMidiToScale(roots[(bar + 1) % bars] - 1, rootKey, scaleId);
        [r, third, fifth, approach].forEach((n, i) => {
          notes.push({ b: b0 + i, d: 0.9, n, vel: i === 0 ? 104 : 90 });
        });
      } else if (v.bassStyle === 'octave') {
        notes.push({ b: b0, d: 0.9, n: r, vel: 108 });
        notes.push({ b: b0 + 1, d: 0.85, n: r + 12, vel: 92 });
        notes.push({ b: b0 + 2, d: 0.9, n: r, vel: 104 });
        notes.push({ b: b0 + 3, d: 0.45, n: r + 12, vel: 88 });
        notes.push({ b: b0 + 3.5, d: 0.45, n: snapMidiToScale(r + 7, rootKey, scaleId), vel: 94 });
      } else {
        notes.push({ b: b0, d: 3.85, n: r, vel: 106 });
      }
    }
    return notes;
  }

  function generateDrumGroove(styleOrVibe, bars = 8) {
    const v = VIBE_PRESETS[styleOrVibe];
    const style = v ? v.drumStyle : (styleOrVibe || 'liquid_dnb');
    const KICK = 36, SNARE = 38, CLAP = 39, HH = 42, OH = 46, CRASH = 49;
    const notes = [];
    for (let bar = 0; bar < bars; bar++) {
      const b0 = bar * 4;
      if (bar === 0 || bar % 4 === 0) notes.push({ b: b0, d: 0.5, n: CRASH, vel: 92 });
      if (style === 'liquid_dnb') {
        // Classic 2-step DnB break!
        notes.push({ b: b0 + 0.0, d: 0.35, n: KICK, vel: 118 });
        notes.push({ b: b0 + 1.0, d: 0.35, n: SNARE, vel: 114 });
        notes.push({ b: b0 + 2.5, d: 0.35, n: KICK, vel: 112 });
        notes.push({ b: b0 + 3.0, d: 0.35, n: SNARE, vel: 116 });
        for (let s = 0; s < 8; s++) {
          notes.push({ b: b0 + s * 0.5, d: 0.2, n: s === 7 ? OH : HH, vel: s % 2 === 0 ? 86 : 62 });
        }
        notes.push({ b: b0 + 1.75, d: 0.18, n: SNARE, vel: 52 });
        notes.push({ b: b0 + 2.25, d: 0.18, n: SNARE, vel: 48 });
      } else if (style === 'house') {
        for (let b = 0; b < 4; b++) {
          notes.push({ b: b0 + b, d: 0.35, n: KICK, vel: 118 });
          notes.push({ b: b0 + b + 0.5, d: 0.25, n: OH, vel: 88 });
          notes.push({ b: b0 + b + 0.25, d: 0.15, n: HH, vel: 54 });
        }
        notes.push({ b: b0 + 1, d: 0.3, n: CLAP, vel: 104 });
        notes.push({ b: b0 + 3, d: 0.3, n: CLAP, vel: 108 });
      } else if (style === 'boombap') {
        notes.push({ b: b0 + 0.0, d: 0.35, n: KICK, vel: 116 });
        notes.push({ b: b0 + 1.0, d: 0.35, n: SNARE, vel: 108 });
        notes.push({ b: b0 + 1.75, d: 0.35, n: KICK, vel: 96 });
        notes.push({ b: b0 + 2.5, d: 0.35, n: KICK, vel: 112 });
        notes.push({ b: b0 + 3.0, d: 0.35, n: SNARE, vel: 110 });
        for (let s = 0; s < 8; s++) {
          notes.push({ b: b0 + s * 0.5 + (s % 2 === 1 ? 0.04 : 0), d: 0.2, n: HH, vel: s % 2 === 0 ? 82 : 58 });
        }
      } else if (style === 'garage') {
        notes.push({ b: b0 + 0.0, d: 0.35, n: KICK, vel: 116 });
        notes.push({ b: b0 + 1.0, d: 0.3, n: SNARE, vel: 106 });
        notes.push({ b: b0 + 2.25, d: 0.35, n: KICK, vel: 104 });
        notes.push({ b: b0 + 3.0, d: 0.3, n: SNARE, vel: 110 });
        for (let s = 0; s < 8; s++) {
          notes.push({ b: b0 + s * 0.5 + (s % 2 === 1 ? 0.06 : 0), d: 0.2, n: s % 4 === 2 ? OH : HH, vel: 78 });
        }
      } else {
        // Cinematic half-time pulse
        notes.push({ b: b0 + 0.0, d: 0.6, n: KICK, vel: 118 });
        notes.push({ b: b0 + 2.0, d: 0.5, n: SNARE, vel: 104 });
        notes.push({ b: b0 + 3.5, d: 0.35, n: KICK, vel: 94 });
      }
    }
    return notes;
  }

  function generateMelodyOrArp(vibeId, rootKey, scaleId, bars = 8, chordNotes = null) {
    const v = VIBE_PRESETS[vibeId] || VIBE_PRESETS.cinematic_epic;
    const notes = [];
    const motifSteps = [
      [0, 1.5, 4], [1.5, 0.5, 3], [2.0, 1.0, 2], [3.0, 1.0, 4],
      [4.0, 1.5, 5], [5.5, 0.5, 4], [6.0, 1.5, 2], [7.5, 0.5, 1],
    ];
    for (let bar = 0; bar < bars; bar++) {
      const deg = v.degrees[bar % v.degrees.length];
      const ch = buildDegreeChord(rootKey, scaleId, 60, deg, v.voicing);
      const b0 = bar * 4;
      if (v.arpStyle === 'sparkle' || v.arpStyle === 'ostinato') {
        const step = v.arpStyle === 'ostinato' ? 0.5 : 0.25;
        const seq = [...ch, ch[0] + 12, ...ch.slice(1).reverse()];
        const count = Math.round(4 / step);
        for (let s = 0; s < count; s++) {
          notes.push({
            b: Math.round((b0 + s * step) * 1000) / 1000,
            d: Math.round(step * 0.85 * 1000) / 1000,
            n: seq[s % seq.length],
            vel: s % 4 === 0 ? 96 : 74,
          });
        }
      } else {
        const half = bar % 2;
        const slice = motifSteps.filter((m) => (half === 0 ? m[0] < 4 : m[0] >= 4));
        slice.forEach(([pos, dur, degOff]) => {
          const pitch = scaleDegreeMidi(rootKey, scaleId, 60, deg + degOff);
          notes.push({
            b: Math.round((b0 + (pos % 4)) * 1000) / 1000,
            d: Math.round(dur * 0.92 * 1000) / 1000,
            n: Math.min(88, Math.max(55, pitch)),
            vel: 94,
          });
        });
      }
    }
    return notes;
  }

  // ---- TAP TEMPO CALCULATOR ----
  function createTapTempo(onBpm) {
    let taps = [];
    return function tap() {
      const now = performance.now();
      if (taps.length && now - taps[taps.length - 1] > 2400) taps = [];
      taps.push(now);
      if (taps.length > 6) taps.shift();
      if (taps.length >= 2) {
        let sum = 0;
        for (let i = 1; i < taps.length; i++) sum += taps[i] - taps[i - 1];
        const avgMs = sum / (taps.length - 1);
        const bpm = Math.max(40, Math.min(220, Math.round(60000 / avgMs)));
        if (typeof onBpm === 'function') onBpm(bpm, taps.length);
        return bpm;
      }
      return null;
    };
  }

  const AetherMusicTools = {
    VERSION: '1.0.0',
    SCALE_INTERVALS,
    TRACK_COLORS,
    VIBE_PRESETS,
    getScaleIntervals,
    isInScale,
    snapMidiToScale,
    getVisiblePitches,
    buildStampChord,
    transposeNotes,
    snapNotesToScale,
    strumNotes,
    reverseNotes,
    invertNotes,
    scaleTimeNotes,
    arpeggiateChords,
    quantizeNotes,
    humanizeNotes,
    generateChordProgression,
    generateBassline,
    generateDrumGroove,
    generateMelodyOrArp,
    createTapTempo,
  };

  if (global) global.AetherMusicTools = AetherMusicTools;
  if (typeof module !== 'undefined' && module.exports) module.exports = AetherMusicTools;
})(typeof window !== 'undefined' ? window : globalThis);
