// Harmony 0.8.0 Pure Blood 0.0.26 WASM Acoustic, Reverb, 3D Spatial & PA Orchestra Loader
// Zero-dependency Browser + Node ESM bridge with instant sync boot in Node and non-blocking streaming boot in browsers.

// 0.8 adds two scalar exports. The 0.7 buffer layouts and signatures are unchanged.
export const EXPECTED_ABI_VERSION = 0x00070000;
export const DEFAULT_WASM_URL = new URL('./harmony-blood-dsp.wasm', import.meta.url);

export const MATERIAL_KEYS_ORDERED = Object.freeze([
  'glazed_tile', 'wet_tile', 'water_surface', 'concrete_raw', 'concrete_wet',
  'stone_ashlar', 'stone_rough', 'marble_polished', 'obsidian_glass', 'crystal_quartz',
  'brick_unpainted', 'plaster_drywall', 'steel_plate', 'galvanized_duct', 'aluminum_grate',
  'copper_pipe', 'fiberglass_tube', 'tempered_glass', 'ice_glacial', 'snow_packed',
  'wood_oak', 'wood_hollow', 'carpet_plush', 'acoustic_foam', 'foliage_canopy',
  'soil_moss', 'sand_gravel', 'basalt_lava',
]);

export const MATERIAL_KEY_TO_INDEX = Object.freeze(
  Object.fromEntries(MATERIAL_KEYS_ORDERED.map((k, i) => [k, i]))
);

let _instance = null;
let _loadPromise = null;

function isNodeEnv() {
  return typeof process !== 'undefined' && Boolean(process.versions?.node);
}

function tryLoadSyncNode(src = DEFAULT_WASM_URL) {
  if (!isNodeEnv() || typeof process.getBuiltinModule !== 'function') return null;
  try {
    const fs = process.getBuiltinModule('node:fs');
    const url = src instanceof URL ? src : new URL(String(src), import.meta.url);
    if (url.protocol !== 'file:') return null;
    const bytes = fs.readFileSync(url);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod, {});
    return wrapBloodDsp(inst);
  } catch {
    return null;
  }
}

async function instantiateAsync(src = DEFAULT_WASM_URL) {
  if (src instanceof WebAssembly.Module) return WebAssembly.instantiate(src, {});
  if (src instanceof ArrayBuffer || ArrayBuffer.isView(src)) {
    return (await WebAssembly.instantiate(src, {})).instance;
  }
  const url = src instanceof URL ? src : new URL(String(src), import.meta.url);
  if (url.protocol === 'file:') {
    const { readFile } = await import('node:fs/promises');
    return (await WebAssembly.instantiate(await readFile(url), {})).instance;
  }
  if (typeof WebAssembly.instantiateStreaming === 'function') {
    try {
      return (await WebAssembly.instantiateStreaming(fetch(url), {})).instance;
    } catch {}
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  return (await WebAssembly.instantiate(await res.arrayBuffer(), {})).instance;
}

// A service worker may still be serving the 0.7 binary after a JS update.
// Use the same kernels for an older module and for a browser without WASM.
export function chamberEchoGainJs(span, alphaA, alphaB, scatterA, scatterB, lap) {
  const keep = loss => Math.max(0, Math.min(1, 1 - loss));
  const n = Math.max(1, Math.min(8, lap | 0));
  const path = 2 * Math.max(1.2, Math.min(160, span)) * n;
  const energy = keep(alphaA) * keep(scatterA) * keep(alphaB) * keep(scatterB);
  return energy ** (n / 2) / (1 + 0.18 * path);
}

export function underwaterCutoffHzJs(amount, airHz) {
  const air = Math.max(360, Math.min(20000, airHz));
  return air * (360 / air) ** Math.max(0, Math.min(1, amount));
}

export function wrapBloodDsp(instance) {
  const e = instance.exports;
  if (typeof e.__wasm_call_ctors === 'function') e.__wasm_call_ctors();

  const abi = e.hb_abi_version() >>> 0;
  if (abi !== EXPECTED_ABI_VERSION) {
    throw new Error(`harmony-blood-dsp ABI mismatch: got 0x${abi.toString(16)}, expected 0x${EXPECTED_ABI_VERSION.toString(16)}`);
  }

  // Always refresh typed-array views whenever WASM linear memory grows!
  let cachedBuf = null;
  let cachedF32 = null;
  const f32View = () => {
    if (e.memory.buffer !== cachedBuf) {
      cachedBuf = e.memory.buffer;
      cachedF32 = new Float32Array(cachedBuf);
    }
    return cachedF32;
  };

  const allocBytes = (bytes) => {
    const ptr = e.blood_alloc(bytes | 0, 16) >>> 0;
    if (ptr === 0) throw new Error(`harmony-blood-dsp blood_alloc(${bytes}) failed`);
    return ptr;
  };
  const freeBytes = (ptr, bytes) => {
    if (ptr && typeof e.blood_free === 'function') {
      e.blood_free(ptr | 0, bytes | 0);
    }
  };

  // Pre-allocate small reusable scratch buffers (zero per-call malloc churn on hot loops!)
  const OUT_BYTES = 64 * 4;
  const WALLS_BYTES = 64 * 6 * 4;
  const TAPS_BYTES = 32 * 8 * 4;
  const MODES_BYTES = 4 * 3 * 4;
  const outPtr = allocBytes(OUT_BYTES);
  const wallsPtr = allocBytes(WALLS_BYTES);
  const tapsPtr = allocBytes(TAPS_BYTES);
  const modesPtr = allocBytes(MODES_BYTES);

  const counters = {
    solveCalls: 0,
    occlusionCalls: 0,
    spatialCalls: 0,
    probeCalls: 0,
    irCalls: 0,
    fdnCalls: 0,
    paPhraseCalls: 0,
  };

  return {
    raw: e,
    abiVersion: () => abi,
    materialCount: () => e.hb_material_count() | 0,
    dungeonMatIndex: (id) => e.hb_dungeon_mat_index(id | 0) | 0,
    materialProp: (matIdx, propIdx) => e.hb_material_prop(matIdx | 0, propIdx | 0),
    fibonacciRay: (idx) => [
      e.hb_fibonacci_ray(idx | 0, 0),
      e.hb_fibonacci_ray(idx | 0, 1),
      e.hb_fibonacci_ray(idx | 0, 2),
    ],
    minnaertFrequency: (radiusMm, depthM = 0) => e.hb_minnaert_freq(radiusMm, depthM),
    minnaertRadiusMm: (freqHz, depthM = 0) => e.hb_minnaert_radius_mm(freqHz, depthM),
    chamberEchoGain: e.hb_chamber_echo_gain ?? chamberEchoGainJs,
    underwaterCutoffHz: e.hb_underwater_cutoff_hz ?? underwaterCutoffHzJs,
    paHornEqGain: (freqHz, hornResHz = 1350, distanceM = 6, wallLossHiDb = 0) =>
      e.hb_pa_horn_eq_gain(freqHz, hornResHz, distanceM, wallLossHiDb),

    emberwildReverbParams(p, deep = 0) {
      const n = e.hb_emberwild_reverb_params(p.enclosure, p.free, p.open, p.absorb, deep, outPtr);
      if (n < 4) return null;
      const view = f32View();
      const base = outPtr >>> 2;
      return {
        decay: view[base],
        wet: view[base + 1],
        predelay: view[base + 2],
        damp: view[base + 3],
      };
    },

    solveRoomAcoustics(w, h, d, aLo, aMid, aHi, scatter, open, enclosure, submerged, deep, tempC, humidity) {
      counters.solveCalls++;
      const n = e.hb_solve_room_acoustics(w, h, d, aLo, aMid, aHi, scatter, open, enclosure, submerged, deep, tempC, humidity, outPtr);
      if (n < 16) return null;
      const view = f32View();
      const b = outPtr >>> 2;
      return {
        volume: view[b],
        surfaceArea: view[b + 1],
        meanFreePath: view[b + 2],
        speedOfSound: view[b + 3],
        alphaLow: view[b + 4],
        alphaMid: view[b + 5],
        alphaHigh: view[b + 6],
        rt60Low: view[b + 7],
        rt60Mid: view[b + 8],
        rt60High: view[b + 9],
        sabineRt60Mid: view[b + 10],
        criticalDistance: view[b + 11],
        schroederFreqHz: view[b + 12],
        flutterRisk: view[b + 13],
        predelaySec: view[b + 14],
        wetMix: view[b + 15],
      };
    },

    computeOcclusion(wallPairs, diffraction, submerged, distanceM) {
      counters.occlusionCalls++;
      const count = Math.min(32, wallPairs.length);
      const view = f32View();
      const wb = wallsPtr >>> 2;
      for (let i = 0; i < count; i++) {
        view[wb + i * 2] = wallPairs[i][0];
        view[wb + i * 2 + 1] = wallPairs[i][1];
      }
      const n = e.hb_compute_occlusion(count > 0 ? wallsPtr : 0, count, diffraction, submerged, distanceM, outPtr);
      if (n < 13) return null;
      const ov = f32View();
      const b = outPtr >>> 2;
      return {
        occluded: ov[b] > 0.5,
        gain: ov[b + 1],
        lowpassHz: ov[b + 2],
        lowpassQ: ov[b + 3],
        lowShelfDb: ov[b + 4],
        highShelfDb: ov[b + 5],
        effLowDb: ov[b + 6],
        effMidDb: ov[b + 7],
        effHighDb: ov[b + 8],
        tLow: ov[b + 9],
        tMid: ov[b + 10],
        tHigh: ov[b + 11],
        wetLeak: ov[b + 12],
      };
    },

    spatial3d(sx, sy, sz, lx, ly, lz, rx, ry, rz, maxDist, rolloff, nearSpan, maxPan, baseCut, minCut, airHalfDist, occLp) {
      counters.spatialCalls++;
      const n = e.hb_spatial_3d(
        sx, sy, sz, lx, ly, lz, rx, ry, rz,
        maxDist, rolloff, nearSpan, maxPan, baseCut, minCut, airHalfDist, occLp, outPtr
      );
      if (n < 6) return null;
      const ov = f32View();
      const b = outPtr >>> 2;
      return {
        pan: ov[b],
        lp: ov[b + 1],
        gain: ov[b + 2],
        dist: ov[b + 3],
        roomBoost: ov[b + 4],
        itdSec: ov[b + 5],
      };
    },

    analyzeProbeWalls(packedWalls, wallCount, rightX, rightZ, enclosure, free, open, fallbackAbsorb) {
      counters.probeCalls++;
      const count = Math.min(64, wallCount | 0);
      const view = f32View();
      const wb = wallsPtr >>> 2;
      const total = count * 6;
      for (let i = 0; i < total; i++) view[wb + i] = packedWalls[i];
      const tapCount = e.hb_analyze_probe_walls(
        count > 0 ? wallsPtr : 0, count, rightX, rightZ, enclosure, free, open, fallbackAbsorb, outPtr, tapsPtr
      );
      if (tapCount < 0) return null;
      const ov = f32View();
      const sb = outPtr >>> 2;
      const tb = tapsPtr >>> 2;
      const taps = [];
      for (let i = 0; i < tapCount; i++) {
        const o = tb + i * 7;
        taps.push({
          dt: ov[o],
          pan: ov[o + 1],
          gain: ov[o + 2],
          hfCut: ov[o + 3],
          metal: ov[o + 4],
          dist: ov[o + 5],
          alpha: ov[o + 6],
        });
      }
      return {
        roomSize: ov[sb],
        absorb: ov[sb + 1],
        enclosure: ov[sb + 2],
        open: ov[sb + 3],
        hfCutHz: ov[sb + 4],
        metalRing: ov[sb + 5],
        brightness: ov[sb + 6],
        taps,
      };
    },

    hadamardFdnProcess(left, right, sr, rt60, wet, dampHz = 4200, modDepth = 0.45) {
      counters.fdnCalls++;
      const n = Math.min(left.length, right.length, 524288);
      if (n <= 0) return 0;
      const bytes = n * 4;
      const lPtr = allocBytes(bytes);
      const rPtr = allocBytes(bytes);
      try {
        let view = f32View();
        view.set(left.subarray(0, n), lPtr >>> 2);
        view.set(right.subarray(0, n), rPtr >>> 2);
        const done = e.hb_hadamard_fdn_process(lPtr, rPtr, n, sr, rt60, wet, dampHz, modDepth);
        if (done > 0) {
          view = f32View();
          left.set(view.subarray(lPtr >>> 2, (lPtr >>> 2) + done));
          right.set(view.subarray(rPtr >>> 2, (rPtr >>> 2) + done));
        }
        return done;
      } finally {
        freeBytes(rPtr, bytes);
        freeBytes(lPtr, bytes);
      }
    },

    synthPbrIr(params16, taps, modes, nSamples, seed = 0x50425236) {
      counters.irCalls++;
      const n = Math.max(256, Math.min(384000, nSamples | 0));
      const bytes = n * 4;
      const outLPtr = allocBytes(bytes);
      const outRPtr = allocBytes(bytes);
      try {
        let view = f32View();
        const pb = outPtr >>> 2;
        for (let i = 0; i < 16; i++) view[pb + i] = params16[i];

        const tCnt = Math.min(32, taps.length);
        const tb = tapsPtr >>> 2;
        for (let i = 0; i < tCnt; i++) {
          const t = taps[i];
          const o = tb + i * 8;
          view[o] = t.delaySec;
          view[o + 1] = t.itdSec;
          view[o + 2] = t.pan;
          view[o + 3] = t.gain;
          view[o + 4] = t.reflLow;
          view[o + 5] = t.reflMid;
          view[o + 6] = t.reflHigh;
          view[o + 7] = t.metalRing || 0;
        }

        const mCnt = Math.min(3, modes.length);
        const mb = modesPtr >>> 2;
        for (let i = 0; i < mCnt; i++) {
          const m = modes[i];
          const o = mb + i * 3;
          view[o] = m.freqHz;
          view[o + 1] = m.bandwidthHz;
          view[o + 2] = m.weight;
        }

        const done = e.hb_synth_pbr_ir(
          outPtr, tCnt > 0 ? tapsPtr : 0, tCnt, mCnt > 0 ? modesPtr : 0, mCnt,
          outLPtr, outRPtr, n, seed >>> 0
        );
        if (done <= 0) return null;
        view = f32View();
        const L = new Float32Array(done);
        const R = new Float32Array(done);
        L.set(view.subarray(outLPtr >>> 2, (outLPtr >>> 2) + done));
        R.set(view.subarray(outRPtr >>> 2, (outRPtr >>> 2) + done));
        return [L, R];
      } finally {
        freeBytes(outRPtr, bytes);
        freeBytes(outLPtr, bytes);
      }
    },

    renderPaPhrase(nSamples, sr, phraseKind = 0, rootHz = 146.832, rt60Sec = 2.4, paDrive = 1.25, seed = 0xA11CE777) {
      counters.paPhraseCalls++;
      const n = Math.max(512, Math.min(384000, nSamples | 0));
      const bytes = n * 4;
      const outLPtr = allocBytes(bytes);
      const outRPtr = allocBytes(bytes);
      try {
        const done = e.hb_render_pa_phrase(
          outLPtr, outRPtr, n, sr, phraseKind | 0, rootHz, rt60Sec, paDrive, seed >>> 0
        );
        if (done <= 0) return null;
        const view = f32View();
        const L = new Float32Array(done);
        const R = new Float32Array(done);
        L.set(view.subarray(outLPtr >>> 2, (outLPtr >>> 2) + done));
        R.set(view.subarray(outRPtr >>> 2, (outRPtr >>> 2) + done));
        return [L, R];
      } finally {
        freeBytes(outRPtr, bytes);
        freeBytes(outLPtr, bytes);
      }
    },

    stats: () => ({ abiVersion: `0x${abi.toString(16).padStart(8, '0')}`, active: true, ...counters }),
  };
}

export async function loadBloodDsp(src = DEFAULT_WASM_URL) {
  if (src === DEFAULT_WASM_URL && _instance) return _instance;
  const wrapped = wrapBloodDsp(await instantiateAsync(src));
  if (src === DEFAULT_WASM_URL) _instance = wrapped;
  return wrapped;
}

export function readyBloodDsp(src = DEFAULT_WASM_URL) {
  if (src === DEFAULT_WASM_URL && _instance) return Promise.resolve(_instance);
  if (src === DEFAULT_WASM_URL) {
    _loadPromise ??= loadBloodDsp(src).catch(() => null);
    return _loadPromise;
  }
  return loadBloodDsp(src).catch(() => null);
}

export function getBloodDspSync() {
  return _instance;
}

export function isBloodDspReady() {
  return Boolean(_instance);
}

// Instant synchronous boot in Node (zero startup latency for tests & offline synthesis),
// non-blocking streaming boot in browsers (never stalls game boot if offline).
_instance = tryLoadSyncNode(DEFAULT_WASM_URL);
if (!_instance && typeof fetch === 'function') {
  readyBloodDsp(DEFAULT_WASM_URL);
}

export default {
  EXPECTED_ABI_VERSION,
  DEFAULT_WASM_URL,
  MATERIAL_KEYS_ORDERED,
  MATERIAL_KEY_TO_INDEX,
  wrapBloodDsp,
  loadBloodDsp,
  readyBloodDsp,
  getBloodDspSync,
  isBloodDspReady,
};
