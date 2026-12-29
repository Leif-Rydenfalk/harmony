// Aetherplant Public Composer, Instrument & Preset API (v1.0)
// Clean, zero-dependency programmatic API for agents, composers, and games (e.g. Emberwild).

import * as wasm from './wasm.js';
import {
  ORCHESTRA_INSTRUMENTS,
  loadManifest,
  renderHybridNote,
  renderOrchestraTrackOffline,
} from './orchestra-sampler.js';
import { toMidi, STUDIO_PRESETS, createComposition } from './composer.js';
import { ORCHESTRA_TRACKS } from './orchestra-tracks.js';
import { REALM_TRACKS } from './realm-tracks.js';
import { FULL_SONGS } from './full-songs.js';
import { JAZZ_MOLL_TRACKS } from './jazz-moll-tracks.js';
import { PRESETS, packParams64 } from './presets.js';
import {
  PBR_ACOUSTIC_MATERIALS,
  PBR_MATERIAL_NAMES,
  resolvePbrMaterial,
  minnaertFrequency,
  minnaertRadiusMm,
  underwaterCutoffHz,
  paHornEqGain,
  processHadamardLongHall,
  solveRoomAcoustics,
  computeImageSourceReflections,
  computeChamberEchoTaps,
  synthesizePbrImpulseResponse,
  createPbrIrCache,
  createPbrConvolverRig,
  computeOcclusion,
  applyOcclusionToNodes,
  readyBloodDsp,
  isBloodDspReady,
  getBloodDspSync,
} from './pbr-acoustics.js';
import { createGameSfx, createMasterCeiling, computeSpatialFromListener, SFX_CATALOG } from './game-sfx.js';
import {
  createGameAmbience,
  createBufferMaker,
  AMBIENCE_RECIPES,
  AMBIENCE_FEATURES,
  AMBIENCE_FEATURE_DOMAINS,
  AMBIENCE_FEATURE_MAP,
  evaluateAmbienceFeatures,
} from './game-ambience.js';
import {
  createGameMusic,
  makeMusic,
  MUSIC_THEMES,
  createDiegeticSpeakerMusic,
  DIEGETIC_SPEAKER_DEFAULTS,
} from './game-music.js';

export const ALL_TRACKS = { ...JAZZ_MOLL_TRACKS, ...FULL_SONGS, ...REALM_TRACKS, ...ORCHESTRA_TRACKS };

/**
 * Render a single note from any 1:1 Studio Preset OR classic Rust/WASM synth preset.
 */
export async function renderPresetNote(presetName, note, durSec = 2.0, opts = {}) {
  await wasm.ready();
  const midi = toMidi(note);
  if (STUDIO_PRESETS[presetName]) {
    const p = STUDIO_PRESETS[presetName];
    return renderHybridNote(p.inst, midi, durSec, {
      sr: opts.sr || 44100,
      vel: opts.vel ?? 0.84,
      drive: opts.drive ?? p.drive,
      hybridSynthMix: opts.hybridSynthMix ?? p.hybridSynthMix,
      pan: opts.pan ?? p.pan,
      ...opts,
    });
  }
  if (ORCHESTRA_INSTRUMENTS[presetName]) {
    return renderHybridNote(presetName, midi, durSec, opts);
  }
  if (PRESETS[presetName]) {
    const p64 = packParams64(PRESETS[presetName]);
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    return wasm.renderVoice(p64, opts.sr || 44100, freq, durSec, opts.vel ?? 0.84, opts.seed ?? 42);
  }
  throw new Error(`Unknown preset: ${presetName}`);
}

/**
 * List all available tracks filtered by biome ('overworld' | 'cave' | 'nether' | 'end' | 'all').
 */
export function getTracksByBiome(biome = 'all') {
  const all = Object.values(ALL_TRACKS);
  if (!biome || biome === 'all') return all;
  return all.filter((t) => (t.biome || 'overworld') === biome);
}

export const VOCAL_ANIMAL_KINDS = [
  'Angelic Choir Aah', 'Dark Choir Ooh', 'Nordic Throat Chant', 'Ghost Whisper',
  'Wolf Howl', 'Raven / Crow Caw', 'Owl Hoot', 'Bear / Beast Growl',
  'Deep Leviathan / Whale Call', 'Dragon / Warden Roar',
];

export const applyChainedConvolution = wasm.applyChainedConvolution;
export const applyAutoTune = wasm.applyAutoTune;
export const renderVocalAnimal = wasm.renderVocalAnimal;

export {
  wasm,
  toMidi,
  STUDIO_PRESETS,
  createComposition,
  ORCHESTRA_INSTRUMENTS,
  ORCHESTRA_TRACKS,
  REALM_TRACKS,
  PRESETS,
  loadManifest,
  renderHybridNote,
  renderOrchestraTrackOffline,
  PBR_ACOUSTIC_MATERIALS,
  PBR_MATERIAL_NAMES,
  resolvePbrMaterial,
  minnaertFrequency,
  minnaertRadiusMm,
  underwaterCutoffHz,
  paHornEqGain,
  processHadamardLongHall,
  solveRoomAcoustics,
  computeImageSourceReflections,
  computeChamberEchoTaps,
  synthesizePbrImpulseResponse,
  createPbrIrCache,
  createPbrConvolverRig,
  computeOcclusion,
  applyOcclusionToNodes,
  readyBloodDsp,
  isBloodDspReady,
  getBloodDspSync,
  createGameSfx,
  createMasterCeiling,
  computeSpatialFromListener,
  SFX_CATALOG,
  createGameAmbience,
  createBufferMaker,
  AMBIENCE_RECIPES,
  AMBIENCE_FEATURES,
  AMBIENCE_FEATURE_DOMAINS,
  AMBIENCE_FEATURE_MAP,
  evaluateAmbienceFeatures,
  createGameMusic,
  makeMusic,
  MUSIC_THEMES,
  createDiegeticSpeakerMusic,
  DIEGETIC_SPEAKER_DEFAULTS,
};
