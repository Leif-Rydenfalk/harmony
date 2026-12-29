// Emberwild-Compatible Procedural 24-Ray Fibonacci Acoustic Engine (harmony-audio@0.7.0)
// Accelerated by Pure Blood 0.0.26 WASM (`harmony-blood-dsp.wasm`) with seamless JS fallback.
// Mirrors emberwild/src/audio/acoustics.js so every Harmony sound, footstep, weapon,
// ambience, and rare diegetic PA speaker integrates seamlessly with real-time ray-traced reverb.

import { getBloodDspSync, MATERIAL_KEY_TO_INDEX } from './blood-dsp.js';

export const ABSORB = {
  stone: 0.08, duskstone: 0.06, cinder: 0.15, brick: 0.1, ice: 0.04, glass: 0.05, metal: 0.07, crystal: 0.05, bone: 0.15, cloudstone: 0.5,
  wood: 0.3, planks: 0.32, bamboo: 0.3,
  dirt: 0.55, sand: 0.6, gravel: 0.5, mud: 0.5, soulsilt: 0.6, fungal: 0.6,
  wool: 0.9, leaves: 0.8, moss: 0.8, snow: 0.85, grass: 0.6, plant: 0.7,
  water: 0.05, lava: 0.2, fire: 0.5,
};

const MAX = 24;
// 24 directions spread evenly over the unit sphere (Fibonacci lattice)
export const RAYS = Array.from({ length: 24 }, (_, i) => {
  const y = 1 - (i + 0.5) / 12;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const a = i * 2.399963;
  return [Math.cos(a) * r, y, Math.sin(a) * r];
});

// Cast 24 rays into any voxel world implementing get(x,y,z) -> material family string or null
export function probe(world, x, y, z) {
  let hits = 0, dsum = 0, asum = 0, upHits = 0, ups = 0;
  for (const [dx, dy, dz] of RAYS) {
    let hit = 0;
    for (let s = 1; s <= MAX * 2; s++) {
      const t = s * 0.5;
      const mat = world.get(x + dx * t, y + dy * t, z + dz * t);
      if (mat === undefined) break; // unloaded
      if (mat) { hit = t; asum += ABSORB[mat] ?? 0.3; break; }
    }
    if (dy > 0.3) { ups++; if (hit) upHits++; }
    if (hit) { hits++; dsum += hit; } else dsum += MAX;
  }
  const n = RAYS.length;
  let open = ups ? 1 - upHits / ups : 0;
  if (world.skyExposed) open = Math.max(open * 0.7, world.skyExposed(x, y, z) ? Math.max(open, 0.6) : 0);
  return { enclosure: hits / n, free: dsum / n, open, absorb: hits ? asum / hits : 1 };
}

// Sabine-like probe -> realistic reverb parameters (Blood 0.0.26 WASM accelerated)
export function reverbParams(p, { deep = 0 } = {}) {
  const dsp = getBloodDspSync();
  if (dsp) {
    const r = dsp.emberwildReverbParams(p, deep);
    if (r) return r;
  }
  const size = Math.max(1, p.free), refl = 1 - p.absorb;
  let decay = 0.18 + size * 0.185 * (0.28 + refl * refl * 1.72);
  decay *= 1 - p.open * 0.8;
  decay = Math.min(9.2, Math.max(0.15, decay * (1 + deep * 0.7)));
  const wet = Math.min(0.88, Math.max(0.0, Math.pow(p.enclosure, 1.45) * (1 - p.open * 0.90) * (0.26 + refl * 0.74) * 0.78 + deep * 0.16));
  const predelay = Math.min(0.11, size * 2 / 343.42);
  const damp = Math.max(700, 800 + 9200 * Math.pow(refl, 1.4) / (1 + size / 8) * (1 - deep * 0.45));
  return { decay, wet, predelay, damp };
}

// Built-in 3D Voxel Room Geometries for live raytracing experiments & testing
function boxWorld(mat, w, h, d, sky = false) {
  return {
    get(x, y, z) {
      x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
      if (y <= 60) return mat;
      if (!sky && y >= 60 + h) return mat;
      if (x <= -w || x >= w || z <= -d || z >= d) return mat;
      return null;
    },
    skyExposed: () => sky,
  };
}

// Procedural 3D Voxel Forest geometry: mossy grass floor, scattered oak trunks every ~5 blocks,
// leafy canopy overhead (y = 68..71) with dappled sky openings.
function forestWorld() {
  return {
    get(x, y, z) {
      const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
      if (iy <= 60) return (ix + iz) % 3 === 0 ? 'moss' : 'grass';
      // Scattered wooden tree trunks (spacing ~5 blocks, never right on listener at 0,0)
      const tx = ((ix % 5) + 5) % 5, tz = ((iz % 5) + 5) % 5;
      const isTrunk = tx === 2 && tz === 2 && (Math.abs(ix) > 1 || Math.abs(iz) > 1);
      if (isTrunk && iy > 60 && iy <= 70) return 'wood';
      // Dense leafy canopy overhead with small sky gaps
      if (iy >= 68 && iy <= 71 && ((ix * 7 + iz * 13) & 7) !== 0) return 'leaves';
      return null;
    },
    skyExposed: () => false, // dappled canopy overhead
  };
}

export const ACOUSTIC_ROOMS = {
  deepForest: {
    name: 'Deep Northern Forest (Trunks & Canopy)',
    desc: 'Moss floor, oak trunks every 5m, leafy canopy overhead — warm woody scatter & leaf damping',
    irPreset: 5, deep: 0, shimmer: 0.0,
    world: forestWorld(),
  },
  openMeadow: {
    name: 'Open Meadow (Outdoors)',
    desc: 'Open sky, soft grass floor — crisp & natural dry field',
    irPreset: 5, deep: 0, shimmer: 0.12,
    world: { get: (_x, y) => (Math.floor(y) <= 60 ? 'grass' : null), skyExposed: () => true },
  },
  woodCabin: {
    name: 'Wooden Cabin (Small)',
    desc: '6×4×6 oak planks — warm, intimate early reflections',
    irPreset: 3, deep: 0, shimmer: 0.08,
    world: boxWorld('planks', 3, 4, 3, false),
  },
  woolSanctuary: {
    name: 'Wool Sanctuary (Damped)',
    desc: 'Soft wool walls — absorbs highs, quiet & cozy',
    irPreset: 3, deep: 0, shimmer: 0.04,
    world: boxWorld('wool', 3, 4, 3, false),
  },
  stoneCavern: {
    name: 'Vast Stone Cavern',
    desc: '24×16×24 reflective stone — long, dark underground tail',
    irPreset: 4, deep: 0, shimmer: 0.15,
    world: boxWorld('stone', 12, 16, 12, false),
  },
  grandCathedral: {
    name: 'Grand Stone & Crystal Cathedral',
    desc: '36×28×36 marble/crystal hall — soaring heavenly acoustics',
    irPreset: 1, deep: 0.35, shimmer: 0.68,
    world: boxWorld('crystal', 18, 28, 18, false),
  },
  deepVault: {
    name: 'Deep Sealed Vault (Endless Space)',
    desc: 'Ancient duskstone abyss — vast 8s+ dark cosmic tail',
    irPreset: 0, deep: 1.0, shimmer: 0.82,
    world: boxWorld('duskstone', 16, 20, 16, false),
  },
};

export function measureRoom(roomKey) {
  const r = ACOUSTIC_ROOMS[roomKey] || ACOUSTIC_ROOMS.openMeadow;
  const p = probe(r.world, 0.5, 62.6, 0.5);
  const rp = reverbParams(p, { deep: r.deep });
  return { ...r, probe: p, reverb: rp };
}

// ============================================================================
// Physically Based Ray-Traced PBR Wall Material Acoustics (harmony-audio@0.5.0)
// Maps real surface roughness/gloss/material families to Sabine broadband absorption (alpha),
// high-frequency reflection cutoff (hfCutHz), specular brightness, and metallic modal ring.
// ============================================================================
export const PBR_MATERIALS = Object.freeze({
  glazed_tile: { alpha: 0.03, hfCutHz: 10200, brightness: 0.96, metalRing: 0.08, scatter: 0.12 },
  wet_tile:    { alpha: 0.025, hfCutHz: 11200, brightness: 1.00, metalRing: 0.10, scatter: 0.08 },
  water:       { alpha: 0.02, hfCutHz: 10800, brightness: 0.98, metalRing: 0.05, scatter: 0.15 },
  obsidian:    { alpha: 0.035, hfCutHz: 9200, brightness: 0.92, metalRing: 0.14, scatter: 0.10 },
  metal:       { alpha: 0.045, hfCutHz: 8400, brightness: 0.88, metalRing: 0.52, scatter: 0.18 },
  concrete:    { alpha: 0.065, hfCutHz: 6600, brightness: 0.74, metalRing: 0.04, scatter: 0.30 },
  stone:       { alpha: 0.08, hfCutHz: 5800, brightness: 0.68, metalRing: 0.02, scatter: 0.40 },
  brick:       { alpha: 0.11, hfCutHz: 5100, brightness: 0.62, metalRing: 0.00, scatter: 0.45 },
  wood:        { alpha: 0.24, hfCutHz: 3400, brightness: 0.42, metalRing: 0.00, scatter: 0.52 },
  foliage:     { alpha: 0.58, hfCutHz: 1750, brightness: 0.22, metalRing: 0.00, scatter: 0.85 },
  soil:        { alpha: 0.55, hfCutHz: 1950, brightness: 0.24, metalRing: 0.00, scatter: 0.78 },
  carpet:      { alpha: 0.72, hfCutHz: 1250, brightness: 0.14, metalRing: 0.00, scatter: 0.90 },
});

// Direct lookup for Dungeon/voxel PBR surface IDs (1..55) -> PBR acoustic family
export const DUNGEON_PBR_MAP = Object.freeze({
  1: 'concrete', 2: 'glazed_tile', 3: 'metal', 4: 'stone', 5: 'concrete',
  6: 'metal', 8: 'carpet', 9: 'wood', 12: 'stone', 16: 'wet_tile',
  17: 'glazed_tile', 18: 'wood', 19: 'brick', 23: 'obsidian', 24: 'metal',
  25: 'obsidian', 28: 'concrete', 29: 'concrete', 30: 'concrete', 31: 'concrete',
  32: 'carpet', 33: 'foliage', 34: 'soil', 35: 'glazed_tile', 36: 'obsidian',
  37: 'carpet', 38: 'carpet', 39: 'carpet', 40: 'stone', 41: 'glazed_tile',
  42: 'glazed_tile', 43: 'foliage', 44: 'stone', 45: 'brick', 46: 'metal',
  47: 'wet_tile', 48: 'concrete', 49: 'obsidian',
});

export function pbrAcousticOf(materialIdOrKey) {
  if (typeof materialIdOrKey === 'string') {
    return PBR_MATERIALS[materialIdOrKey] || PBR_MATERIALS.stone;
  }
  const fam = DUNGEON_PBR_MAP[materialIdOrKey | 0];
  return PBR_MATERIALS[fam] || PBR_MATERIALS.stone;
}

const _packedWallScratch = new Float32Array(64 * 6);
const _LEGACY_TO_PBR_IDX = Object.freeze({
  glazed_tile: MATERIAL_KEY_TO_INDEX.glazed_tile,
  wet_tile: MATERIAL_KEY_TO_INDEX.wet_tile,
  water: MATERIAL_KEY_TO_INDEX.water_surface,
  obsidian: MATERIAL_KEY_TO_INDEX.obsidian_glass,
  metal: MATERIAL_KEY_TO_INDEX.steel_plate,
  concrete: MATERIAL_KEY_TO_INDEX.concrete_raw,
  stone: MATERIAL_KEY_TO_INDEX.stone_ashlar,
  brick: MATERIAL_KEY_TO_INDEX.brick_unpainted,
  wood: MATERIAL_KEY_TO_INDEX.wood_oak,
  foliage: MATERIAL_KEY_TO_INDEX.foliage_canopy,
  soil: MATERIAL_KEY_TO_INDEX.soil_moss,
  carpet: MATERIAL_KEY_TO_INDEX.carpet_plush,
});

/**
 * Convert a ray-traced probe (walls: [[dist, absorb, dx, dy, dz, mat?]], enclosure, free, open, absorb)
 * into up to 6 stereo early-reflection taps + room material summary for real-time PBR reverb & close echoes.
 * Accelerated via Pure Blood 0.0.26 WASM when loaded; zero heavy allocations when reusing `out`.
 */
export function analyzeRaytracedProbe(p, right = [1, 0], out = null) {
  const res = out || {
    roomSize: 16,
    absorb: 0.1,
    enclosure: 0.7,
    open: 0,
    hfCutHz: 6200,
    metalRing: 0,
    brightness: 0.7,
    taps: [],
  };
  if (!p || typeof p !== 'object') return res;

  const rx = Array.isArray(right) ? (Number(right[0]) || 1) : 1;
  const rz = Array.isArray(right) ? (Number(right.length >= 3 ? right[2] : right[1]) || 0) : 0;
  const rLen = Math.hypot(rx, rz) || 1;
  const nx = rx / rLen, nz = rz / rLen;

  const walls = Array.isArray(p.walls) ? p.walls : [];
  const dsp = getBloodDspSync();
  if (dsp) {
    const cnt = Math.min(64, walls.length);
    for (let i = 0; i < cnt; i++) {
      const w = walls[i];
      const o = i * 6;
      _packedWallScratch[o] = Number(w[0]) || 0;
      _packedWallScratch[o + 1] = w[1] != null ? Number(w[1]) : -1;
      _packedWallScratch[o + 2] = Number(w[2]) || 0;
      _packedWallScratch[o + 3] = Number(w[3]) || 0;
      _packedWallScratch[o + 4] = Number(w[4]) || 0;
      let matIdx = -1;
      if (w[5] != null) {
        if (typeof w[5] === 'number') matIdx = dsp.dungeonMatIndex(w[5] | 0);
        else if (typeof w[5] === 'string') {
          const k = w[5].trim().toLowerCase();
          matIdx = MATERIAL_KEY_TO_INDEX[k] ?? _LEGACY_TO_PBR_IDX[k] ?? -1;
        }
      }
      _packedWallScratch[o + 5] = matIdx;
    }
    const solved = dsp.analyzeProbeWalls(
      _packedWallScratch,
      cnt,
      nx,
      nz,
      Number(p.enclosure ?? 0.7),
      Number(p.free ?? 8),
      Number(p.open ?? 0),
      Number(p.absorb ?? 0.12),
    );
    if (solved) {
      res.roomSize = solved.roomSize;
      res.absorb = solved.absorb;
      res.enclosure = solved.enclosure;
      res.open = solved.open;
      res.hfCutHz = solved.hfCutHz;
      res.metalRing = solved.metalRing;
      res.brightness = solved.brightness;
      res.taps.length = 0;
      const tapLim = Math.min(6, solved.taps.length);
      for (let i = 0; i < tapLim; i++) res.taps.push(solved.taps[i]);
      return res;
    }
  }

  res.roomSize = Math.max(3, Math.min(90, (Number(p.free) || 8) * 1.9));
  res.absorb = Math.max(0.02, Math.min(0.95, Number(p.absorb ?? 0.12)));
  res.enclosure = Math.max(0, Math.min(1, Number(p.enclosure ?? 0.7)));
  res.open = Math.max(0, Math.min(1, Number(p.open ?? 0)));

  let cutSum = 0, metalSum = 0, brightSum = 0, matCount = 0;
  res.taps.length = 0;

  if (walls.length) {
    let validCount = 0;
    for (let i = 0; i < walls.length; i++) if (walls[i][0] >= 0.65) validCount++;
    const step = Math.max(1, Math.floor(validCount / 6));
    let seen = 0;
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      const d = Number(w[0]) || 0;
      if (d < 0.65) continue;
      const matProp = w[5] != null ? pbrAcousticOf(w[5]) : null;
      const alpha = matProp ? matProp.alpha : Math.max(0.02, Math.min(0.95, Number(w[1] ?? res.absorb)));
      const hfCut = matProp
        ? matProp.hfCutHz
        : Math.max(1000, Math.min(11500, 1100 + 9600 * Math.pow(1 - alpha, 1.45)));
      const metal = matProp ? matProp.metalRing : 0;
      const bright = matProp ? matProp.brightness : (1 - alpha);

      cutSum += hfCut;
      metalSum += metal;
      brightSum += bright;
      matCount++;

      if (seen % step === 0 && res.taps.length < 6) {
        const dt = (2 * d) / 343 + 0.0008 * res.taps.length;
        if (dt <= 0.24) {
          const dx = Number(w[2]) || 0;
          const dz = Number(w[4]) || 0;
          const pan = Math.max(-0.92, Math.min(0.92, (dx * nx + dz * nz) * 0.92));
          const gain = ((1 - alpha) * res.enclosure * (1 - 0.65 * res.open)) / (1 + d / 6.5);
          // Air absorption further darkens distant walls
          const tapCut = Math.max(850, hfCut * Math.exp(-d / 28));
          res.taps.push({ dt, pan, gain, hfCut: tapCut, metal, dist: d, alpha });
        }
      }
      seen++;
    }
  }

  if (matCount > 0) {
    res.hfCutHz = cutSum / matCount;
    res.metalRing = metalSum / matCount;
    res.brightness = brightSum / matCount;
  } else {
    res.hfCutHz = Math.max(1000, 1200 + 9200 * Math.pow(1 - res.absorb, 1.4));
    res.metalRing = 0;
    res.brightness = 1 - res.absorb;
  }
  return res;
}
