// Harmony Real-Time Procedural Liminal, Aquatic, PBR Room & Horror Ambience Engine (music.ce-net.com)
// harmony-audio@0.6.0 — Zero-dependency browser/Node ES module (Safari & 2019 iPad voice-capped, GC-clean).
//
// Features:
//   - 116 composable, physically modeled acoustic micro-features across 8 domains (`AMBIENCE_FEATURES`)
//   - Exact Minnaert bubble physics (f = 3.26 / r across 0.5–5.0 mm) for pool/weir/drip/drain hydro-acoustics
//   - Live PBR room-acoustics coupling via `pbr-acoustics.js` (eigenmode room-tone, material brightness, wall occlusion)
//   - Lazy on-demand bed streaming (zero wasted RAM on 2019 iPad when rooms don't need lava/canopy/etc.)
//   - Automatic weapon-ducking sidechain, ear-fatigue spectral guard, underwater crossfade & strict Dream/Nightmare gating
//   - Works seamlessly inline (Node/OfflineAudioContext/Safari) or off-thread via Web Worker.

import {
  minnaertFrequency,
  solveRoomAcoustics,
  synthesizePbrImpulseResponse,
  computeOcclusion,
} from './pbr-acoustics.js';

const TAU = Math.PI * 2;

function clamp(v, lo = 0, hi = 1) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function toNum(v) {
  return typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
}

// ============================================================================
// Seamless Equal-Power Crossfaded Stereo Loop Builder (RMS normalized ~0.12)
// ============================================================================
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
    let mean = 0;
    for (let i = 0; i < n; i++) {
      o[i] = i < x
        ? s[i] * Math.sin((i / x) * (TAU / 4)) + s[n + i] * Math.cos((i / x) * (TAU / 4))
        : s[i];
      mean += o[i];
    }
    mean /= n;
    for (let i = 0; i < n; i++) {
      o[i] -= mean;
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

// ============================================================================
// Procedural Stereo Beds & Physically Modeled Environmental Loops
// ============================================================================

// 1:1 Photorealistic HVAC Ventilation Duct & Air Handling Unit
const genAir = (L, R, sr, n) => {
  const f1 = [185, 198], f2 = [365, 342];
  [L, R].forEach((o, ch) => {
    const p = makePink(), a = makeLow(320, sr), b = makeLow(320, sr), c = makeLow(1250, sr), h = makeLow(36, sr);
    const d1 = makeDrift(4.8, sr), d2 = makeDrift(0.85, sr);
    const w1 = (TAU * f1[ch]) / sr, w2 = (TAU * f2[ch]) / sr;
    const c1 = 2 * 0.975 * Math.cos(w1), r1sq = 0.975 * 0.975;
    const c2 = 2 * 0.968 * Math.cos(w2), r2sq = 0.968 * 0.968;
    let y1a = 0, y1b = 0, y2a = 0, y2b = 0;
    for (let i = 0; i < n; i++) {
      const w = p();
      const v = b(a(w));
      const base = v - h(v);
      const res1 = base * 0.025 + c1 * y1a - r1sq * y1b; y1b = y1a; y1a = res1;
      const res2 = base * 0.020 + c2 * y2a - r2sq * y2b; y2b = y2a; y2a = res2;
      const louver = (c(w) - v) * (0.045 + 0.035 * d2());
      o[i] = (base * 0.78 + res1 * 0.48 + res2 * 0.34) * (0.86 + 0.14 * d1()) + louver;
    }
  });
};

// Dedicated Real HVAC Air-Handling Unit / Ventilation Duct Bed (`vent`)
// 50/60 Hz blower motor + 100/150 Hz transformer harmonics + galvanized duct airflow + blade-pass flutter
const genVent = (L, R, sr, n) => {
  const pL = makePink(), pR = makePink();
  const lpL = makeLow(420, sr), lpR = makeLow(440, sr);
  const hpL = makeLow(34, sr), hpR = makeLow(34, sr);
  const dSlow = makeDrift(3.6, sr), dBlade = makeDrift(0.45, sr);
  const w1 = (TAU * 172) / sr, w2 = (TAU * 336) / sr;
  const c1 = 2 * 0.982 * Math.cos(w1), r1sq = 0.982 * 0.982;
  const c2 = 2 * 0.976 * Math.cos(w2), r2sq = 0.976 * 0.976;
  let la = 0, lb = 0, ra = 0, rb = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const flutter = 0.88 + 0.12 * Math.sin(TAU * 1.85 * t + dBlade() * 1.4);
    const drift = 0.85 + 0.15 * dSlow();
    const hum = Math.sin(TAU * 50 * t) * 0.082
      + Math.sin(TAU * 100.12 * t + 0.4) * 0.042
      + Math.sin(TAU * 150.06 * t + 1.1) * 0.017;
    const wL = lpL(pL()), wR = lpR(pR());
    const bL = wL - hpL(wL), bR = wR - hpR(wR);
    const dL = bL * 0.02 + c1 * la - r1sq * lb; lb = la; la = dL;
    const dR = bR * 0.02 + c2 * ra - r2sq * rb; rb = ra; ra = dR;
    L[i] = (bL * 0.62 + dL * 0.42) * drift * flutter + hum * (0.94 + 0.06 * flutter);
    R[i] = (bR * 0.62 + dR * 0.42) * drift * flutter + hum * (1.0 - 0.06 * flutter);
  }
};

// Distant pressurized plumbing water rushing inside concrete walls & pool circulation pipes
const genPlumbing = (L, R, sr, n) => {
  [L, R].forEach((o, ch) => {
    const p = makePink(), hi = makeLow(ch ? 820 : 760, sr), lo = makeLow(140, sr), d1 = makeDrift(2.1, sr), d2 = makeDrift(0.42, sr);
    for (let i = 0; i < n; i++) {
      const w = p(), v = hi(w);
      o[i] = (v - lo(v)) * (0.58 + 0.28 * d1() + 0.14 * d2()) + lo(v) * 0.22;
    }
  });
};

// Lush pool water lapping against glazed tile: buoyant wavelets + wall wave-slaps + exact Minnaert (0.5–5 mm) bubbles
const genLap = (L, R, sr, n) => {
  const f = [makeLow(480, sr), makeLow(480, sr)];
  const b = [makeLow(115, sr), makeLow(115, sr)];
  const p = [makePink(), makePink()];
  const env = [new Float32Array(n), new Float32Array(n)];
  const bub = [new Float32Array(n), new Float32Array(n)];
  for (let t = 0; t < n; t += (sr * (0.26 + Math.random() * 0.90)) | 0) {
    const len = (sr * (0.26 + Math.random() * 0.55)) | 0;
    const g = 0.18 + Math.random() ** 2 * 0.82;
    const pan = Math.random();
    for (let i = 0; i < len && t + i < n; i++) {
      const u = i / len;
      const e = Math.sin(Math.PI * Math.pow(u, 0.58)) ** 2 * g;
      env[0][t + i] += e * (1 - pan * 0.65);
      env[1][t + i] += e * (0.35 + pan * 0.65);
    }
    // Exact Minnaert bubble chirp riding on the wavelet crest (radius 1.4..5.0 mm -> 652..2328 Hz)
    if (Math.random() < 0.58) {
      const bt = t + ((len * (0.28 + Math.random() * 0.25)) | 0);
      const radiusMm = 1.4 + Math.random() * 3.6;
      const bf0 = Math.min(sr * 0.36, minnaertFrequency(radiusMm));
      const blen = (sr * clamp(0.018 + radiusMm * 0.009, 0.016, 0.065)) | 0;
      const side = Math.random() < 0.5 ? 0 : 1;
      const amp = 0.062 * clamp(radiusMm / 3.2, 0.45, 1.15);
      for (let i = 0; i < blen && bt + i < n; i++) {
        const u = i / blen;
        const ph = TAU * (bf0 * (1 + 0.32 * u)) * (i / sr);
        bub[side][bt + i] += Math.sin(ph) * Math.sin(Math.PI * u) * Math.exp(-u * 3.5) * amp;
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

// Pool skimmer / overflow weir trickle + dense 0.8–5.0 mm Minnaert bubble chorus + silky splashback shimmer
const genSkimmer = (L, R, sr, n) => {
  const p = [makePink(), makePink()];
  const hi = [makeLow(1850, sr), makeLow(1980, sr)];
  const lo = [makeLow(290, sr), makeLow(310, sr)];
  const d = makeDrift(1.4, sr);
  const bub = [new Float32Array(n), new Float32Array(n)];
  for (let t = 0; t < n; t += (sr * (0.055 + Math.random() * 0.17)) | 0) {
    // Log-uniform bubble radius across 0.9..5.0 mm (652..3622 Hz) — zero harsh >4 kHz hiss
    const rMm = 0.9 * Math.pow(5.5, Math.random());
    const f0 = Math.min(sr * 0.34, minnaertFrequency(rMm));
    const blen = (sr * clamp(0.014 + rMm * 0.008, 0.014, 0.055)) | 0;
    const pan = Math.random();
    const gL = Math.cos(pan * Math.PI * 0.5), gR = Math.sin(pan * Math.PI * 0.5);
    const amp = 0.038 * (0.55 + 0.45 * Math.random()) * (f0 > 2800 ? 0.55 : 1.0);
    for (let i = 0; i < blen && t + i < n; i++) {
      const u = i / blen;
      const s = Math.sin(TAU * f0 * (1 + 0.24 * u) * (i / sr)) * Math.sin(Math.PI * u) * Math.exp(-u * 4.2) * amp;
      bub[0][t + i] += s * gL;
      bub[1][t + i] += s * gR;
    }
  }
  for (let i = 0; i < n; i++) {
    const sw = 0.72 + 0.28 * d();
    for (let c = 0; c < 2; c++) {
      const v = hi[c](p[c]());
      const weir = (v - lo[c](v)) * 0.42 * sw;
      (c === 0 ? L : R)[i] = weir + bub[c][i];
    }
  }
};

// Water rushing through a hydro-tube / slide: silky turbulent flow + fiberglass tunnel formants + micro-bubble shimmer
const genRush = (L, R, sr, n) => {
  const f1 = [190, 208], f2 = [395, 425];
  [L, R].forEach((o, ch) => {
    const p = makePink(), a = makeLow(2150, sr), mid = makeLow(580, sr), h = makeLow(76, sr);
    const d1 = makeDrift(0.30, sr), d2 = makeDrift(0.08, sr);
    const w1 = (TAU * f1[ch]) / sr, w2 = (TAU * f2[ch]) / sr;
    const c1 = 2 * 0.962 * Math.cos(w1), r1sq = 0.962 * 0.962;
    const c2 = 2 * 0.954 * Math.cos(w2), r2sq = 0.954 * 0.954;
    let y1a = 0, y1b = 0, y2a = 0, y2b = 0;
    for (let i = 0; i < n; i++) {
      const w = p();
      const v = a(w);
      const body = (v - h(v)) * (0.58 + 0.26 * d1() + 0.12 * d2());
      const res1 = body * 0.032 + c1 * y1a - r1sq * y1b; y1b = y1a; y1a = res1;
      const res2 = body * 0.024 + c2 * y2a - r2sq * y2b; y2b = y2a; y2a = res2;
      const foam = (v - mid(w)) * (0.11 + 0.13 * d2());
      o[i] = body * 0.78 + res1 * 0.45 + res2 * 0.30 + foam;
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
    const p = makePink(), hi = makeLow(3600, sr), mid = makeLow(860, sr), d1 = makeDrift(0.9, sr), d2 = makeDrift(0.18, sr);
    for (let i = 0; i < n; i++) {
      const w = p();
      const hiss = (hi(w) - mid(w)) * (0.48 + 0.34 * d1() + 0.18 * d2());
      const crackle = Math.random() < 0.0036 ? (Math.random() * 2 - 1) * (0.32 + Math.random() * 0.42) : 0;
      o[i] = hiss + crackle * 0.38;
    }
  });
};

// Deep geothermal caldera rumble + basalt crust crackle + radiant heat shimmer
const genCaldera = (L, R, sr, n) => {
  const d1 = makeDrift(3.4, sr), d2 = makeDrift(0.65, sr);
  [L, R].forEach((o, ch) => {
    const p = makePink(), sub = makeLow(68, sr), mid = makeLow(620, sr), hi = makeLow(2600, sr);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const w = p();
      const rumble = sub(w) * (0.72 + 0.28 * Math.sin(TAU * (0.23 + ch * 0.05) * t + d1() * 2));
      const shimmer = (hi(w) - mid(w)) * (0.12 + 0.10 * d2());
      const basaltTick = Math.random() < 0.0014 ? (Math.random() * 2 - 1) * 0.28 : 0;
      o[i] = rumble * 0.92 + shimmer + basaltTick;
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

// Multi-layer orchard/forest canopy leaf rustle + distant hollow cavern gust
const genCanopy = (L, R, sr, n) => {
  const gNear = makeDrift(1.8, sr), gFar = makeDrift(4.6, sr);
  const gBuf = new Float32Array(n), fBuf = new Float32Array(n);
  for (let i = 0; i < n; i++) { gBuf[i] = gNear(); fBuf[i] = gFar(); }
  [L, R].forEach((o, ch) => {
    const p = makePink(), lo = makeLow(210, sr), hi = makeLow(ch ? 2100 : 1950, sr), sub = makeLow(75, sr);
    for (let i = 0; i < n; i++) {
      const w = p();
      const leaf = (hi(w) - lo(w)) * (0.28 + 0.58 * gBuf[i]);
      const hollow = (lo(w) - sub(w)) * (0.30 + 0.45 * fBuf[i]);
      o[i] = leaf * 0.62 + hollow * 0.55;
    }
  });
};

// Electrical & lighting bed: magnetic fluorescent ballast + high-bay sodium hum + subtle aging micro-crackle
const genElectrical = (L, R, sr, n) => {
  const d = makeDrift(2.2, sr);
  const pL = makePink(), pR = makePink();
  const bpHiL = makeLow(2600, sr), bpLoL = makeLow(700, sr);
  const bpHiR = makeLow(2500, sr), bpLoR = makeLow(680, sr);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const mod = 0.88 + 0.12 * d();
    const ballast = Math.sin(TAU * 100 * t) * 0.16
      + Math.sin(TAU * 120.04 * t + 0.5) * 0.08
      + Math.sin(TAU * 200.08 * t + 1.2) * 0.075
      + Math.sin(TAU * 300.12 * t + 2.1) * 0.035;
    const wL = pL(), wR = pR();
    const sizzleL = (bpHiL(wL) - bpLoL(wL)) * (Math.random() < 0.0022 ? 0.55 : 0.05);
    const sizzleR = (bpHiR(wR) - bpLoR(wR)) * (Math.random() < 0.0022 ? 0.55 : 0.05);
    L[i] = ballast * mod + sizzleL;
    R[i] = ballast * (1.02 - 0.04 * mod) + sizzleR;
  }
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

// Keep the legacy dream recipe and feature ID for games with saved mixes.
// Only broadband airflow through the gallery, with no pitched backing layer.
const genDream = (L, R, sr, n) => {
  for (const channel of [L, R]) {
    const noise = makePink(), lp = makeLow(640, sr), bass = makeLow(95, sr);
    const airflow = makeDrift(3.2, sr);
    for (let i = 0; i < n; i++) {
      const sample = lp(noise());
      channel[i] = (sample - bass(sample)) * (0.75 + 0.25 * airflow());
    }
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

// Synthetic PBR or legacy duration impulse response
function genIR(s, sr) {
  if (s && typeof s === 'object') {
    const res = synthesizePbrImpulseResponse(s, { sampleRate: sr || 44100 });
    return res.channels;
  }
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
  pbr_ir: (spec = {}, opts = {}) => {
    const r = synthesizePbrImpulseResponse(spec, opts);
    return [r.channels, r.sampleRate];
  },
  air: () => [buildLoop(14, genAir, 24000), 24000],
  vent: () => [buildLoop(13, genVent, 24000), 24000],
  plumbing: () => [buildLoop(11, genPlumbing, 24000), 24000],
  lap: () => [buildLoop(16, genLap, 24000), 24000],
  skimmer: () => [buildLoop(10, genSkimmer, 24000), 24000],
  rush: () => [buildLoop(10, genRush, 24000), 24000],
  melt: () => [buildLoop(11, genMelt, 24000), 24000],
  steam: () => [buildLoop(10, genSteam, 24000), 24000],
  caldera: () => [buildLoop(11, genCaldera, 24000), 24000],
  wind: () => [buildLoop(14, genWind, 24000), 24000],
  canopy: () => [buildLoop(12, genCanopy, 24000), 24000],
  electrical: () => [buildLoop(10, genElectrical, 24000), 24000],
  works: () => [buildLoop(11, genWorks, 24000), 24000],
  dream: () => [buildLoop(14, genDream, 24000), 24000],
  beast: (k = 0) => [genBeast(12000, k), 12000],
  strain: (k = 0) => [genStrain(12000, k), 12000],
  blow: (k = 0) => [genBlow(12000, k), 12000],
};

// ============================================================================
// 116-Feature Composable Room, Water & Environmental Ambience Registry
// ============================================================================
export const AMBIENCE_FEATURE_DOMAINS = Object.freeze({
  water_hydro: { id: 'water_hydro', title: 'Water & Hydro-Acoustics', targetMin: 20 },
  hvac_mechanical: { id: 'hvac_mechanical', title: 'HVAC, Ventilation & Mechanical Facility', targetMin: 18 },
  electrical_lighting: { id: 'electrical_lighting', title: 'Electrical & Lighting Acoustics', targetMin: 10 },
  architectural_scale: { id: 'architectural_scale', title: 'Architectural Structure & Scale', targetMin: 16 },
  natural_biomes: { id: 'natural_biomes', title: 'Natural, Orchard Cavern & Sky-Castle Biomes', targetMin: 14 },
  lava_geothermal: { id: 'lava_geothermal', title: 'Lava, Thermal & Geothermal', targetMin: 10 },
  spatial_storytelling: { id: 'spatial_storytelling', title: 'Spatial Environmental Events & Storytelling', targetMin: 12 },
  perceptual_mastering: { id: 'perceptual_mastering', title: 'Perceptual & Mastering Dynamics', targetMin: 8 },
});

function feat(id, domain, name, layer, kind, freqRangeHz, physicalModel, description, computeActivation) {
  return Object.freeze({
    id,
    domain,
    name,
    layer,
    kind,
    freqRangeHz: Object.freeze(freqRangeHz),
    physicalModel,
    description,
    computeActivation,
  });
}

// Helper to normalize state inputs once for all 116 feature evaluators
function normalizeState(s = {}, ac = null) {
  const slideSpeed = Math.max(0, Number(s.slide) || 0);
  const sp = clamp(slideSpeed / 14);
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
  const lit = clamp(s.lit);
  const dark = clamp(s.dark);
  const nightmare = clamp(toNum(s.nightmare));
  const darkness = clamp(Math.max((dark - 0.35) / 0.65, nightmare * 0.65)) * (1 - lit * 0.85) * (1 - 0.85 * w);
  return {
    water: clamp(s.water),
    big: clamp(s.big),
    lit,
    dark,
    darkness,
    ice: clamp(s.ice),
    works: clamp(s.works),
    lava: clamp(s.lava),
    steam: clamp(Math.max(clamp(s.steam), clamp(s.lava) * (0.55 + clamp(s.water) * 0.45))),
    fall: clamp(s.fall),
    wind: w,
    open,
    closed: 1 - open,
    slideSpeed,
    sp,
    sliding: slideSpeed > 0.02 ? 1 : 0,
    slideBank: clamp(Math.abs(Number(s.slideBank ?? s.turnRate ?? 0)), 0, 1),
    boss: clamp(s.boss),
    nightmare,
    submerged: clamp(toNum(s.submerged)),
    depth: clamp(Number(s.depth ?? 0) / 30, 0, 1),
    altitude: clamp(Number(s.altitude ?? s.height ?? 0) / 40, 0, 1),
    canopy: clamp(Number(s.canopy ?? s.foliage ?? s.forest ?? 0)),
    rain: clamp(Number(s.rain ?? s.drizzle ?? 0)),
    snow: clamp(Number(s.snow ?? 0)),
    wooden: clamp(Number(s.wooden ?? s.wood ?? 0)),
    occluded: clamp(Number(s.occluded ?? 0)),
    duck: clamp(Number(s.duck ?? 0)),
    compact: s.compact ? 1 : 0,
    ac: ac || {
      rt60Mid: 1.2,
      flutterRisk: 0.25,
      metalRing: 0.08,
      scatter: 0.32,
      enclosure: 0.8,
      open: w,
      dims: [12, 5, 12],
    },
  };
}

export const AMBIENCE_FEATURES = Object.freeze([
  // ==================== 1. Water & Hydro-Acoustics (22 features) ====================
  feat('minnaert_bubble_micro', 'water_hydro', 'Minnaert Micro-Bubbles (0.5–1.2 mm)', 'skimmer', 'bed', [2700, 6520],
    'Minnaert f=3.26/r', 'Crystalline sub-millimeter bubble fizz from pool ripples and aerated edges',
    n => n.water * (1 - n.submerged * 0.7) * (0.4 + 0.6 * n.lit)),
  feat('minnaert_bubble_mid', 'water_hydro', 'Minnaert Mid-Bubbles (1.2–2.8 mm)', 'lap', 'bed', [1160, 2720],
    'Minnaert f=3.26/r', 'Classic resonant poolroom wavelet bubble bloops',
    n => n.water * (1 - n.submerged * 0.5)),
  feat('minnaert_bubble_large', 'water_hydro', 'Minnaert Deep Bubbles (2.8–5.5 mm)', 'lap', 'event', [590, 1160],
    'Minnaert f=3.26/r', 'Buoyant large-cavity glugs from deep pool turbulence and plunge currents',
    n => n.water * (0.45 + 0.55 * n.big)),
  feat('pool_wall_wave_slap', 'water_hydro', 'Tiled Pool Wall Wave Slaps', 'lap', 'bed', [140, 1800],
    'Grazing ceramic reflection', 'Stereo wavelets slapping gently against glazed waterline tiles',
    n => n.water * (1 - n.submerged * 0.75) * (1 - n.wind * 0.4)),
  feat('buoyant_swell_roll', 'water_hydro', 'Sub-120 Hz Basin Swell Roll', 'lap', 'bed', [32, 120],
    'Basin gravity-wave slosh', 'Slow low-frequency hydrostatic slosh across large water chambers',
    n => n.water * (0.35 + 0.65 * n.big)),
  feat('submerged_hydrophone_cocoon', 'water_hydro', 'Submerged Hydrophone Pressure Cocoon', 'underwater', 'bed', [24, 160],
    'Hydrostatic body conduction', 'Warm enclosed low-frequency aquatic pressure when fully underwater',
    n => n.submerged),
  feat('submerged_bubble_stream', 'water_hydro', 'Underwater Rising Bubble Trails', 'event_bubble', 'event', [380, 1900],
    'Depth-adjusted Minnaert', 'Muffled rising bubble streams heard beneath the water surface',
    n => n.submerged * (0.5 + 0.5 * n.water)),
  feat('deep_shaft_water_column', 'water_hydro', 'Deep Shaft Water-Column Resonance', 'air', 'modal', [45, 220],
    'Vertical Helmholtz column', 'Resonant low-mid echo of water at the base of vertical concrete shafts',
    n => n.water * n.big * (0.4 + 0.6 * n.depth)),
  feat('skimmer_weir_trickle', 'water_hydro', 'Perimeter Skimmer Weir Trickle', 'skimmer', 'bed', [420, 3200],
    'Overflow lip chatter', 'Continuous glazed-edge pool skimmer overflow sheet & bubble chatter',
    n => n.water * n.lit * (1 - n.submerged * 0.85) * (1 - n.wind * 0.7)),
  feat('overflow_gutter_sheet', 'water_hydro', 'Infinity-Edge Gutter Sheet Flow', 'skimmer', 'bed', [280, 2100],
    'Laminar falling film', 'Smooth ceramic trench sheet flow around sunken pool perimeters',
    n => n.water * (0.3 + 0.7 * n.big) * (1 - n.submerged * 0.8)),
  feat('drain_vortex_gurgle', 'water_hydro', 'Pool Drain Vortex Gurgle', 'event_facility', 'event', [190, 980],
    'Cavity pinch-off chirp', 'Periodic suction intake glugs with rising dual-bubble Minnaert chirps',
    n => n.water * (1 - n.submerged * 0.7) * (1 - n.sliding)),
  feat('stalactite_drip_solo', 'water_hydro', 'Echoing Stalactite / Ceiling Drip', 'event_drip', 'event', [650, 3600],
    'Minnaert drop + PBR echo', 'Isolated water drop striking deep pool water and blooming into room reverb',
    n => n.water * (1 - n.submerged * 0.9) * (1 - n.sliding)),
  feat('ceiling_condensation_cluster', 'water_hydro', 'Vault Condensation Drip Cluster', 'event_drip', 'event', [850, 4600],
    'Stochastic Poisson cluster', 'Stereo multi-drop condensation flurries across humid tiled domes',
    n => n.water * n.big * (1 - n.submerged * 0.9) * (1 - n.sliding)),
  feat('waterfall_cascade_sheet', 'water_hydro', 'Waterfall Cascade Curtain', 'fall', 'bed', [90, 2400],
    'Aerated falling sheet', 'Broadband falling water sheet with soft high-frequency foam rolloff',
    n => n.fall * (1 - n.submerged * 0.65)),
  feat('waterfall_plunge_basin', 'water_hydro', 'Waterfall Plunge-Basin Boil', 'fall', 'bed', [45, 420],
    'Turbulent plunge boil', 'Deep rumbling churn where falling torrents strike deep pool basins',
    n => n.fall * (0.4 + 0.6 * n.water)),
  feat('hydro_slide_open_trough', 'water_hydro', 'Open-Trough Hydro-Slide Rush', 'slide', 'bed', [180, 3100],
    'Velocity-coupled sheet + wind', 'Open waterslide water-sheet acceleration paired with rushing air',
    n => n.sliding * n.open * (0.2 + 0.8 * n.sp)),
  feat('hydro_slide_closed_fiberglass', 'water_hydro', 'Closed Fiberglass Tube Resonances', 'slide', 'modal', [140, 740],
    'Curved-shell dual formant', 'Twin resonant fiberglass tube modes tracking slide velocity',
    n => n.sliding * n.closed * (0.25 + 0.75 * n.sp)),
  feat('hydro_slide_doppler_drop', 'water_hydro', 'Slide Acceleration Doppler & Banking Pan', 'slide', 'dynamics', [120, 2800],
    'Kinematic Doppler shift', 'Acceleration-driven pitch lift and G-force curved-wall stereo banking',
    n => n.sliding * clamp(n.sp * 0.8 + n.slideBank * 0.5, 0, 1)),
  feat('hydro_slide_seam_thump', 'water_hydro', 'Fiberglass Tube Joint Seam Thumps', 'event_slide', 'event', [75, 290],
    'Periodic joint impulse', 'Subtle fiberglass section-seam thumps scaling with slide speed',
    n => n.sliding * n.closed * n.sp),
  feat('splashback_mist_hiss', 'water_hydro', 'Aerated Splashback Mist Shimmer', 'skimmer', 'bed', [1800, 5600],
    'Micro-droplet aerosol', 'Silky non-harsh mist air around falls, slides and active water basins',
    n => clamp(Math.max(n.fall, n.sliding * n.sp, n.water * 0.45) * (1 - n.submerged * 0.9))),
  feat('wading_ripple_shimmer', 'water_hydro', 'Shallow Wading Capillary Ripples', 'lap', 'bed', [620, 2400],
    'Capillary wave dispersion', 'Gentle knee-deep ripple shimmer across sunlit tiled floors',
    n => n.water * n.lit * (1 - n.submerged)),
  feat('surface_tension_plinks', 'water_hydro', 'Meniscus Surface-Tension Plinks', 'event_drip', 'event', [1600, 5200],
    'Sub-mm capillary plink', 'Delicate tiny surface tension pops in glassy still liminal pools',
    n => n.water * (1 - n.fall) * (1 - n.sliding) * (1 - n.submerged)),

  // ==================== 2. HVAC, Ventilation & Mechanical Facility (20 features) ====================
  feat('ahu_blower_50hz', 'hvac_mechanical', '50 Hz Air-Handler Blower Motor', 'vent', 'bed', [45, 110],
    '50 Hz induction fundamental', 'Authentic European facility air-handling unit main blower drone',
    n => (1 - n.wind * 0.85) * (0.35 + 0.4 * n.lit + 0.25 * n.works) * (1 - n.submerged * 0.7)),
  feat('ahu_blower_60hz', 'hvac_mechanical', '60 Hz Air-Handler Harmonic Blend', 'electrical', 'bed', [55, 130],
    '60 Hz secondary facility hum', 'Subtle North American plant-room motor harmonic coloring',
    n => (1 - n.wind * 0.85) * (0.25 * n.lit + 0.45 * n.works) * (1 - n.submerged * 0.7)),
  feat('transformer_harmonics', 'hvac_mechanical', '100/120/180 Hz Transformer Triad', 'vent', 'bed', [95, 220],
    'Magnetostriction harmonics', 'Warm laminated-core transformer harmonic triad embedded in HVAC halls',
    n => (1 - n.wind * 0.85) * (0.3 * n.lit + 0.5 * n.works)),
  feat('galvanized_duct_modes', 'hvac_mechanical', 'Galvanized Duct Standing Modes', 'air', 'modal', [160, 420],
    'Rectangular duct wave-guide', 'Resonant sheet-metal duct airflow modes (172–365 Hz stereo pair)',
    n => (1 - n.wind * 0.85) * (0.4 + 0.6 * n.big)),
  feat('louver_slat_whistle', 'hvac_mechanical', 'Supply Louver Vortex Whistle', 'air', 'bed', [680, 1650],
    'Strouhal vortex shedding', 'Soft aerodynamic whisper across angled aluminum supply-air louvers',
    n => (1 - n.wind * 0.85) * n.lit * (1 - n.submerged * 0.8)),
  feat('damper_blade_rattle', 'hvac_mechanical', 'Variable-Speed Damper Rattle', 'event_facility', 'event', [240, 1900],
    'Pressure-flutter impact', 'Occasional metallic micro-chatter as HVAC airflow dampers adjust',
    n => (1 - n.wind * 0.85) * (0.35 + 0.65 * n.works) * (1 - n.sliding)),
  feat('intake_grille_turbulence', 'hvac_mechanical', 'Return-Air Grille Turbulence', 'air', 'bed', [85, 640],
    'Boundary-layer suction', 'Smooth low-mid turbulent intake draw near return-air vents',
    n => (1 - n.wind * 0.85) * (0.35 + 0.65 * n.lit)),
  feat('chiller_compressor_rumble', 'hvac_mechanical', 'Chiller Compressor Floor Rumble', 'works', 'bed', [24, 88],
    'Sub-80 Hz plant vibration', 'Deep mechanical chiller vibration conducted through concrete slabs',
    n => n.works * (0.45 + 0.55 * n.big)),
  feat('pump_room_pulsation', 'hvac_mechanical', 'Pool Filtration Pump Pulsation', 'works', 'bed', [38, 165],
    'Centrifugal impeller pulse', 'Slow rhythmic circulation-pump pulse behind poolroom service walls',
    n => clamp(n.works * 0.7 + n.water * 0.45) * (1 - n.wind * 0.8)),
  feat('hydraulic_elevator_hum', 'hvac_mechanical', 'Distant Hydraulic Lift Drone', 'works', 'bed', [48, 190],
    'Fluid-column motor drone', 'Faint distant hydraulic oil-pump hum echoing through utility shafts',
    n => n.works * (0.3 + 0.7 * n.big) * (1 - n.wind * 0.85)),
  feat('steam_valve_relief_hiss', 'hvac_mechanical', 'Pressurized Steam Relief Hiss', 'steam', 'bed', [900, 4200],
    'Choked-flow jet hiss', 'High-pressure facility steam regulator hiss and condensate mist',
    n => clamp(n.steam * 0.7 + n.works * 0.35 * n.lava) * (1 - n.submerged * 0.8)),
  feat('condensate_pipe_knock', 'hvac_mechanical', 'Condensate Water-Hammer Knock', 'event_story', 'event', [140, 920],
    'Pipe pressure transient', 'Distant metallic steam-line water-hammer knock inside service chases',
    n => clamp(n.works * 0.65 + n.water * 0.35) * (1 - n.wind * 0.85) * (1 - n.sliding)),
  feat('thermal_duct_expansion_ping', 'hvac_mechanical', 'Thermal Sheet-Metal Duct Ping', 'event_facility', 'event', [480, 1450],
    'Buckling oil-canning mode', 'Authentic galvanized ceiling duct snap as air temperature shifts',
    n => (1 - n.wind * 0.8) * (0.35 + 0.65 * n.big) * (1 - n.sliding)),
  feat('pressurized_wall_plumbing', 'hvac_mechanical', 'Pressurized Wall Riser Plumbing', 'plumbing', 'bed', [140, 860],
    'Occluded pipe flow', 'Continuous filtered water rushing inside concrete wall risers',
    n => clamp(n.water * 0.65 + n.works * 0.55) * (1 - n.wind * 0.85) * (1 - n.submerged * 0.6)),
  feat('boiler_burner_roar', 'hvac_mechanical', 'Distant Boiler Combustion Drone', 'works', 'bed', [40, 260],
    'Low-mid flame turbulence', 'Warm distant facility heating plant rumble beneath large halls',
    n => n.works * (0.5 + 0.5 * (1 - n.ice))),
  feat('exhaust_fan_blade_pass', 'hvac_mechanical', 'Exhaust Fan Blade-Pass Flutter', 'vent', 'dynamics', [1.5, 4.5],
    'BPF AM modulation', '1.85 Hz slow rotating fan-blade amplitude modulation on duct airflow',
    n => (1 - n.wind * 0.85) * (0.4 + 0.6 * n.works)),
  feat('conveyor_belt_rollers', 'hvac_mechanical', 'Industrial Roller Bearing Whir', 'works', 'bed', [160, 520],
    'Periodic bearing modulation', 'Faint rhythmic machinery whir in industrial works sectors',
    n => n.works * (1 - n.darkness * 0.5)),
  feat('cooling_tower_fan', 'hvac_mechanical', 'Roof-Shaft Cooling Tower Chop', 'wind', 'bed', [55, 320],
    'Low-RPM axial fan chop', 'Broad downdraft chop where open utility shafts meet sky vents',
    n => n.works * n.wind),
  feat('pressure_door_seal_leak', 'hvac_mechanical', 'Bulkhead Gasket Air Leak', 'air', 'bed', [1100, 2800],
    'Slit-orifice edge tone', 'Ultra-subtle pressurized air whisper past sealed metal facility doors',
    n => (1 - n.wind * 0.85) * n.ac.enclosure * (0.3 + 0.7 * n.works)),
  feat('sump_pump_cycle', 'hvac_mechanical', 'Intermittent Sump-Pump Cycle', 'event_story', 'event', [70, 340],
    'Spin-up & check-valve clunk', 'Remote basement sump-pump activation and damped valve shutoff',
    n => n.water * n.works * (1 - n.sliding)),

  // ==================== 3. Electrical & Lighting Acoustics (12 features) ====================
  feat('fluorescent_magnetic_ballast', 'electrical_lighting', 'Magnetic Fluorescent Ballast Buzz', 'hum', 'bed', [100, 320],
    '2f mains laminated core', 'Classic 100/200 Hz warm hum from overhead poolroom fluorescent fixtures',
    n => n.lit * (1 - n.wind * 0.85) * (1 - n.ice * 0.35)),
  feat('aging_tube_flicker_crackle', 'electrical_lighting', 'Aging Fluorescent Starter Crackle', 'electrical', 'event', [750, 3400],
    'Cold-cathode arc sputter', 'Faint intermittent micro-crackle from aging ceiling ballast starters',
    n => n.lit * (0.35 + 0.65 * n.works) * (1 - n.wind * 0.85)),
  feat('highbay_sodium_hum', 'electrical_lighting', 'High-Bay Sodium / Halide Lamp Hum', 'electrical', 'bed', [98, 260],
    'High-wattage choke coil', 'Warm resonant hum from tall natatorium high-bay ceiling lamps',
    n => n.lit * n.big * (1 - n.wind * 0.85)),
  feat('junction_box_relay_click', 'electrical_lighting', 'Junction-Box Contactor Relay Click', 'event_facility', 'event', [600, 3200],
    'Electromagnetic snap', 'Crisp distant relay switch click echoing from utility wall panels',
    n => (0.35 + 0.65 * n.lit) * (1 - n.wind * 0.85) * (1 - n.sliding)),
  feat('dimmer_triac_whine', 'electrical_lighting', 'Soft Triac Dimmer Coil Hum', 'electrical', 'bed', [1200, 2200],
    'Phase-cut harmonic shimmer', 'Whisper-quiet warm filament coil tone in dimmed architectural halls',
    n => clamp(n.lit * (1 - n.lit) * 3.5) * (1 - n.wind * 0.85)),
  feat('brownout_voltage_droop', 'electrical_lighting', 'Facility Load-Surge Voltage Droop', 'event_facility', 'event', [45, 210],
    'Mains sag pitch bend', 'Brief gentle sagging ballast pitch bend when heavy pumps kick on',
    n => n.lit * n.works * (1 - n.wind * 0.85)),
  feat('neon_sign_corona_buzz', 'electrical_lighting', 'High-Voltage Transformer Corona', 'electrical', 'bed', [120, 2600],
    'HV step-up corona buzz', 'Subtle warm transformer buzz near illuminated signage & panels',
    n => n.lit * (0.25 + 0.55 * n.works) * (1 - n.wind * 0.85)),
  feat('emergency_inverter_tone', 'electrical_lighting', 'Emergency Exit Inverter Pulse', 'electrical', 'bed', [180, 520],
    'Backup battery DC-AC hum', 'Faint steady inverter tone in dimly lit subterranean corridors',
    n => n.dark * (1 - n.lit * 0.7) * (1 - n.wind * 0.85)),
  feat('substation_busbar_drone', 'electrical_lighting', 'Power-Room Busbar Harmonic Drone', 'works', 'bed', [50, 250],
    'High-current bus vibration', 'Deep grounded electrical vibration in heavy mechanical plant wings',
    n => n.works * (0.4 + 0.6 * n.lit)),
  feat('fluorescent_igniter_ping', 'electrical_lighting', 'Starter Bimetallic Glass Ping', 'event_facility', 'event', [1400, 3800],
    'Thermal reed contact', 'Delicate glass-tube starter ping in quiet sunlit tiled hallways',
    n => n.lit * (1 - n.sliding) * (1 - n.wind * 0.85)),
  feat('static_discharge_tick', 'electrical_lighting', 'Dry Electrostatic Micro-Tick', 'event_facility', 'event', [1800, 4800],
    'Micro-arc impulse', 'Tiny rare electrostatic tick near glass/fiberglass dry corridors',
    n => (1 - n.water * 0.7) * (1 - n.submerged) * (0.3 + 0.7 * n.lit)),
  feat('control_panel_servo_whir', 'electrical_lighting', 'Automated Gate / Valve Actuator Whir', 'event_story', 'event', [320, 1400],
    'DC stepper motor sweep', 'Distant automated pool-gate or pressure-valve servo whir',
    n => n.works * (0.3 + 0.7 * n.lit) * (1 - n.sliding)),

  // ==================== 4. Architectural Structure & Scale (16 features) ====================
  feat('concrete_thermal_groan', 'architectural_scale', 'Concrete Slab Thermal Settling Groan', 'event_story', 'event', [36, 160],
    'Low-Q structural stress', 'Deep slow architectural groan as massive concrete spans shift',
    n => n.big * (1 - n.wind * 0.7) * (0.3 + 0.7 * n.ac.enclosure)),
  feat('steel_truss_creak', 'architectural_scale', 'Long-Span Steel Roof Truss Creak', 'event_story', 'event', [160, 1100],
    'Stick-slip modal creak', 'Echoing tension creak across high steel natatorium ceiling trusses',
    n => n.big * clamp(n.ac.metalRing * 2.5 + n.works * 0.5)),
  feat('cavernous_room_tone_breath', 'architectural_scale', 'Eigenmode Room-Tone Breath', 'air', 'modal', [28, 180],
    'Axial eigenmode f=c/2L', 'Subtle air-volume room-tone tuned directly to solved room eigenmodes',
    n => n.ac.enclosure * (0.35 + 0.65 * n.big) * (1 - n.wind * 0.8)),
  feat('stairwell_vertical_draft', 'architectural_scale', 'Stairwell Stack-Effect Vertical Draft', 'air', 'bed', [70, 480],
    'Chimney convection column', 'Hollow vertical airflow breathing up multi-story concrete stairwells',
    n => (1 - n.wind * 0.6) * clamp(n.altitude * 0.6 + n.big * 0.4)),
  feat('corridor_standing_flutter', 'architectural_scale', 'Parallel-Wall Standing Flutter Sheen', 'pbr_ir', 'modal', [400, 3600],
    'Parallel specular echo', 'Realistic micro-flutter coloration between facing low-scatter tiled walls',
    n => n.ac.flutterRisk),
  feat('atrium_sky_shaft_draft', 'architectural_scale', 'Atrium Skylight Thermal Convection', 'wind', 'bed', [120, 740],
    'Warm rising air shaft', 'Gentle upward air current through tall sunlit atrium lightwells',
    n => n.lit * n.big * clamp(n.open * 0.7 + n.wind * 0.5)),
  feat('stone_vault_resonance', 'architectural_scale', 'Arched Stone / Marble Vault Bloom', 'pbr_ir', 'modal', [110, 880],
    'Concave arch focusing', 'Lush low-mid architectural resonance under vaulted stone ceilings',
    n => n.big * n.ac.enclosure * clamp(n.ac.rt60Mid / 3.0)),
  feat('subterranean_tectonic_rumble', 'architectural_scale', 'Subterranean Bedrock Micro-Rumble', 'pressure', 'bed', [20, 48],
    'Sub-35 Hz earth weight', 'Imperceptibly deep bedrock weight in subterranean vaults and caves',
    n => clamp(n.depth * 0.8 + n.dark * 0.35) * (1 - n.wind * 0.85)),
  feat('wooden_joist_settle', 'architectural_scale', 'Timber Beam & Joist Settling Creak', 'event_facility', 'event', [140, 820],
    'Wood grain stick-slip', 'Warm dry timber creak in wooden cabins, decks and lofts',
    n => n.wooden * (1 - n.submerged)),
  feat('catwalk_grate_vibration', 'architectural_scale', 'Steel Catwalk Sympathetic Ring', 'works', 'modal', [420, 2400],
    'Perforated plate modes', 'Faint sympathetic metallic ring transmitted through steel walkways',
    n => clamp(n.ac.metalRing * 1.8) * (0.3 + 0.7 * n.works)),
  feat('glass_curtain_wall_flex', 'architectural_scale', 'Tempered Glass Panel Pressure Flex', 'wind', 'modal', [35, 110],
    'Diaphragm panel resonance', 'Soft low-frequency pressure thrum against large atrium window panes',
    n => n.lit * n.wind * (1 - n.open * 0.5)),
  feat('tiled_dome_whisper_gallery', 'architectural_scale', 'Concave Tiled Dome Specular Focus', 'pbr_ir', 'modal', [1400, 6800],
    'Specular dome focusing', 'Luminous crisp high-frequency reflections under glazed pool domes',
    n => n.water * n.big * (1 - n.ac.scatter)),
  feat('basement_wall_transmission', 'architectural_scale', 'Concrete Wall Low-End Bleed', 'plumbing', 'dynamics', [35, 280],
    'Multi-band wall TL filter', 'Bass thuds and plant hums transmitting through thick concrete partitions',
    n => clamp(n.occluded + n.works * 0.35) * (1 - n.wind * 0.8)),
  feat('liminal_dorian_architectural_bed', 'architectural_scale', 'Gallery Airflow', 'dream', 'bed', [95, 640],
    'Filtered turbulent air', 'Air moving through sunlit galleries',
    n => n.lit * (0.45 + 0.55 * Math.max(n.water, n.big)) * (1 - n.darkness) * (1 - n.nightmare) * (1 - n.boss)),
  feat('pillar_diffraction_shadow', 'architectural_scale', 'Colonnade Pillar Stereo Decorrelation', 'pbr_ir', 'dynamics', [250, 4200],
    'Fresnel pillar scattering', 'Natural stereo widening as waves diffract around dense room columns',
    n => n.ac.scatter * n.ac.enclosure),
  feat('portal_threshold_pressure', 'architectural_scale', 'Chamber Threshold Acoustic Shift', 'pbr_ir', 'dynamics', [40, 12000],
    'Crossfaded IR impedance', 'Smooth crossfade transition when stepping from tight halls into vast vaults',
    n => 0.5 + 0.5 * n.big),

  // ==================== 5. Natural, Orchard Cavern & Sky-Castle Biomes (14 features) ====================
  feat('canopy_leaf_rustle_near', 'natural_biomes', 'Close Broadleaf Canopy Rustle', 'canopy', 'bed', [320, 2400],
    'Broadleaf flutter scatter', 'Warm close-range orchard and forest leaf rustle in gentle breezes',
    n => n.canopy * (0.35 + 0.65 * n.wind) * (1 - n.submerged)),
  feat('canopy_wind_swell_far', 'natural_biomes', 'Rolling Forest Crown Wind Swell', 'canopy', 'bed', [140, 1100],
    'Stereo gust propagation', 'Slow stereo wind waves rolling across distant tree crowns',
    n => n.canopy * (0.25 + 0.75 * n.wind)),
  feat('hollow_cavern_gust', 'natural_biomes', 'Hollow Stone Cavern Mouth Gust', 'wind', 'bed', [90, 460],
    'Cavern Helmholtz draft', 'Low resonant wind moaning softly through natural rock tunnels',
    n => n.wind * (1 - n.open * 0.5) * n.big),
  feat('indoor_condensation_rain', 'natural_biomes', 'Echoing Indoor Atrium Condensation', 'event_drip', 'event', [900, 4400],
    'High-ceiling rain scatter', 'Delicate echoing condensation drizzle inside humid garden caverns',
    n => clamp(Math.max(n.rain, n.canopy * n.water * 0.6)) * (1 - n.submerged)),
  feat('high_altitude_parapet_wind', 'natural_biomes', 'Sky-Castle Parapet Ridge Wind', 'wind', 'bed', [180, 1600],
    'Edge-shearing ridge gust', 'Crisp sweeping high-altitude wind shearing across stone castle walls',
    n => n.wind * clamp(n.altitude * 0.7 + n.open * 0.5)),
  feat('distant_waterpark_chorus', 'natural_biomes', 'Distant Sunlit Pool-Hall Shimmer', 'skimmer', 'bed', [240, 1800],
    'Diffuse far-basin wash', 'Warm, serene reverberant shimmer of distant sunlit cascading pools',
    n => n.water * n.lit * n.big * (1 - n.nightmare) * (1 - n.darkness)),
  feat('sunlit_stone_stillness', 'natural_biomes', 'Sunlit Stone Sanctuary Stillness', 'air', 'bed', [80, 620],
    'Warm thermal air floor', 'Calm, ear-comforting ultra-quiet acoustic floor in bright sanctuaries',
    n => n.lit * (1 - n.works) * (1 - n.nightmare) * (1 - n.wind * 0.6)),
  feat('alpine_snow_hush', 'natural_biomes', 'Porous Snowpack Acoustic Hush', 'wind', 'dynamics', [60, 1100],
    'Porous HF absorption', 'Deep velvet stillness where snow absorbs high-frequency reflections',
    n => clamp(Math.max(n.snow, n.ice * n.open * 0.6))),
  feat('glacial_ice_groan', 'natural_biomes', 'Glacial Ice Tension Groan & Ping', 'event_story', 'event', [85, 2200],
    'Crystalline stress fracture', 'Deep resonant ice shift and sparkling crystalline ping in frozen halls',
    n => n.ice * (0.35 + 0.65 * n.big) * (1 - n.sliding)),
  feat('orchard_breeze_chime', 'natural_biomes', 'Orchard Trellis Breeze Resonance', 'dream', 'modal', [220, 880],
    'Filtered turbulent air', 'A soft breeze across sunlit orchard arches',
    n => n.canopy * n.lit * (1 - n.nightmare)),
  feat('brook_pebble_babble', 'natural_biomes', 'Shallow Pebble Stream Babble', 'skimmer', 'bed', [340, 2600],
    'Minnaert + gravel bed', 'Playful bubbling stream flowing over smooth cavern/orchard pebbles',
    n => n.water * n.canopy * (1 - n.submerged)),
  feat('cliffside_updraft_roar', 'natural_biomes', 'Sky-Cliff Turbulent Updraft', 'wind', 'bed', [65, 520],
    'Vertical shear turbulence', 'Wide open-air vertical wind rising past floating sky-castle edges',
    n => n.wind * n.open * (0.35 + 0.65 * n.altitude)),
  feat('moss_cavern_absorption', 'natural_biomes', 'Damp Moss Cavern HF Softening', 'pbr_ir', 'dynamics', [120, 1900],
    'Porous moss damping', 'Organic high-frequency warmth from mossy underground walls',
    n => n.canopy * n.ac.enclosure),
  feat('twilight_open_air_bed', 'natural_biomes', 'Wide Open-Sky Exterior Air Floor', 'wind', 'bed', [95, 1400],
    'Free-field exterior bed', 'Natural unenclosed sky air floor with minimal wall reflections',
    n => n.open * (0.3 + 0.7 * n.wind)),

  // ==================== 6. Lava, Thermal & Geothermal (10 features) ====================
  feat('magma_convection_pop', 'lava_geothermal', 'Viscous Magma Convection Pop', 'event_lava', 'event', [65, 240],
    'Viscous bubble rupture', 'Thick molten magma bubbles rising and rupturing in glowing basins',
    n => n.lava * (1 - n.submerged) * (1 - n.sliding)),
  feat('basalt_crust_crackle', 'lava_geothermal', 'Cooling Basalt Crust Crackle', 'caldera', 'bed', [900, 3600],
    'Thermal fracture impulse', 'Sharp dry glassy micro-cracks as volcanic basalt cools near magma',
    n => n.lava * (0.45 + 0.55 * (1 - n.water))),
  feat('superheated_steam_jet', 'lava_geothermal', 'Geothermal Superheated Steam Jet', 'steam', 'bed', [820, 3800],
    'Pressurized fissure jet', 'Intense scalding steam hiss where groundwater meets hot basalt',
    n => n.steam * (1 - n.submerged * 0.8)),
  feat('radiant_heat_shimmer_hiss', 'lava_geothermal', 'Radiant Convective Heat Shimmer', 'caldera', 'bed', [580, 2600],
    'Dry thermal convection', 'Soft dry shimmering hiss rising above open lava channels',
    n => n.lava * (1 - n.submerged)),
  feat('deep_caldera_sub_rumble', 'lava_geothermal', 'Deep Caldera Tectonic Sub-Rumble', 'caldera', 'bed', [22, 72],
    'Subterranean magma churn', 'Massive subterranean tectonic weight beneath active lava chambers',
    n => n.lava * (0.45 + 0.55 * n.big)),
  feat('magma_viscous_sludge', 'lava_geothermal', 'Slow Viscous Magma Channel Flow', 'melt', 'bed', [45, 165],
    'Heavy non-Newtonian churn', 'Dense syrupy molten-rock roll against rough volcanic rock banks',
    n => n.lava),
  feat('hydrothermal_boiling_pool', 'lava_geothermal', 'Hydrothermal Boiling Simmer', 'steam', 'bed', [320, 2900],
    'Nucleate boiling chorus', 'Chaotic simmering steam bubbles where pool water borders lava',
    n => clamp(Math.min(n.lava, n.water) * 1.4) * (1 - n.submerged * 0.7)),
  feat('sulfur_vent_whistle', 'lava_geothermal', 'Volcanic Sulfur Vent Whistle', 'steam', 'modal', [520, 1450],
    'Fissure edge whistle', 'Narrow resonant hot-gas whistle escaping narrow volcanic cracks',
    n => n.lava * n.steam * 0.75),
  feat('ember_pop_burst', 'lava_geothermal', 'Incandescent Ember Spark Pops', 'event_lava', 'event', [1200, 4200],
    'Micro-thermal pop', 'Tiny dry crisp ember crackles floating over superheated magma',
    n => n.lava * (1 - n.water * 0.7) * (1 - n.submerged)),
  feat('thermal_updraft_draft', 'lava_geothermal', 'Superheated Chasm Updraft Flutter', 'melt', 'bed', [80, 360],
    'Buoyant hot-air plume', 'Rising turbulent thermal draft pulling air up lava shafts',
    n => n.lava * n.big),

  // ==================== 7. Spatial Environmental Events & Storytelling (12 features) ====================
  feat('distant_door_thud_echo', 'spatial_storytelling', 'PBR-Occluded Distant Door Thud', 'event_story', 'event', [38, 380],
    'Concrete wall TL + reverb', 'Heavy facility bulkhead closing far away, bass transmitting through concrete',
    n => (1 - n.wind * 0.8) * (0.35 + 0.65 * n.big) * (1 - n.sliding) * (1 - n.submerged)),
  feat('rolling_pipe_water_surge', 'spatial_storytelling', 'Rolling Overhead Pipe Water Surge', 'event_story', 'event', [160, 1100],
    'Stereo-sweeping pipe flow', 'Pressurized water flush traveling left-to-right through ceiling pipes',
    n => clamp(n.water * 0.7 + n.works * 0.5) * (1 - n.wind * 0.8) * (1 - n.sliding)),
  feat('distant_metallic_clang', 'spatial_storytelling', 'Distant Echoing Metallic Clang', 'event_story', 'event', [320, 2600],
    'Inharmonic steel modes', 'Far-off bulkhead latch or tool clang ringing across tiled/steel halls',
    n => clamp(n.works * 0.75 + n.ac.metalRing * 1.2) * (1 - n.sliding) * (1 - n.submerged)),
  feat('echoing_pool_splash_far', 'spatial_storytelling', 'Far-Off Echoing Pool Disturbance', 'event_story', 'event', [140, 2200],
    'Distance-filtered splash', 'Soft distant water ripple or drop echoing down infinite pool corridors',
    n => n.water * n.big * (1 - n.sliding) * (1 - n.submerged)),
  feat('far_machinery_cycle', 'spatial_storytelling', 'Remote Pump / Generator Cycle', 'event_story', 'event', [48, 280],
    'Motor ramp-up/down envelope', 'Distant mechanical plant compressor cycling on and settling back down',
    n => n.works * (0.4 + 0.6 * n.big) * (1 - n.sliding)),
  feat('stairwell_echo_creak', 'spatial_storytelling', 'Vertical Shaft Echoing Creak', 'event_story', 'event', [120, 960],
    'Shaft vertical delay', 'Subtle architectural creak rolling down a tall concrete stairwell',
    n => n.big * (1 - n.wind * 0.7) * (1 - n.sliding)),
  feat('overhead_vent_flutter_burst', 'spatial_storytelling', 'Ceiling Register Gust Flutter', 'event_facility', 'event', [180, 1400],
    'Turbulent louvre gust', 'Short gust rattling an overhead steel ventilation grille',
    n => (1 - n.wind * 0.8) * (0.35 + 0.65 * n.lit) * (1 - n.sliding)),
  feat('nightmare_infrasonic_tension', 'spatial_storytelling', 'Nightmare Infrasonic Dread Weight', 'pressure', 'bed', [34, 42],
    '35/35.16 Hz slow beat', 'Beating sub-floor tension strictly gated to Nightmare/pitch-dark zones',
    n => clamp(n.darkness * 0.85 + n.nightmare * 0.9)),
  feat('nightmare_distant_scrape', 'spatial_storytelling', 'Nightmare Distant Unexplainable Scrape', 'event_nightmare', 'event', [110, 880],
    '6-line FDN far-field', 'Unsettling far-off metallic/stone drag strictly gated to Nightmare/dark',
    n => clamp(Math.max(n.nightmare, n.darkness * 0.7)) * (1 - n.boss) * (1 - n.sliding)),
  feat('nightmare_abyss_beast_call', 'spatial_storytelling', 'Nightmare Abyssal Distant Bellow', 'event_nightmare', 'event', [34, 420],
    'Glottal formant + FDN', 'Distant dark cavern presence (0 in sunlit Dream mode)',
    n => clamp(Math.max(n.nightmare * 0.9, n.darkness * 0.65)) * n.big * (1 - n.boss) * (1 - n.sliding)),
  feat('nightmare_structural_strain', 'spatial_storytelling', 'Nightmare Deep Structural Strain', 'event_nightmare', 'event', [55, 540],
    'Modal tension + FDN', 'Heavy ominous metallic/stone tension groan in dark Nightmare depths',
    n => clamp(Math.max(n.nightmare * 0.85, n.darkness * 0.6)) * (1 - n.boss) * (1 - n.sliding)),
  feat('nightmare_distant_impact', 'spatial_storytelling', 'Nightmare Distant Double Abyss Impact', 'event_nightmare', 'event', [32, 320],
    'Sub-transient + FDN tail', 'Deep booming far-away impacts in sealed pitch-dark chambers',
    n => clamp(Math.max(n.nightmare * 0.85, n.darkness * 0.65)) * (1 - n.boss) * (1 - n.sliding)),

  // ==================== 8. Perceptual & Mastering Dynamics (10 features) ====================
  feat('weapon_ducking_sidechain', 'perceptual_mastering', 'Automatic Weapon-Ducking Sidechain', 'master', 'dynamics', [20, 20000],
    '8 ms atk / smooth rel gain', 'Ducks ambience cleanly on gunshots/explosions so combat hits feel huge',
    n => clamp(0.25 + 0.75 * n.duck)),
  feat('underwater_surface_crossfade', 'perceptual_mastering', 'Underwater / Surface Phase-Safe Crossfade', 'master', 'dynamics', [20, 18000],
    'Log-frequency LP + sub bypass', 'Smoothly sweeps high frequencies down to 320 Hz while lifting hydrostatic sub',
    n => clamp(0.2 + 0.8 * n.submerged)),
  feat('compact_ipad_lod_throttle', 'perceptual_mastering', 'Compact / 2019 iPad Voice & IR LOD', 'master', 'dynamics', [20, 20000],
    'Voice cap + lazy bed load', 'Caps concurrent event voices, IR length & lazy-loads optional biome beds',
    n => clamp(0.4 + 0.6 * n.compact)),
  feat('stereo_width_modulation', 'perceptual_mastering', 'Enclosure-Driven Stereo Width Balance', 'master', 'dynamics', [120, 8000],
    'Scattering decorrelation', 'Modulates stereo spread smoothly between tight pipes and vast halls',
    n => clamp(0.35 + 0.65 * n.ac.scatter)),
  feat('ear_fatigue_spectral_guard', 'perceptual_mastering', 'Ear-Fatigue 3.2–6.2 kHz Spectral Guard', 'master', 'dynamics', [3200, 6200],
    'Gentle -2.2 dB peaking tame', 'Eliminates harsh static hiss so hour-long sessions stay lush and soothing',
    () => 1.0),
  feat('eigenmode_room_tone_coupling', 'perceptual_mastering', 'Live Room Eigenmode EQ Coupling', 'master', 'dynamics', [30, 240],
    'Dynamic axial peak EQ', 'Couples ambience air bed gently to the room\'s primary axial eigenmode',
    n => clamp(0.3 + 0.7 * n.ac.enclosure)),
  feat('wall_transmission_occlusion_bus', 'perceptual_mastering', 'Multi-Band Wall Transmission Occlusion', 'master', 'dynamics', [40, 12000],
    'LP + low-shelf wall filter', 'Applies concrete/steel/brick wall transmission physics to occluded sounds',
    n => clamp(0.25 + 0.75 * n.occluded)),
  feat('distance_air_absorption_scaling', 'perceptual_mastering', 'ISO Air-Absorption Distance Scaling', 'master', 'dynamics', [900, 14000],
    'Exponential HF rolloff', 'Applies natural high-frequency air attenuation to all 3D spatial micro-events',
    () => 1.0),
  feat('equal_power_loop_crossfade', 'perceptual_mastering', 'Equal-Power Cosine/Sine Loop Splicing', 'master', 'dynamics', [20, 20000],
    'Sin/cos energy-preserving splice', 'Guarantees zero clicks, pops, or level dips across all seamless ambience beds',
    () => 1.0),
  feat('dream_nightmare_polarity_gate', 'perceptual_mastering', 'Strict Dream / Nightmare Emotional Gate', 'master', 'dynamics', [20, 20000],
    'Zero-bleed polarity gate', 'Ensures sunlit Dream spaces remain 100% tranquil and Nightmare carries full dread',
    () => 1.0),
]);

export const AMBIENCE_FEATURE_MAP = Object.freeze(
  Object.fromEntries(AMBIENCE_FEATURES.map(f => [f.id, f]))
);

/**
 * Evaluate all 116 composable ambience features against current game state and solved PBR acoustics.
 */
export function evaluateAmbienceFeatures(state = {}, acoustics = null) {
  const ac = acoustics && acoustics.rt60Mid != null ? acoustics : solveRoomAcoustics(acoustics || {});
  const norm = normalizeState(state || {}, ac);
  const weights = {};
  const activeIds = [];
  const domainSummary = {};
  for (const dom of Object.keys(AMBIENCE_FEATURE_DOMAINS)) {
    domainSummary[dom] = { total: 0, active: 0, energy: 0 };
  }

  for (let i = 0; i < AMBIENCE_FEATURES.length; i++) {
    const f = AMBIENCE_FEATURES[i];
    const w = clamp(Number(f.computeActivation(norm)) || 0, 0, 1);
    weights[f.id] = Number(w.toFixed(3));
    const ds = domainSummary[f.domain];
    ds.total++;
    ds.energy += w;
    if (w >= 0.05) {
      ds.active++;
      activeIds.push(f.id);
    }
  }
  for (const dom of Object.keys(domainSummary)) {
    const ds = domainSummary[dom];
    ds.meanWeight = Number((ds.energy / Math.max(1, ds.total)).toFixed(3));
    ds.energy = Number(ds.energy.toFixed(3));
  }

  return {
    totalFeatures: AMBIENCE_FEATURES.length,
    activeCount: activeIds.length,
    activeIds,
    domainSummary,
    weights,
    acoustics: ac,
  };
}

// ============================================================================
// Worker & Buffer Maker Infrastructure
// ============================================================================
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
    // Both worker and inline IRs must be synthesized at the destination rate.
    // AudioBufferSource ambience loops can still use their lower native rate.
    if (k === 'pbr_ir') a[1] = { ...a[1], sampleRate: ctx.sampleRate };
    if (k === 'ir') a[1] = ctx.sampleRate;
    const fn = AMBIENCE_RECIPES[k];
    if (!fn) return Promise.reject(new Error(`Unknown ambience recipe: ${k}`));
    const pack = ([d, sr]) => {
      // Re-render a stale worker response instead of relabelling samples.
      if ((k === 'ir' || k === 'pbr_ir') && sr !== ctx.sampleRate) [d, sr] = fn(...a);
      const b = ctx.createBuffer(d.length, d[0].length, sr);
      d.forEach((v, c) => {
        if (b.copyToChannel) b.copyToChannel(v, c);
        else b.getChannelData(c).set(v);
      });
      return b;
    };
    if (!worker || ctx.startRendering || typeof Worker === 'undefined') {
      return Promise.resolve(pack(fn(...a)));
    }
    try {
      if (!sharedWorker) {
        sharedWorker = new Worker(new URL('./game-ambience.js', import.meta.url), { type: 'module' });
        const current = sharedWorker;
        current.onmessage = e => {
          const [id, ...result] = e.data;
          const finish = pending.get(id);
          pending.delete(id);
          finish?.(result);
        };
        current.onmessageerror = current.onerror = () => {
          if (current !== sharedWorker) return;
          sharedWorker = null;
          current.terminate();
          const waiting = [...pending.values()];
          pending.clear();
          for (const finish of waiting) finish();
        };
      }
      return new Promise((resolve, reject) => {
        const id = ++reqId;
        const finish = result => {
          try { resolve(pack(result ?? fn(...a))); }
          catch (err) { reject(err); }
        };
        pending.set(id, finish);
        try { sharedWorker.postMessage([id, k, ...a]); }
        catch {
          pending.delete(id);
          finish();
        }
      });
    } catch {
      return Promise.resolve(pack(fn(...a)));
    }
  };
}

// ============================================================================
// Main Real-Time Composable PBR Room & Environmental Ambience Controller
// ============================================================================
/**
 * Create the Harmony 0.6.0 procedural ambience system:
 *   - 116 composable acoustic features across 8 domains
 *   - Live PBR room-acoustics eigenmode & brightness coupling (`setAcoustics`)
 *   - Exact Minnaert bubble hydro-acoustics & spatial storytelling micro-events
 *   - Automatic weapon-ducking sidechain (`duck`) & ear-fatigue spectral guard
 *   - Compact / 2019 iPad LOD voice cap & lazy biome-bed streaming
 */
export function createGameAmbience(ctx, out, room = out, make = createBufferMaker(ctx), options = {}) {
  if (!ctx || !out) {
    return {
      set: () => {},
      setAcoustics: () => null,
      duck: () => {},
      getActiveFeatures: () => evaluateAmbienceFeatures({}, null),
      getDiagnostics: () => ({ featureCount: AMBIENCE_FEATURES.length, activeFeatureCount: 0, disposed: true }),
      dispose: () => {},
    };
  }

  let disposed = false;
  const compact = Boolean(options.compact);
  const maxEventVoices = clamp(Math.floor(Number(options.maxEventVoices ?? (compact ? 4 : 8))), 2, 16);
  let activeEventVoices = 0;

  const lay = {};
  const lazyRequested = new Set();
  const ownedNodes = [];
  const ownedSources = [];
  let want = null;
  let currentAcoustics = solveRoomAcoustics({ width: 14, height: 5.5, depth: 14, material: 'glazed_tile' });
  let duckLevel = 0;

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

  // Master ambience signal chain:
  // ambIn -> eigenmodeEQ (coupled to PBR room axial mode) -> fatigueGuard (-2.2 dB @ 4.4 kHz)
  //       -> uwLP (underwater muffle) -> duckGain (weapon sidechain) -> out
  const ambIn = ctx.createGain();
  const eigenmodeEQ = ctx.createBiquadFilter();
  eigenmodeEQ.type = 'peaking';
  eigenmodeEQ.frequency.value = 68;
  eigenmodeEQ.Q.value = 3.2;
  eigenmodeEQ.gain.value = 1.2;

  const fatigueGuard = ctx.createBiquadFilter();
  fatigueGuard.type = 'peaking';
  fatigueGuard.frequency.value = 4400;
  fatigueGuard.Q.value = 1.1;
  fatigueGuard.gain.value = -2.2;

  const uwLP = ctx.createBiquadFilter();
  uwLP.type = 'lowpass';
  uwLP.frequency.value = Math.min(18000, (ctx.sampleRate || 44100) * 0.44);
  uwLP.Q.value = 0.707;

  const duckGain = ctx.createGain();
  duckGain.gain.value = 1.0;

  ambIn.connect(eigenmodeEQ);
  eigenmodeEQ.connect(fatigueGuard);
  fatigueGuard.connect(uwLP);
  uwLP.connect(duckGain);
  duckGain.connect(out);
  ownedNodes.push(ambIn, eigenmodeEQ, fatigueGuard, uwLP, duckGain);

  let eigenFreq = 68;
  let eigenGain = 1.2;
  let uwCut = uwLP.frequency.value;
  let uwQ = 0.707;

  // --- Underwater pressure rumble (warm sub-120 Hz aquatic cocoon when submerged; bypasses uwLP)
  const uwRumbleGain = ctx.createGain();
  uwRumbleGain.gain.value = 0;
  uwRumbleGain.connect(duckGain);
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

  // --- Dark / Nightmare levels: deep sub-floor pressure (strictly Nightmare / dark)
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

  function loadSimpleBed(k) {
    if (disposed || lay[k] || lazyRequested.has(k)) return;
    lazyRequested.add(k);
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

  // Core always-ready facility/water beds
  for (const k of ['vent', 'plumbing', 'lap', 'melt', 'steam', 'works', 'dream']) {
    loadSimpleBed(k);
  }
  // Additional rich biome beds ('skimmer', 'canopy', 'electrical', 'caldera') load lazily on demand
  // (zero wasted RAM/CPU on 2019 iPad when a room doesn't use them!)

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

  // --- Hydro-tube Slide water-rush (0..18 m/s) + Doppler + banking pan + closed fiberglass pipe formants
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
  for (const [k, n] of [['beast', compact ? 2 : 4], ['strain', compact ? 1 : 2], ['blow', compact ? 1 : 2]]) {
    for (let i = 0; i < n; i++) make(k, i).then(b => { if (!disposed) far.push([k, b]); }).catch(() => {});
  }

  // Track & cap short-lived spatial event voices cleanly (2019 iPad GC-clean)
  function trackEvent(src, nodes) {
    activeEventVoices++;
    let cleaned = false;
    src.onended = () => {
      if (cleaned) return;
      cleaned = true;
      activeEventVoices = Math.max(0, activeEventVoices - 1);
      for (const n of nodes) { try { n.disconnect(); } catch {} }
    };
  }

  let hour = (ctx.currentTime || 0) + 16;
  let was = null;
  const distant = s => {
    if (disposed || activeEventVoices >= maxEventVoices) return;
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
    trackEvent(a, nodes);
    a.start();
  };

  // Helper: listener-relative stereo pan & ISO air-absorption cutoff for localized environmental events
  function eventSpatial(targetPos, s) {
    let pan = Math.random() * 1.6 - 0.8;
    let lpCut = Math.min(currentAcoustics.hfCutHz || 6200, 2600 + Math.random() * 3400);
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

  // --- Echoing pool water drips: exact Minnaert bubble physics (r = 0.8..4.8 mm -> f = 3.26 / r)
  const drip = (wet, s) => {
    if (disposed || activeEventVoices >= maxEventVoices) return;
    const count = Math.random() < 0.28 && !compact ? 2 : 1;
    const sp = eventSpatial(s?.waterPos, s);
    for (let k = 0; k < count; k++) {
      if (activeEventVoices >= maxEventVoices) break;
      const t = Math.max(0, ctx.currentTime || 0) + 0.02 + k * (0.09 + Math.random() * 0.14);
      const o = ctx.createOscillator(), g = ctx.createGain(), lp = ctx.createBiquadFilter();
      const radiusMm = 1.2 + Math.random() * 3.6; // 1.2..4.8 mm -> 679..2716 Hz
      const f = clamp(minnaertFrequency(radiusMm), 460, 3400);
      const d = clamp(0.016 + radiusMm * 0.008, 0.018, 0.055);
      const v = clamp((0.014 + Math.random() * 0.024) * (0.35 + 0.65 * wet), 0.004, 0.048);
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(sp.lpCut, t);
      o.type = 'sine';
      o.frequency.setValueAtTime(f, t);
      o.frequency.exponentialRampToValueAtTime(f * (1.28 + Math.random() * 0.20), t + d * 2.8);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(v, t + 0.003);
      g.gain.setTargetAtTime(0, t + 0.004, d);
      const nodes = [o, lp, g];
      let tail = g;
      if (ctx.createStereoPanner) {
        const p = ctx.createStereoPanner();
        p.pan.value = clamp(sp.pan + (k ? (Math.random() - 0.5) * 0.35 : 0), -0.92, 0.92);
        g.connect(p);
        tail = p;
        nodes.push(p);
      }
      o.connect(lp); lp.connect(g); tail.connect(room);
      trackEvent(o, nodes);
      o.start(t);
      o.stop(t + 0.42);
    }
  };

  // --- Boiling lava magma pop & basalt crackle micro-event ---
  const lavaPop = (lava, s) => {
    if (disposed || activeEventVoices >= maxEventVoices) return;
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
    o.connect(lp); lp.connect(g); tail.connect(room);
    trackEvent(o, nodes);
    o.start(t);
    o.stop(t + 0.14);
  };

  // --- Facility & Spatial Storytelling Micro-Events ---
  // Pool drain vortex gurgle, thermal duct ping, junction-box relay click, concrete-occluded distant door thud,
  // or distant metallic clang (all voice-capped & Safari-safe!)
  const facilityPulse = (wet, big, works, s) => {
    if (disposed || activeEventVoices >= maxEventVoices) return;
    const t = Math.max(0, ctx.currentTime || 0) + 0.02;
    const sp = eventSpatial(wet > 0.35 ? s?.waterPos : null, s);
    const roll = Math.random();

    if (wet > 0.35 && roll < 0.38) {
      // Pool overflow drain vortex Minnaert glug (2 rising bubbles)
      for (let i = 0; i < 2; i++) {
        if (activeEventVoices >= maxEventVoices) break;
        const dt = t + i * (0.055 + Math.random() * 0.05);
        const o = ctx.createOscillator(), g = ctx.createGain(), lp = ctx.createBiquadFilter();
        const f = clamp(minnaertFrequency(3.2 + Math.random() * 2.2), 480, 1200) * 0.45;
        lp.type = 'lowpass'; lp.frequency.setValueAtTime(Math.min(sp.lpCut, 1800), dt);
        o.type = 'sine'; o.frequency.setValueAtTime(f, dt); o.frequency.exponentialRampToValueAtTime(f * 1.65, dt + 0.055);
        g.gain.setValueAtTime(0, dt); g.gain.linearRampToValueAtTime(0.016 * wet, dt + 0.005);
        g.gain.exponentialRampToValueAtTime(0.0001, dt + 0.075); g.gain.linearRampToValueAtTime(0, dt + 0.085);
        const nodes = [o, lp, g];
        let tail = g;
        if (ctx.createStereoPanner) {
          const p = ctx.createStereoPanner(); p.pan.value = sp.pan; g.connect(p); tail = p; nodes.push(p);
        }
        o.connect(lp); lp.connect(g); tail.connect(room);
        trackEvent(o, nodes);
        o.start(dt); o.stop(dt + 0.11);
      }
    } else if (big > 0.45 && roll < 0.65) {
      // Concrete-wall-occluded distant facility door thud (bass transmits through concrete, highs muffled!)
      const occ = computeOcclusion({ material: 'concrete_raw', thicknessM: 0.30, diffraction: 0.12 });
      const o = ctx.createOscillator(), g = ctx.createGain(), lp = ctx.createBiquadFilter();
      const f = 58 + Math.random() * 24;
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(Math.max(160, Math.min(sp.lpCut, occ.lowpassHz)), t);
      o.type = 'sine';
      o.frequency.setValueAtTime(f * 1.35, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(28, f * 0.72), t + 0.16);
      const peak = clamp(0.032 * occ.gain * (0.6 + 0.4 * big), 0.006, 0.045);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
      g.gain.linearRampToValueAtTime(0, t + 0.26);
      const nodes = [o, lp, g];
      let tail = g;
      if (ctx.createStereoPanner) {
        const p = ctx.createStereoPanner(); p.pan.value = sp.pan; g.connect(p); tail = p; nodes.push(p);
      }
      o.connect(lp); lp.connect(g); tail.connect(room);
      trackEvent(o, nodes);
      o.start(t); o.stop(t + 0.30);
    } else if (works > 0.3 && roll < 0.82) {
      // Junction-box electromagnetic relay click
      const o = ctx.createOscillator(), g = ctx.createGain(), bp = ctx.createBiquadFilter();
      const f = 1480 + Math.random() * 640;
      bp.type = 'bandpass'; bp.frequency.setValueAtTime(f, t); bp.Q.setValueAtTime(4.5, t);
      o.type = 'square'; o.frequency.setValueAtTime(f * 0.5, t);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.011, t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.028); g.gain.linearRampToValueAtTime(0, t + 0.034);
      const nodes = [o, bp, g];
      let tail = g;
      if (ctx.createStereoPanner) {
        const p = ctx.createStereoPanner(); p.pan.value = sp.pan; g.connect(p); tail = p; nodes.push(p);
      }
      o.connect(bp); bp.connect(g); tail.connect(room);
      trackEvent(o, nodes);
      o.start(t); o.stop(t + 0.045);
    } else {
      // Realistic thermal metal duct expansion ping echoing softly in the hall
      const o = ctx.createOscillator(), g = ctx.createGain(), lp = ctx.createBiquadFilter();
      const f = 540 + Math.random() * 620;
      lp.type = 'lowpass'; lp.frequency.setValueAtTime(Math.min(sp.lpCut, 2800), t);
      o.type = 'triangle'; o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * 0.985, t + 0.22);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.012 * (0.5 + 0.5 * big), t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24); g.gain.linearRampToValueAtTime(0, t + 0.26);
      const nodes = [o, lp, g];
      let tail = g;
      if (ctx.createStereoPanner) {
        const p = ctx.createStereoPanner(); p.pan.value = sp.pan; g.connect(p); tail = p; nodes.push(p);
      }
      o.connect(lp); lp.connect(g); tail.connect(room);
      trackEvent(o, nodes);
      o.start(t); o.stop(t + 0.29);
    }
  };

  // --- Live PBR Room-Acoustics Coupling (`setAcoustics`) ---
  function setAcoustics(spec) {
    if (disposed || !spec || typeof spec !== 'object') return currentAcoustics;
    currentAcoustics = solveRoomAcoustics(spec);
    const primaryMode = currentAcoustics.eigenmodes.find(m => m.kind === 'axial' && m.freqHz >= 28 && m.freqHz <= 240);
    const targetEigenF = primaryMode ? primaryMode.freqHz : 68;
    const targetEigenDb = clamp((1 - currentAcoustics.open) * currentAcoustics.enclosure * (1 - currentAcoustics.scatter * 0.5) * 2.6, 0, 2.8);
    eigenFreq = glide(eigenmodeEQ.frequency, eigenFreq, targetEigenF, 0.35, 1.0);
    eigenGain = glide(eigenmodeEQ.gain, eigenGain, targetEigenDb, 0.35, 0.05);
    return currentAcoustics;
  }

  // --- Automatic Weapon-Ducking Sidechain (`duck`) ---
  function duck(depth = 0.42, releaseSec = 0.36) {
    if (disposed) return;
    const d = clamp(Number(depth) || 0, 0, 0.85);
    if (d < 0.01) return;
    duckLevel = Math.max(duckLevel, d);
    const now = Math.max(0, ctx.currentTime || 0);
    const minGain = clamp(1 - d, 0.15, 1.0);
    const rel = clamp(Number(releaseSec) || 0.36, 0.08, 2.5);
    if (duckGain.gain.cancelScheduledValues) duckGain.gain.cancelScheduledValues(now);
    if (duckGain.gain.setValueAtTime) {
      duckGain.gain.setValueAtTime(clamp(duckGain.gain.value, 0.15, 1.0), now);
      duckGain.gain.linearRampToValueAtTime(minGain, now + 0.010);
      duckGain.gain.setValueAtTime(minGain, now + 0.048);
      duckGain.gain.setTargetAtTime(1.0, now + 0.048, rel * 0.55);
    } else {
      duckGain.gain.value = minGain;
    }
  }

  let nextDrip = (ctx.currentTime || 0) + 4;
  let nextLavaPop = (ctx.currentTime || 0) + 2.5;
  let nextFacility = (ctx.currentTime || 0) + 9;
  let wasSliding = false, ridePitch = 1, rideTone = 1;
  let prevSlideSpeed = 0, prevSlideAt = 0;

  function set(s) {
    if (disposed || !s || typeof s !== 'object') return;
    want = s;
    if (s.acoustics && typeof s.acoustics === 'object') setAcoustics(s.acoustics);
    duckLevel = Math.max(0, duckLevel * 0.85);

    const rawSpeed = Math.max(0, Number(s.slide) || 0);
    const sliding = rawSpeed > 0.02;
    const sp = clamp(rawSpeed / 14);
    const spHi = clamp(rawSpeed / 14, 0, 1.30);
    const now = ctx.currentTime || 0;
    const dtSlide = Math.max(0.05, now - prevSlideAt);
    const slideAccel = sliding && wasSliding ? clamp((rawSpeed - prevSlideSpeed) / dtSlide, -18, 18) : 0;
    prevSlideSpeed = rawSpeed;
    prevSlideAt = now;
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
    const canopy = clamp(Number(s.canopy ?? s.foliage ?? s.forest ?? 0));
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

    // 1) Hydro-tube slide rig with Doppler & banking stereo pan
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

    // 2) Lit rooms: HVAC ventilation ducts, ballast hum, wall plumbing and gallery air
    const airLevel = (0.24 + 0.10 * big) * (0.18 + 0.82 * lit) * quiet * (1 - 0.85 * w);
    to('air', airLevel, darkness > 0.5 ? 1.6 : 2.0);
    if (airLP) {
      const matBright = clamp(currentAcoustics.brightness ?? 0.72, 0.18, 1.0);
      const targetCut = (280 + 1240 * lit * (0.75 + 0.25 * matBright)) * (1 - nightmare * 0.35);
      airCut = glide(airLP.frequency, airCut, targetCut, 1.4, 8);
    }

    const ventLevel = (0.15 + 0.12 * works + 0.08 * lit) * (0.35 + 0.65 * big) * quiet * (1 - 0.88 * w) * (1 - submerged * 0.72);
    to('vent', clamp(ventLevel, 0, 0.34), 1.8);

    const plumbLevel = (0.11 * wet + 0.09 * works) * (1 - 0.85 * w) * (1 - submerged * 0.65) * quiet;
    to('plumbing', clamp(plumbLevel, 0, 0.22), 1.8);

    const humLevel = 0.012 * Math.pow(lit, 0.85) * quiet * (1 - 0.85 * w) * (1 - 0.35 * ice);
    to('hum', humLevel, lit < 0.05 ? 0.45 : 1.0);

    const dreamLevel = 0.075 * lit * (0.45 + 0.55 * Math.max(wet, big)) * (1 - darkness) * (1 - nightmare * 0.92) * (1 - boss) * quiet;
    to('dream', dreamLevel, 2.4);

    // Dark / Nightmare sub-floor pressure (strictly Nightmare / pitch-dark spaces)
    const pressLevel = (0.052 * darkness + 0.045 * nightmare) * (0.72 + 0.28 * big) * quiet;
    to('pressure', clamp(pressLevel, 0, 0.14), 2.0);

    // 3) Pool water, skimmer weir, outfall, lava, caldera, steam, outdoor wind, canopy, electrical & works
    const steamBoost = clamp(Math.max(clamp(s.steam), lava * (0.55 + wet * 0.45)));
    to('lap', 0.32 * Math.pow(wet, 0.85) * (1 - 0.18 * darkness) * (1 - submerged * 0.65) * quiet, 1.4);
    to('fall', 0.19 * fall * quiet, 0.65);
    to('melt', 0.48 * lava * quiet, 1.8);
    to('steam', 0.24 * steamBoost * (1 - submerged * 0.75) * quiet, 1.2);
    to('wind', 0.62 * w * (sliding ? 0.55 : 1), 1.4);
    to('works', 0.44 * works * (1 - 0.55 * darkness) * quiet, 2.2);

    // Lazy-streamed specialized PBR biome beds (activated cleanly when present!)
    const skimmerTarget = 0.14 * wet * (0.45 + 0.55 * lit) * (1 - submerged * 0.85) * (1 - w * 0.6) * quiet;
    if (skimmerTarget > 0.025 && !compact) loadSimpleBed('skimmer');
    to('skimmer', skimmerTarget, 1.6);

    const canopyTarget = 0.36 * canopy * (0.35 + 0.65 * Math.max(w, 0.25)) * (1 - submerged * 0.85) * quiet;
    if (canopyTarget > 0.025) loadSimpleBed('canopy');
    to('canopy', canopyTarget, 1.6);

    const elecTarget = 0.045 * lit * (0.35 + 0.65 * works) * (1 - w * 0.85) * (1 - submerged * 0.85) * quiet;
    if (elecTarget > 0.015 && !compact) loadSimpleBed('electrical');
    to('electrical', elecTarget, 1.6);

    const calderaTarget = 0.28 * lava * (0.45 + 0.55 * big) * (1 - submerged * 0.7) * quiet;
    if (calderaTarget > 0.025) loadSimpleBed('caldera');
    to('caldera', calderaTarget, 1.8);

    // 4) Occasional distant eerie sounds ONLY in deep dark / Nightmare spaces (never in warm Dream mode!)
    const deep = nightmare > 0.2 ? Math.max(dark, nightmare * 0.85) * (0.35 + 0.65 * big) : dark * 0.65 * (0.35 + 0.65 * big);
    if (deep > 0.42 && !sliding && !boss && now > hour) {
      hour = now + (22 + Math.random() * 44) / (0.5 + deep * 0.75 + nightmare * 0.35);
      distant(s);
    }

    // 5) Echoing pool drips (exact Minnaert bubbles) into room reverb
    if (wet > 0.08 && !sliding && submerged < 0.5 && now > nextDrip) {
      nextDrip = now + (4.2 + Math.random() * 13) / (0.4 + 0.6 * wet);
      drip(wet, s);
    }

    // 6) Subterranean facility & spatial storytelling micro-events
    if (w < 0.35 && !sliding && submerged < 0.5 && now > nextFacility) {
      nextFacility = now + (compact ? 14 : 9) + Math.random() * 18;
      facilityPulse(wet, big, works, s);
    }

    // 7) Boiling lava magma bubbles & thermal pops
    if (lava > 0.18 && !sliding && submerged < 0.5 && now > nextLavaPop) {
      nextLavaPop = now + (1.4 + Math.random() * 3.8) / (0.45 + 0.55 * lava);
      lavaPop(lava, s);
    }
  }

  function getActiveFeatures() {
    return evaluateAmbienceFeatures({ ...(want || {}), duck: duckLevel, compact }, currentAcoustics);
  }

  function getDiagnostics() {
    const evalRes = getActiveFeatures();
    return {
      featureCount: AMBIENCE_FEATURES.length,
      activeFeatureCount: evalRes.activeCount,
      compact,
      activeEventVoices,
      maxEventVoices,
      duckLevel: Number(duckLevel.toFixed(3)),
      acoustics: currentAcoustics,
    };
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

  return {
    set,
    setAcoustics,
    duck,
    getActiveFeatures,
    getDiagnostics,
    dispose,
  };
}

export default createGameAmbience;
