// Harmony Real-Time Procedural Liminal, Aquatic & Horror Ambience Engine (music.ce-net.com)
// Zero-dependency browser ES module for game ambience beds, water-slide hydro-tubes,
// underwater muffle filters, serene liminal Dream harmonic beds, and eerie Nightmare atmospheres.
// Works seamlessly inline (Node/OfflineAudioContext/Safari) or off-thread via Web Worker.

const TAU = Math.PI * 2;

function clamp(v, lo = 0, hi = 1) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function toNum(v) {
  return typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
}

// Seamless equal-power crossfaded stereo loop builder (RMS normalized to ~0.12)
function buildLoop(sec, fill, sr = 24000) {
  const n = Math.max(256, (sec * sr) | 0);
  const x = Math.min((2 * sr) | 0, (n / 3) | 0);
  const L = new Float32Array(n + x);
  const R = new Float32Array(n + x);
  fill(L, R, sr, n + x);
  const out = [new Float32Array(n), new Float32Array(n)];
  let e = 0;
  [L, R].forEach((s, c) => {
    const o = out[c];
    for (let i = 0; i < n; i++) {
      o[i] = i < x
        ? s[i] * Math.sin((i / x) * (TAU / 4)) + s[n + i] * Math.cos((i / x) * (TAU / 4))
        : s[i];
      e += o[i] * o[i];
    }
  });
  const k = 0.12 / Math.sqrt(e / (2 * n) + 1e-12);
  for (let c = 0; c < 2; c++) {
    const o = out[c];
    for (let i = 0; i < n; i++) o[i] = clamp(o[i] * k, -0.95, 0.95);
  }
  return out;
}

const makePink = () => {
  let a = 0, b = 0, c = 0;
  return () => {
    const w = Math.random() * 2 - 1;
    a = 0.99765 * a + w * 0.099;
    b = 0.963 * b + w * 0.2965;
    c = 0.57 * c + w * 1.0527;
    return (a + b + c + w * 0.1848) * 0.2;
  };
};

const makeLow = (f, sr) => {
  const a = 1 - Math.exp((-TAU * Math.max(5, f)) / sr);
  let y = 0;
  return v => (y += (v - y) * a);
};

const makeDrift = (sec, sr) => {
  let a = Math.random(), b = Math.random(), t = 0, n = Math.max(8, sec * sr);
  return () => {
    if (++t >= n) {
      a = b;
      b = Math.random();
      t = 0;
      n = Math.max(8, sec * sr * (0.6 + Math.random() * 0.8));
    }
    const u = t / n;
    return a + (b - a) * u * u * (3 - 2 * u);
  };
};

// Ventilation air
const genAir = (L, R, sr, n) => {
  [L, R].forEach(o => {
    const p = makePink(), a = makeLow(260, sr), b = makeLow(260, sr), c = makeLow(1100, sr), h = makeLow(38, sr), d = makeDrift(5, sr);
    for (let i = 0; i < n; i++) {
      const w = p(), v = b(a(w));
      o[i] = (v - h(v)) * (0.86 + 0.14 * d()) + c(w) * 0.055;
    }
  });
};

// Lush pool water lapping against glazed tile: warm buoyant wavelets + soft water slaps + tiny bubble glints (never static hiss)
const genLap = (L, R, sr, n) => {
  const f = [makeLow(480, sr), makeLow(480, sr)];
  const b = [makeLow(115, sr), makeLow(115, sr)];
  const p = [makePink(), makePink()];
  const env = [new Float32Array(n), new Float32Array(n)];
  const bub = [new Float32Array(n), new Float32Array(n)];
  for (let t = 0; t < n; t += (sr * (0.28 + Math.random() * 0.95)) | 0) {
    const len = (sr * (0.26 + Math.random() * 0.55)) | 0;
    const g = 0.18 + Math.random() ** 2 * 0.82;
    const pan = Math.random();
    for (let i = 0; i < len && t + i < n; i++) {
      const u = i / len;
      const e = Math.sin(Math.PI * Math.pow(u, 0.58)) ** 2 * g;
      env[0][t + i] += e * (1 - pan * 0.65);
      env[1][t + i] += e * (0.35 + pan * 0.65);
    }
    // Occasional gentle resonant bubble pop riding on the wavelet crest
    if (Math.random() < 0.45) {
      const bt = t + ((len * 0.35) | 0);
      const blen = (sr * (0.03 + Math.random() * 0.035)) | 0;
      const bf0 = 380 + Math.random() * 440;
      const side = Math.random() < 0.5 ? 0 : 1;
      for (let i = 0; i < blen && bt + i < n; i++) {
        const u = i / blen;
        const ph = TAU * (bf0 * (1 + 0.42 * u)) * (i / sr);
        bub[side][bt + i] += Math.sin(ph) * Math.sin(Math.PI * u) * Math.exp(-u * 3.2) * 0.085;
      }
    }
  }
  const d = makeDrift(2.4, sr);
  [L, R].forEach((o, c) => {
    for (let i = 0; i < n; i++) {
      const v = f[c](p[c]());
      const wave = (v - b[c](v)) * (0.12 + env[c][i]);
      const lowRoll = b[c](v) * (0.18 + 0.12 * d());
      o[i] = wave + lowRoll + bub[c][i];
    }
  });
};

// Water rushing through a hydro-tube / slide: rich turbulent flow + micro-bubble shimmer
const genRush = (L, R, sr, n) => {
  [L, R].forEach(o => {
    const p = makePink(), a = makeLow(2600, sr), mid = makeLow(680, sr), h = makeLow(82, sr);
    const d1 = makeDrift(0.32, sr), d2 = makeDrift(0.085, sr);
    for (let i = 0; i < n; i++) {
      const w = p();
      const v = a(w);
      const body = (v - h(v)) * (0.64 + 0.24 * d1() + 0.12 * d2());
      const foam = (v - mid(w)) * (0.14 + 0.16 * d2());
      o[i] = body + foam;
    }
  });
};

// Lava melt / viscous subterranean magma
const genMelt = (L, R, sr, n) => {
  [L, R].forEach(o => {
    const p = makePink(), a = makeLow(95, sr), b = makeLow(145, sr), d = makeDrift(1.1, sr);
    for (let i = 0; i < n; i++) o[i] = b(a(p())) * (0.5 + 0.5 * d());
  });
};

// Boiling lava hiss & crackling steam bed (thermal micro-pops + scalding mist hiss)
const genSteam = (L, R, sr, n) => {
  [L, R].forEach(o => {
    const p = makePink(), hi = makeLow(4200, sr), mid = makeLow(920, sr), d1 = makeDrift(0.9, sr), d2 = makeDrift(0.18, sr);
    for (let i = 0; i < n; i++) {
      const w = p();
      const hiss = (hi(w) - mid(w)) * (0.48 + 0.34 * d1() + 0.18 * d2());
      const crackle = Math.random() < 0.0038 ? (Math.random() * 2 - 1) * (0.35 + Math.random() * 0.45) : 0;
      o[i] = hiss + crackle * 0.42;
    }
  });
};

// Open sky / shaft wind
const genWind = (L, R, sr, n) => {
  const d = makeDrift(3.2, sr);
  const g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = d();
  [L, R].forEach(o => {
    const p = makePink(), h = makeLow(120, sr);
    let y = 0;
    for (let i = 0; i < n; i++) {
      const a = 1 - Math.exp((-TAU * (260 + 700 * g[i])) / sr);
      y += (p() - y) * a;
      o[i] = (y - h(y)) * (0.35 + 0.65 * g[i]);
    }
  });
};

// Distant industrial works machinery
const genWorks = (L, R, sr, n) => {
  const p = makePink(), a = makeLow(150, sr), b = makeLow(420, sr), h = makeLow(30, sr), d = makeDrift(2.6, sr);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const turn = 0.5 + 0.5 * Math.sin(TAU * t * 1.0);
    const w = p(), v = a(w);
    const hum = Math.sin(TAU * 49 * t) * 0.10 + Math.sin(TAU * 98.2 * t + 0.6 * turn) * 0.045 + Math.sin(TAU * 24.5 * t) * 0.09;
    const q = (v - h(v)) * (0.7 + 0.6 * turn ** 3) + (b(w) - v) * 0.10 * (0.4 + 0.6 * d()) + hum * (0.7 + 0.3 * turn);
    L[i] = q * (0.85 + 0.15 * turn);
    R[i] = q * (1 - 0.15 * turn);
  }
};

// Serene liminal Dream-mode resonant architectural harmonic bed (Harmony felt/cathedral-inspired Dorian air choir)
// Whisper-quiet slowly breathing fifths & ninths — evokes sunlit infinite tiled poolrooms & vaulted galleries.
const genDream = (L, R, sr, n) => {
  const pL = makePink(), pR = makePink();
  const lpL = makeLow(640, sr), lpR = makeLow(640, sr);
  // Warm D Dorian / Lydian liminal resonance: D2 (73.42), A2 (110), E3 (164.81), F#3/A3 shimmer (220, 293.66, 329.63)
  const partials = [
    [110.0,  0.34, 0.09, 0.0],
    [164.81, 0.26, 0.13, 1.1],
    [220.0,  0.22, 0.07, 2.3],
    [293.66, 0.14, 0.11, 3.7],
    [329.63, 0.11, 0.15, 4.9],
    [440.0,  0.06, 0.19, 0.6],
  ];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let sL = lpL(pL()) * 0.14;
    let sR = lpR(pR()) * 0.14;
    for (let k = 0; k < partials.length; k++) {
      const [f, amp, rate, ph] = partials[k];
      const swellL = 0.52 + 0.48 * Math.sin(TAU * rate * t + ph);
      const swellR = 0.52 + 0.48 * Math.sin(TAU * rate * t + ph + 0.9);
      const det = 1 + 0.0014 * Math.sin(TAU * 0.17 * t + k);
      sL += Math.sin(TAU * f * det * t) * amp * swellL;
      sR += Math.sin(TAU * f * (2 - det) * t + 0.4 * k) * amp * swellR;
    }
    L[i] = sL;
    R[i] = sR;
  }
};

// Far-distance 6-line FDN dispersion for eerie distant facility / nightmare sounds
function applyDistance(dry, sr, tail, cut) {
  const n = (dry.length + tail * sr) | 0;
  const out = [new Float32Array(n), new Float32Array(n)];
  out.forEach((o, c) => {
    const L = [1687, 1993, 2399, 2903, 3511, 4211].map(v => Math.max(16, (((v + c * 37) * sr) / 24000) | 0));
    const B = L.map(v => new Float32Array(v));
    const P = L.map(() => 0);
    const F = L.map(() => makeLow(cut, sr));
    const a = makeLow(cut * 1.2, sr), b = makeLow(cut * 1.6, sr), hp = makeLow(24, sr);
    const g = L.map(v => Math.pow(10, (-3 * v) / sr / tail));
    for (let i = 0; i < n; i++) {
      const x = b(a(i < dry.length ? dry[i] : 0));
      let s = 0, sum = 0;
      const y = L.map((_, k) => B[k][P[k]]);
      for (const v of y) sum += v;
      for (let k = 0; k < 6; k++) {
        s += y[k] * (k & 1 ? -1 : 1);
        B[k][P[k]] = F[k]((y[k] - sum / 3) * g[k] + x);
        P[k] = (P[k] + 1) % L[k];
      }
      const v = x * 0.35 + s * 0.45;
      o[i] = v - hp(v);
    }
  });
  let m = 1e-9;
  for (const o of out) for (const v of o) m = Math.max(m, Math.abs(v));
  const scale = 0.8 / m;
  for (const o of out) {
    for (let i = 0; i < n; i++) o[i] *= scale * Math.min(1, (n - i) / (sr * 0.8));
  }
  return out;
}

function genBeast(sr, k) {
  const idx = ((k | 0) % 4 + 4) % 4;
  const T = [4.6, 3.1, 6.2, 2.2][idx];
  const n = (T * sr) | 0;
  const o = new Float32Array(n);
  const p = makePink();
  const f0 = [41, 52, 34, 60][idx];
  const r1 = makeLow(170, sr), r2 = makeLow(300, sr), jit = makeDrift(0.045, sr), slow = makeDrift(0.8, sr);
  let ph = 0, y1 = 0, y2 = 0;
  const w = (TAU * [265, 320, 225, 350][idx]) / sr;
  const q = 0.985;
  for (let i = 0; i < n; i++) {
    const u = i / n;
    const env = Math.sin(Math.PI * Math.pow(Math.min(1, u * 1.02), [0.45, 0.6, 0.35, 0.5][idx])) ** 1.4
      * (idx === 2 ? 0.55 + 0.45 * Math.sin(TAU * u * 2.5) ** 2 : 1);
    const f = f0 * (1 + 0.35 * Math.sin(Math.PI * Math.pow(u, 0.7)) - 0.25 * u) * (1 + 0.16 * (jit() - 0.5)) * (1 + 0.10 * slow());
    ph += f / sr;
    const c = ph % 1, sub = (ph * 0.5) % 1;
    const pulse = (c < 0.32 ? Math.sin((Math.PI * c) / 0.32) : 0) - 0.2 + (sub < 0.2 ? 0.5 : 0);
    const x = r2(pulse * 0.8 + p() * 0.9 * (0.4 + 0.6 * (c < 0.4 ? 1 : 0)));
    const y = x + 2 * q * Math.cos(w) * y1 - q * q * y2;
    y2 = y1; y1 = y;
    o[i] = Math.tanh((r1(x) * 0.9 + y * 0.11) * 2.6) * env;
  }
  return applyDistance(o, sr, 6.5, 900);
}

function genStrain(sr, k) {
  const T = 5.5, n = (T * sr) | 0;
  const o = new Float32Array(n), p = makePink(), st = makeDrift(0.12, sr), pull = makeDrift(1.1, sr);
  const M = [57, 91, 133, 204, 287].map(f => [f * (1 + (k | 0) * 0.13), 0, 0]);
  for (let i = 0; i < n; i++) {
    const u = i / n, env = Math.sin(Math.PI * u) ** 0.8;
    const grip = Math.max(0, st() - 0.45) * 2 * pull();
    const x = p() * grip * env;
    let s = 0;
    for (const m of M) {
      const w = (TAU * m[0] * (1 - 0.10 * u + 0.04 * pull())) / sr;
      const y = x + 2 * 0.9992 * Math.cos(w) * m[1] - 0.9984 * m[2];
      m[2] = m[1]; m[1] = y;
      s += y * w * 2;
    }
    o[i] = Math.tanh(s * 1.2);
  }
  return applyDistance(o, sr, 5.5, 520);
}

function genBlow(sr, k) {
  const n = (1.6 * sr) | 0;
  const o = new Float32Array(n), p = makePink(), a = makeLow(90, sr), b = makeLow(420, sr);
  const hits = k ? [[0, 1]] : [[0, 1], [0.62, 0.8]];
  for (const [at, g] of hits) {
    for (let i = (at * sr) | 0; i < n; i++) {
      const t = i / sr - at;
      o[i] += g * (Math.sin(TAU * (36 * t + (14 * (1 - Math.exp(-t * 18))) / 18 * 3)) * Math.exp(-t * 5) + a(p()) * 3 * Math.exp(-t * 9) + b(p()) * 1.4 * Math.exp(-t * 14));
    }
  }
  return applyDistance(o, sr, 6, 600);
}

// Synthetic tiled-room impulse response with natural early reflections and HF damping
function genIR(s, sr) {
  const dur = clamp(Number(s) || 1.0, 0.15, 6.0);
  const rate = clamp(Number(sr) || 44100, 8000, 192000);
  const n = Math.max(128, (dur * 1.15 * rate) | 0);
  const b = [new Float32Array(n), new Float32Array(n)];
  for (const d of b) {
    let y = 0, h = 0;
    const pre = Math.min(n - 1, (0.012 * dur * rate) | 0);
    for (let i = pre; i < n; i++) {
      const t = i / rate;
      const a = 0.10 + 0.42 * Math.exp((-t * 3.2) / dur);
      y += (Math.random() * 2 - 1 - y) * a;
      h += (y - h) * 0.02;
      d[i] = (y - h) * Math.exp((-6.9 * t) / dur) * Math.min(1, (i - pre) / (0.02 * rate));
    }
    for (let k = 0; k < 7; k++) {
      const at = ((0.006 + 0.009 * k * (0.8 + Math.random() * 0.5)) * (0.6 + dur * 0.5) * rate) | 0;
      const g = 0.34 * Math.pow(0.74, k) * (Math.random() < 0.5 ? -1 : 1);
      for (let q = 0; q < 14 && at + q < n; q++) {
        d[at + q] += g * Math.sin((Math.PI * (q + 1)) / 15) * 0.35;
      }
    }
  }
  return b;
}

export const AMBIENCE_RECIPES = {
  ir: (s, sr = 44100) => [genIR(s, sr), sr],
  air: () => [buildLoop(19, genAir, 24000), 24000],
  lap: () => [buildLoop(23, genLap, 24000), 24000],
  rush: () => [buildLoop(11, genRush, 24000), 24000],
  melt: () => [buildLoop(13, genMelt, 24000), 24000],
  steam: () => [buildLoop(11, genSteam, 24000), 24000],
  wind: () => [buildLoop(17, genWind, 24000), 24000],
  works: () => [buildLoop(12, genWorks, 24000), 24000],
  dream: () => [buildLoop(16, genDream, 24000), 24000],
  beast: (k = 0) => [genBeast(12000, k), 12000],
  strain: (k = 0) => [genStrain(12000, k), 12000],
  blow: (k = 0) => [genBlow(12000, k), 12000],
};

// If loaded directly as a Module Worker, serve recipe generation off-thread automatically!
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = e => {
    const [id, k, ...a] = e.data;
    const fn = AMBIENCE_RECIPES[k];
    if (!fn) return;
    const [d, sr] = fn(...a);
    self.postMessage([id, d, sr], d.map(v => v.buffer));
  };
}

let sharedWorker = null;
let reqId = 0;
const pending = new Map();

/**
 * Create a buffer maker that runs AMBIENCE_RECIPES off-thread in a Worker when available,
 * or inline in OfflineAudioContext / Node / non-Worker environments.
 */
export function createBufferMaker(ctx, { worker = true } = {}) {
  return (k, ...a) => {
    const pack = ([d, sr]) => {
      const b = ctx.createBuffer(d.length, d[0].length, sr);
      d.forEach((v, c) => {
        if (b.copyToChannel) b.copyToChannel(v, c);
        else b.getChannelData(c).set(v);
      });
      return b;
    };
    const fn = AMBIENCE_RECIPES[k];
    if (!fn) return Promise.reject(new Error(`Unknown ambience recipe: ${k}`));
    if (!worker || ctx.startRendering || typeof Worker === 'undefined') {
      return Promise.resolve(pack(fn(...a)));
    }
    try {
      if (!sharedWorker) {
        sharedWorker = new Worker(new URL('./game-ambience.js', import.meta.url), { type: 'module' });
        sharedWorker.onmessage = e => {
          pending.get(e.data[0])?.(e.data.slice(1));
          pending.delete(e.data[0]);
        };
        sharedWorker.onerror = () => {
          sharedWorker = null;
        };
      }
      return new Promise(resolve => {
        pending.set(++reqId, v => resolve(pack(v)));
        sharedWorker.postMessage([reqId, k, ...a]);
      });
    } catch {
      return Promise.resolve(pack(fn(...a)));
    }
  };
}

/**
 * Create the Harmony procedural ambience system (beds, water-slide hydro rig, underwater filter,
 * Dream harmonic resonance, Nightmare dread pressure, echoing pool drips, and distant dark events).
 */
export function createGameAmbience(ctx, out, room = out, make = createBufferMaker(ctx)) {
  if (!ctx || !out) {
    return { set: () => {}, dispose: () => {} };
  }

  let disposed = false;
  const lay = {};
  const ownedNodes = [];
  const ownedSources = [];
  let want = null;

  const glide = (param, prev, next, tau, eps = 0.003) => {
    if (!param || !Number.isFinite(next) || Math.abs(prev - next) < eps) return prev;
    const t = Math.max(0, ctx.currentTime || 0);
    if (param.setTargetAtTime) param.setTargetAtTime(next, t, Math.max(0.01, tau));
    else param.value = next;
    return next;
  };
  const to = (k, v, tau) => {
    const l = lay[k];
    if (!l) return;
    l.v = glide(l.g.gain, l.v, clamp(v, 0, 1), tau, 0.003);
  };

  // Master ambience underwater muffle filter
  const ambIn = ctx.createGain();
  const uwLP = ctx.createBiquadFilter();
  uwLP.type = 'lowpass';
  uwLP.frequency.value = Math.min(18000, (ctx.sampleRate || 44100) * 0.44);
  uwLP.Q.value = 0.707;
  ambIn.connect(uwLP);
  uwLP.connect(out);
  ownedNodes.push(ambIn, uwLP);
  let uwCut = uwLP.frequency.value;
  let uwQ = 0.707;

  // --- Underwater pressure rumble (warm sub-120 Hz aquatic cocoon when submerged)
  const uwRumbleGain = ctx.createGain();
  uwRumbleGain.gain.value = 0;
  uwRumbleGain.connect(out); // bypasses uwLP so warm sub pressure stays full
  ownedNodes.push(uwRumbleGain);
  lay.underwater = { g: uwRumbleGain, v: 0 };

  // --- Lit rooms: fluorescent / ballast lamp hum
  {
    const g = ctx.createGain();
    g.gain.value = 0;
    for (const [f, a] of [[100, 0.60], [100.23, 0.36], [200.05, 0.22]]) {
      const o = ctx.createOscillator(), q = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      q.gain.value = a;
      o.connect(q); q.connect(g);
      o.start();
      ownedNodes.push(o, q);
      ownedSources.push(o);
    }
    g.connect(ambIn);
    ownedNodes.push(g);
    lay.hum = { g, v: 0 };
  }

  // --- Dark / Nightmare levels: deep sub-floor pressure (subtle beating infrasonic weight)
  const pressGain = ctx.createGain();
  pressGain.gain.value = 0;
  for (const [f, a] of [[35, 0.55], [35.16, 0.45]]) {
    const o = ctx.createOscillator(), q = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = f;
    q.gain.value = a;
    o.connect(q); q.connect(pressGain);
    o.start();
    ownedNodes.push(o, q);
    ownedSources.push(o);
  }
  pressGain.connect(ambIn);
  ownedNodes.push(pressGain);
  lay.pressure = { g: pressGain, v: 0 };

  // --- Ventilation ('air') + dark pressure tap + underwater low-rumble tap
  let airLP = null, airCut = 1200;
  make('air').then(b => {
    if (disposed) return;
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.loop = true;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = airCut;
    lp.Q.value = 0.7;
    const g = ctx.createGain();
    g.gain.value = 0;
    s.connect(lp); lp.connect(g); g.connect(ambIn);

    const plp = ctx.createBiquadFilter();
    plp.type = 'lowpass';
    plp.frequency.value = 72;
    plp.Q.value = 0.85;
    const pg = ctx.createGain();
    pg.gain.value = 0.48;
    s.connect(plp); plp.connect(pg); pg.connect(pressGain);

    // Warm underwater sub-120 Hz flow tap
    const ulp = ctx.createBiquadFilter();
    ulp.type = 'lowpass';
    ulp.frequency.value = 140;
    ulp.Q.value = 1.2;
    const ug = ctx.createGain();
    ug.gain.value = 0.9;
    s.connect(ulp); ulp.connect(ug); ug.connect(uwRumbleGain);

    s.start(0, Math.random() * (b.duration || 1));
    airLP = lp;
    lay.air = { g, v: 0 };
    ownedNodes.push(s, lp, g, plp, pg, ulp, ug);
    ownedSources.push(s);
    if (want) set(want);
  }).catch(() => {});

  // --- Simple looped beds: pool water lapping, lava melt, boiling steam hiss, distant works, and liminal Dream bed
  for (const k of ['lap', 'melt', 'steam', 'works', 'dream']) {
    make(k).then(b => {
      if (disposed) return;
      const s = ctx.createBufferSource(), g = ctx.createGain();
      s.buffer = b;
      s.loop = true;
      g.gain.value = 0;
      s.connect(g); g.connect(ambIn);
      s.start(0, Math.random() * (b.duration || 1));
      lay[k] = { g, v: 0 };
      ownedNodes.push(s, g);
      ownedSources.push(s);
      if (want) set(want);
    }).catch(() => {});
  }

  // --- Wind bed + open-slide rushing wind tap
  let slideWind = null;
  make('wind').then(b => {
    if (disposed) return;
    const s = ctx.createBufferSource(), g = ctx.createGain();
    s.buffer = b;
    s.loop = true;
    g.gain.value = 0;
    s.connect(g); g.connect(ambIn);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 360;
    bp.Q.value = 0.9;
    const swg = ctx.createGain();
    swg.gain.value = 0;
    s.connect(bp); bp.connect(swg); swg.connect(ambIn);

    s.start(0, Math.random() * (b.duration || 1));
    lay.wind = { g, v: 0 };
    slideWind = { bp, g: swg, f: 360, v: 0 };
    ownedNodes.push(s, g, bp, swg);
    ownedSources.push(s);
    if (want) set(want);
  }).catch(() => {});

  // --- Hydro-tube Slide water-rush (0..18 m/s) + Doppler acceleration shift + banking stereo pan + closed-pipe resonance
  let slideRig = null;
  make('rush').then(b => {
    if (disposed) return;
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.loop = true;
    s.playbackRate.value = 0.72;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 500;
    lp.Q.value = 0.72;
    const wg = ctx.createGain();
    wg.gain.value = 0;

    const p1 = ctx.createBiquadFilter();
    p1.type = 'bandpass';
    p1.frequency.value = 165;
    p1.Q.value = 3.6;
    const p2 = ctx.createBiquadFilter();
    p2.type = 'bandpass';
    p2.frequency.value = 350;
    p2.Q.value = 4.2;
    const pg = ctx.createGain();
    pg.gain.value = 0;

    const slidePan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    const slideOut = slidePan || ambIn;
    if (slidePan) {
      slidePan.pan.value = 0;
      slidePan.connect(ambIn);
      ownedNodes.push(slidePan);
    }

    s.connect(lp); lp.connect(wg); wg.connect(slideOut);
    s.connect(p1); p1.connect(pg);
    s.connect(p2); p2.connect(pg);
    pg.connect(slideOut);

    s.start(0, Math.random() * (b.duration || 1));
    slideRig = { s, lp, wg, p1, p2, pg, panNode: slidePan, pan: 0, rate: 0.72, cut: 500, wv: 0, f1: 165, f2: 350, pv: 0 };

    const fs = ctx.createBufferSource();
    fs.buffer = b;
    fs.loop = true;
    fs.playbackRate.value = 0.86;
    const flp = ctx.createBiquadFilter();
    flp.type = 'lowpass';
    flp.frequency.value = 980;
    flp.Q.value = 0.7;
    const fg = ctx.createGain();
    fg.gain.value = 0;
    fs.connect(flp); flp.connect(fg); fg.connect(ambIn);
    fs.start(0, Math.random() * (b.duration || 1));
    lay.fall = { g: fg, v: 0 };

    ownedNodes.push(s, lp, wg, p1, p2, pg, fs, flp, fg);
    ownedSources.push(s, fs);
    if (want) set(want);
  }).catch(() => {});

  // --- Far off in the dark / Nightmare: sparse distant structure/creature sounds
  const far = [];
  for (const [k, n] of [['beast', 4], ['strain', 2], ['blow', 2]]) {
    for (let i = 0; i < n; i++) make(k, i).then(b => { if (!disposed) far.push([k, b]); }).catch(() => {});
  }
  let hour = (ctx.currentTime || 0) + 16;
  let was = null;
  const distant = s => {
    if (disposed) return;
    const o = far.filter(q => q !== was && (q[0] !== 'strain' || clamp(s.works) > 0.3 || Math.random() < 0.3));
    if (!o.length) return;
    const q = was = o[(Math.random() * o.length) | 0];
    const a = ctx.createBufferSource(), g = ctx.createGain();
    a.buffer = q[1];
    a.playbackRate.value = 0.82 + Math.random() * 0.3;
    g.gain.value = clamp((0.14 + 0.24 * Math.random()) * (q[0] === 'blow' ? 1.12 : 1), 0, 0.45);
    let tail = g;
    const nodes = [a, g];
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.random() * 1.4 - 0.7;
      g.connect(p);
      tail = p;
      nodes.push(p);
    }
    a.connect(g);
    tail.connect(ambIn);
    a.start();
    a.onended = () => {
      for (const n of nodes) { try { n.disconnect(); } catch {} }
    };
  };

  // Helper: listener-relative stereo pan & air-absorption cutoff for localized environmental events
  function eventSpatial(targetPos, s) {
    let pan = Math.random() * 1.6 - 0.8;
    let lpCut = 2600 + Math.random() * 3400;
    const lis = s?.listenerPos;
    const right = s?.listenerRight || s?.right;
    if (Array.isArray(targetPos) && targetPos.length >= 3 && Array.isArray(lis) && lis.length >= 3) {
      const dx = targetPos[0] - lis[0];
      const dy = targetPos[1] - lis[1];
      const dz = targetPos[2] - lis[2];
      const dist = Math.hypot(dx, dy, dz);
      if (Array.isArray(right) && dist > 0.2) {
        const rx = Number(right[0]) || 0;
        const rz = Number(right.length >= 3 ? right[2] : right[1]) || 0;
        const rl = Math.hypot(rx, rz) || 1;
        const side = (dx * (rx / rl) + dz * (rz / rl)) / Math.max(0.5, Math.hypot(dx, dz));
        pan = clamp(side * 0.82 + (Math.random() - 0.5) * 0.25, -0.9, 0.9);
      }
      lpCut = clamp(1200 + 6200 * Math.exp(-dist / 16), 1100, 7400);
    }
    return { pan, lpCut };
  }

  // --- Echoing pool water drips: Minnaert bubble chirp with 3D stereo pan & air absorption into room reverb
  const drip = (wet, s) => {
    if (disposed) return;
    const t = Math.max(0, ctx.currentTime || 0) + 0.02;
    const o = ctx.createOscillator(), g = ctx.createGain(), lp = ctx.createBiquadFilter();
    const f = 430 + Math.random() * 440;
    const d = 0.024 + Math.random() * 0.028;
    const v = clamp((0.015 + Math.random() * 0.026) * (0.35 + 0.65 * wet), 0.004, 0.05);
    const sp = eventSpatial(s?.waterPos, s);
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(sp.lpCut, t);
    o.type = 'sine';
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f * (1.34 + Math.random() * 0.18), t + d * 3);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v, t + 0.003);
    g.gain.setTargetAtTime(0, t + 0.004, d);
    const nodes = [o, lp, g];
    let tail = g;
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = sp.pan;
      g.connect(p);
      tail = p;
      nodes.push(p);
    }
    o.connect(lp);
    lp.connect(g);
    tail.connect(room);
    o.start(t);
    o.stop(t + 0.45);
    o.onended = () => {
      for (const n of nodes) { try { n.disconnect(); } catch {} }
    };
  };

  // --- Boiling lava magma pop & hiss micro-event ---
  const lavaPop = (lava, s) => {
    if (disposed) return;
    const t = Math.max(0, ctx.currentTime || 0) + 0.02;
    const o = ctx.createOscillator(), g = ctx.createGain(), lp = ctx.createBiquadFilter();
    const f = 72 + Math.random() * 58;
    const sp = eventSpatial(s?.lavaPos, s);
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.min(sp.lpCut, 1800), t);
    o.type = 'sine';
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f * (1.55 + Math.random() * 0.35), t + 0.055);
    const peak = clamp((0.024 + Math.random() * 0.032) * lava, 0.006, 0.065);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.085);
    g.gain.linearRampToValueAtTime(0, t + 0.095);
    const nodes = [o, lp, g];
    let tail = g;
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = sp.pan;
      g.connect(p);
      tail = p;
      nodes.push(p);
    }
    o.connect(lp);
    lp.connect(g);
    tail.connect(room);
    o.start(t);
    o.stop(t + 0.14);
    o.onended = () => {
      for (const n of nodes) { try { n.disconnect(); } catch {} }
    };
  };

  let nextDrip = (ctx.currentTime || 0) + 4;
  let nextLavaPop = (ctx.currentTime || 0) + 2.5;
  let wasSliding = false, ridePitch = 1, rideTone = 1;
  let prevSlideSpeed = 0, prevSlideAt = 0;

  function set(s) {
    if (disposed || !s || typeof s !== 'object') return;
    want = s;

    const rawSpeed = Math.max(0, Number(s.slide) || 0);
    const sliding = rawSpeed > 0.02;
    const sp = clamp(rawSpeed / 14);
    const spHi = clamp(rawSpeed / 14, 0, 1.30);
    const now = ctx.currentTime || 0;
    const dtSlide = Math.max(0.05, now - prevSlideAt);
    const slideAccel = sliding && wasSliding ? clamp((rawSpeed - prevSlideSpeed) / dtSlide, -18, 18) : 0;
    prevSlideSpeed = rawSpeed;
    prevSlideAt = now;
    // Doppler speed/acceleration modulation: pitch lifts smoothly when accelerating down drops
    const doppler = clamp(slideAccel * 0.011 + (spHi - 0.5) * 0.05, -0.14, 0.18);
    const slideBank = clamp(Number(s.slideBank ?? s.turnRate ?? 0), -1, 1);

    if (sliding && !wasSliding) {
      ridePitch = 0.96 + Math.random() * 0.08;
      rideTone = 0.93 + Math.random() * 0.14;
    }
    wasSliding = sliding;

    const w = clamp(s.wind);
    const open = s.open !== undefined
      ? clamp(toNum(s.open))
      : s.slideOpen !== undefined
        ? clamp(toNum(s.slideOpen))
        : s.closed !== undefined
          ? 1 - clamp(toNum(s.closed))
          : s.pipe !== undefined
            ? 1 - clamp(toNum(s.pipe))
            : w;
    const closed = 1 - open;

    const wet = clamp(s.water);
    const big = clamp(s.big);
    const lit = clamp(s.lit);
    const dark = clamp(s.dark);
    const ice = clamp(s.ice);
    const works = clamp(s.works);
    const lava = clamp(s.lava);
    const fall = clamp(s.fall);
    const boss = clamp(s.boss);
    const nightmare = clamp(toNum(s.nightmare));
    const submerged = clamp(toNum(s.submerged));

    // Underwater muffle filter + warm sub pressure
    const maxCut = Math.min(18000, (ctx.sampleRate || 44100) * 0.44);
    const targetUwCut = maxCut * Math.pow(320 / maxCut, submerged);
    uwCut = glide(uwLP.frequency, uwCut, targetUwCut, 0.11, 12);
    uwQ = glide(uwLP.Q, uwQ, 0.707 + submerged * 1.1, 0.11, 0.02);
    to('underwater', submerged * 0.42, 0.14);

    const darkness = clamp(Math.max((dark - 0.35) / 0.65, nightmare * 0.65)) * (1 - lit * 0.85) * (1 - 0.85 * w);
    const quiet = sliding ? 1 - 0.78 * Math.min(1, 0.25 + sp * 0.95) : 1;

    // 1) Hydro-tube slide rig with Doppler speed/acceleration modulation & banking stereo pan
    if (slideRig) {
      if (sliding) {
        const rate = clamp((0.68 + 0.68 * spHi) * ridePitch * (1 + doppler), 0.5, 2.2);
        const cut = clamp((340 + 1900 * Math.pow(sp, 1.15)) * (0.84 + 0.16 * open) * (1 + 0.14 * ice) * (1 + doppler * 0.55), 260, 3200);
        const wGain = (0.05 + 0.44 * Math.pow(sp, 0.82)) * (1 - 0.12 * ice);
        const pGain = (0.06 + 0.36 * Math.pow(sp, 0.90)) * closed * (1 - 0.25 * ice);
        const f1 = clamp((150 + 54 * sp) * rideTone * (1 + doppler * 0.65), 110, 380);
        const f2 = clamp((315 + 118 * sp) * rideTone * (1 + doppler * 0.65), 220, 740);

        slideRig.rate = glide(slideRig.s.playbackRate, slideRig.rate, rate, 0.12, 0.005);
        slideRig.cut = glide(slideRig.lp.frequency, slideRig.cut, cut, 0.12, 6);
        slideRig.wv = glide(slideRig.wg.gain, slideRig.wv, wGain, 0.14, 0.002);
        slideRig.f1 = glide(slideRig.p1.frequency, slideRig.f1, f1, 0.13, 2);
        slideRig.f2 = glide(slideRig.p2.frequency, slideRig.f2, f2, 0.13, 4);
        slideRig.pv = glide(slideRig.pg.gain, slideRig.pv, pGain, 0.15, 0.002);
        if (slideRig.panNode) {
          slideRig.pan = glide(slideRig.panNode.pan, slideRig.pan, slideBank * 0.45, 0.14, 0.01);
        }
      } else {
        slideRig.wv = glide(slideRig.wg.gain, slideRig.wv, 0, 0.17, 0.001);
        slideRig.pv = glide(slideRig.pg.gain, slideRig.pv, 0, 0.15, 0.001);
        if (slideRig.panNode) {
          slideRig.pan = glide(slideRig.panNode.pan, slideRig.pan, 0, 0.20, 0.01);
        }
      }
    }
    if (slideWind) {
      if (sliding && open > 0.01) {
        const wf = clamp((190 + 780 * Math.pow(sp, 1.15)) * (0.95 + 0.1 * rideTone), 160, 1450);
        const wg = (0.03 + 0.48 * Math.pow(sp, 1.35)) * open;
        slideWind.f = glide(slideWind.bp.frequency, slideWind.f, wf, 0.15, 5);
        slideWind.v = glide(slideWind.g.gain, slideWind.v, wg, 0.15, 0.002);
      } else {
        slideWind.v = glide(slideWind.g.gain, slideWind.v, 0, 0.16, 0.001);
      }
    }

    // 2) Lit rooms: air + ballast hum + serene liminal Dream harmonic bed
    const airLevel = (0.26 + 0.10 * big) * (0.16 + 0.84 * lit) * quiet * (1 - 0.85 * w);
    to('air', airLevel, darkness > 0.5 ? 1.6 : 2.0);
    if (airLP) {
      const targetCut = 280 + 1180 * lit * (1 - nightmare * 0.35);
      airCut = glide(airLP.frequency, airCut, targetCut, 1.4, 8);
    }

    const humLevel = 0.014 * Math.pow(lit, 0.85) * quiet * (1 - 0.85 * w) * (1 - 0.35 * ice);
    to('hum', humLevel, lit < 0.05 ? 0.45 : 1.0);

    // Dream liminal harmonic bed: subtle warm reverberant glow in bright poolrooms/caverns; vanishes in Nightmare/boss
    const dreamLevel = 0.078 * lit * (0.45 + 0.55 * Math.max(wet, big)) * (1 - darkness) * (1 - nightmare * 0.92) * (1 - boss) * quiet;
    to('dream', dreamLevel, 2.4);

    // Dark / Nightmare sub-floor pressure
    const pressLevel = (0.055 * darkness + 0.042 * nightmare) * (0.72 + 0.28 * big) * quiet;
    to('pressure', clamp(pressLevel, 0, 0.14), 2.0);

    // 3) Pool water, outfall, lava, boiling steam hiss, outdoor wind, works machinery
    const steamBoost = clamp(Math.max(clamp(s.steam), lava * (0.55 + wet * 0.45)));
    to('lap', 0.32 * Math.pow(wet, 0.85) * (1 - 0.18 * darkness) * (1 - submerged * 0.65) * quiet, 1.4);
    to('fall', 0.19 * fall * quiet, 0.65);
    to('melt', 0.48 * lava * quiet, 1.8);
    to('steam', 0.24 * steamBoost * (1 - submerged * 0.75) * quiet, 1.2);
    to('wind', 0.62 * w * (sliding ? 0.55 : 1), 1.4);
    to('works', 0.44 * works * (1 - 0.55 * darkness) * quiet, 2.2);

    // 4) Occasional distant sounds in deep dark / Nightmare spaces
    const deep = Math.max(dark, nightmare * 0.8) * (0.35 + 0.65 * big);
    if (deep > 0.35 && !sliding && !boss && now > hour) {
      hour = now + (22 + Math.random() * 44) / (0.5 + deep * 0.75 + nightmare * 0.35);
      distant(s);
    }

    // 5) Echoing pool drips into room reverb (muted when submerged or sliding)
    if (wet > 0.08 && !sliding && submerged < 0.5 && now > nextDrip) {
      nextDrip = now + (4.2 + Math.random() * 13) / (0.4 + 0.6 * wet);
      drip(wet, s);
    }

    // 6) Boiling lava magma bubbles & thermal hiss pops
    if (lava > 0.18 && !sliding && submerged < 0.5 && now > nextLavaPop) {
      nextLavaPop = now + (1.4 + Math.random() * 3.8) / (0.45 + 0.55 * lava);
      lavaPop(lava, s);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const s of ownedSources) {
      try { s.stop(); } catch {}
    }
    for (const n of ownedNodes) {
      try { n.disconnect(); } catch {}
    }
    ownedSources.length = 0;
    ownedNodes.length = 0;
  }

  return { set, dispose };
}

export default createGameAmbience;
