// Offline 48 kHz PCM/DSP Spectral, Transient, Loudness & Round-Robin Variation Audit
// Renders actual PCM audio from web/js/game-sfx.js + createMasterCeiling through OfflineAudioContext.
import { OfflineAudioContext, analyzePcm, measureVariation } from './offline-audio.mjs';
import { createGameSfx, createMasterCeiling } from '../web/js/game-sfx.js';

const FAST = process.argv.includes('--fast');
const SR = FAST ? 24000 : 48000;

// Reuse one OfflineAudioContext per cue batch so noiseCache in game-sfx.js is built ONCE (50x faster!)
const sharedCtx = new OfflineAudioContext({ sampleRate: SR });
const sharedCeiling = createMasterCeiling(sharedCtx);
sharedCeiling.output.connect(sharedCtx.destination);
const sharedRoom = sharedCtx.createGain();
sharedRoom.connect(sharedCeiling.input);
const sharedSfx = createGameSfx(sharedCtx, sharedRoom, sharedCeiling.input, { maxVoices: 32, seed: 101 });

function renderCue(cue, { dur = 0.85, vol = 0.9, takes = 1 } = {}) {
  const nTakes = FAST ? Math.min(takes, 3) : takes;
  const results = [];
  for (let k = 0; k < nTakes; k++) {
    // Advance a tiny gap past MIN_GAP and let previous voices finish cleanly
    sharedCtx.render(0.22);
    sharedSfx.play(cue, vol);
    const [L, R] = sharedCtx.render(dur);
    const metrics = analyzePcm(L, R, SR);
    results.push({ L, R, metrics });
  }
  return results;
}

// Tail energy ratio: measures energy in 120ms..700ms vs 0..120ms (chamber echo/reverb presence!)
function tailEchoRatio(L, R, sr) {
  const split = Math.floor(0.12 * sr);
  const end = Math.min(L.length, Math.floor(0.75 * sr));
  let eHead = 0, eTail = 0;
  for (let i = 0; i < Math.min(split, L.length); i++) eHead += 0.5 * (L[i] * L[i] + R[i] * R[i]);
  for (let i = split; i < end; i++) eTail += 0.5 * (L[i] * L[i] + R[i] * R[i]);
  return Math.sqrt((eTail / Math.max(1, end - split)) / (eHead / Math.max(1, split) + 1e-12));
}

const SUITE = [
  // Footsteps (4 takes for variation!)
  ['st_tile',   0.45, 0.75, 4],
  ['st_wet',    0.50, 0.75, 4],
  ['st_stone',  0.45, 0.75, 4],
  ['st_metal',  0.50, 0.75, 4],
  ['st_carpet', 0.45, 0.75, 4],
  ['st_grass',  0.45, 0.75, 4],
  // Water & Slides
  ['splash',      0.95, 0.90, 3],
  ['slide_enter', 0.85, 0.90, 2],
  ['slide_exit',  1.15, 0.95, 2],
  ['submerge',    0.85, 0.90, 2],
  ['emerge',      0.75, 0.90, 2],
  ['wade',        0.65, 0.80, 3],
  ['swim_stroke', 0.65, 0.85, 3],
  ['tread_water', 0.55, 0.75, 2],
  ['drip',        0.55, 0.80, 3],
  // Breathing (Leif priority!)
  ['pant',        0.95, 0.80, 3],
  ['swim_breath', 0.95, 0.85, 2],
  ['hbreath',     2.40, 0.85, 2],
  // Ladders
  ['ladder_climb', 0.45, 0.80, 4],
  // Weapons & Combat (Leif: VERY VERY LOUD + CLOSE + CHAMBER ECHOES!)
  ['gun0',       0.95, 1.00, 3],
  ['gun1',       1.15, 1.00, 3],
  ['gun2',       0.85, 1.00, 3],
  ['gun3',       1.15, 1.00, 2],
  ['boom',       1.45, 1.00, 2],
  ['melee',      0.55, 0.90, 2],
  ['axe_swing',  0.60, 0.90, 2],
  ['melee_hit',  0.65, 1.00, 3],
  ['reload',     0.85, 0.85, 2],
  ['empty',      0.30, 0.85, 2],
  ['ricochet',   0.65, 0.90, 2],
  ['bullet_water', 0.65, 0.90, 2],
  ['hit',        0.35, 0.90, 3],
  ['crit',       0.45, 0.95, 3],
  // Doors, Levers, Chests, 3D-UI & Loot
  ['creak',          1.25, 0.90, 2],
  ['door_close',     1.15, 0.90, 2],
  ['lever',          0.55, 0.85, 2],
  ['chest',          0.95, 0.85, 2],
  ['key',            0.25, 0.80, 4],
  ['keyup',          0.20, 0.80, 3],
  ['tick',           0.15, 0.70, 3],
  ['gold',           0.55, 0.85, 3],
  ['emerald',        0.65, 0.85, 2],
  ['ammo',           0.55, 0.85, 2],
  ['armor',          0.60, 0.85, 2],
  ['heal',           0.95, 0.85, 2],
  ['upgrade',        0.95, 0.85, 2],
  ['relic',          1.60, 0.90, 2],
  ['ability_unlock', 1.30, 0.90, 2],
  // Bosses & Horror
  ['roar',           1.90, 1.00, 2],
  ['boss_telegraph', 1.25, 0.95, 2],
  ['growl',          1.25, 0.95, 2],
  ['slam',           1.15, 1.00, 2],
  ['hstep',          0.65, 0.90, 2],
  ['hscream',        1.75, 1.00, 2],
  ['mdie',           0.95, 0.95, 2],
  // 1:1 Photorealistic Facility / HVAC / Chamber Foley
  ['vent',              1.55, 0.80, 2],
  ['duct_hum',          1.45, 0.80, 2],
  ['pipe_creak',        0.95, 0.80, 2],
  ['drain_gurgle',      0.95, 0.80, 2],
  ['metal_ping',        0.85, 0.80, 2],
  ['distant_door_thud', 1.15, 0.85, 2],
];

const rows = [];
for (const [cue, dur, vol, takes] of SUITE) {
  const res = renderCue(cue, { dur, vol, takes });
  const m = res[0].metrics;
  const v = takes > 1 ? measureVariation(res) : { maxPairCorr: 0, centroidSpreadPct: 0 };
  const tail = tailEchoRatio(res[0].L, res[0].R, SR);
  rows.push({
    cue,
    peak: m.peak,
    peakDb: m.peakDb,
    rmsDb: m.activeRmsDb,
    crestDb: m.crestDb,
    atkMs: m.attackMs,
    dc: m.dcOffset,
    clipPct: m.harshClipRatio * 100,
    centHz: m.centroidHz,
    sub: m.bands.sub * 100,
    loM: m.bands.lowMid * 100,
    mid: m.bands.mid * 100,
    pres: m.bands.presence * 100,
    harsh: m.bands.harsh * 100,
    air: m.bands.air * 100,
    stereo: m.stereoWidth,
    tail,
    maxCorr: v.maxPairCorr,
    cSpread: v.centroidSpreadPct,
  });
}

console.log('CUE             |  Peak  | RMSdB | Crest | AtkMs |   DC   | CentHz | Sub% | LoM% | Mid% | Prs% | Hrs% | Air% | StW  | Tail | Corr | CSpd%');
console.log('-'.repeat(138));
for (const r of rows) {
  console.log(
    `${r.cue.padEnd(15)} | ${r.peak.toFixed(3).padStart(6)} | ${r.rmsDb.toFixed(1).padStart(5)} | ${r.crestDb.toFixed(1).padStart(5)} | ${r.atkMs.toFixed(1).padStart(5)} | ${r.dc.toFixed(4)} | ${Math.round(r.centHz).toString().padStart(6)} | ${r.sub.toFixed(0).padStart(4)} | ${r.loM.toFixed(0).padStart(4)} | ${r.mid.toFixed(0).padStart(4)} | ${r.pres.toFixed(0).padStart(4)} | ${r.harsh.toFixed(0).padStart(4)} | ${r.air.toFixed(0).padStart(4)} | ${r.stereo.toFixed(2)} | ${r.tail.toFixed(2)} | ${r.maxCorr.toFixed(2)} | ${r.cSpread.toFixed(1).padStart(5)}`
  );
}

// Summary group averages
const avg = (names, key) => {
  const sub = rows.filter(r => names.includes(r.cue));
  return sub.reduce((s, r) => s + r[key], 0) / Math.max(1, sub.length);
};
const steps = ['st_tile', 'st_wet', 'st_stone', 'st_metal', 'st_carpet', 'st_grass'];
const weapons = ['gun0', 'gun1', 'gun2', 'gun3', 'boom', 'melee_hit'];
const water = ['splash', 'slide_enter', 'slide_exit', 'submerge', 'emerge', 'wade', 'drip'];
const breath = ['pant', 'hbreath'];
const bosses = ['roar', 'boss_telegraph', 'growl', 'slam', 'hscream'];

console.log('\n=== SUMMARY ===');
console.log(`Weapons avg Peak=${avg(weapons,'peak').toFixed(3)} (${avg(weapons,'peakDb').toFixed(1)} dBFS) | RMS=${avg(weapons,'rmsDb').toFixed(1)} dBFS | Crest=${avg(weapons,'crestDb').toFixed(1)} dB | Tail=${avg(weapons,'tail').toFixed(2)} | Stereo=${avg(weapons,'stereo').toFixed(2)} | Harsh=${avg(weapons,'harsh').toFixed(1)}%`);
console.log(`Steps   avg Peak=${avg(steps,'peak').toFixed(3)} (${avg(steps,'peakDb').toFixed(1)} dBFS) | RMS=${avg(steps,'rmsDb').toFixed(1)} dBFS | Harsh=${avg(steps,'harsh').toFixed(1)}% | MaxCorr=${avg(steps,'maxCorr').toFixed(2)} | CSpread=${avg(steps,'cSpread').toFixed(1)}%`);
console.log(`Water   avg Peak=${avg(water,'peak').toFixed(3)} | RMS=${avg(water,'rmsDb').toFixed(1)} dBFS | Harsh=${avg(water,'harsh').toFixed(1)}% | Sub+LoM=${(avg(water,'sub')+avg(water,'loM')).toFixed(1)}% | Stereo=${avg(water,'stereo').toFixed(2)}`);
console.log(`Breath  avg Peak=${avg(breath,'peak').toFixed(3)} | RMS=${avg(breath,'rmsDb').toFixed(1)} dBFS | Harsh=${avg(breath,'harsh').toFixed(1)}% | Air=${avg(breath,'air').toFixed(1)}% | Cent=${avg(breath,'centHz').toFixed(0)} Hz`);
console.log(`Bosses  avg Peak=${avg(bosses,'peak').toFixed(3)} | RMS=${avg(bosses,'rmsDb').toFixed(1)} dBFS | Sub+LoM=${(avg(bosses,'sub')+avg(bosses,'loM')).toFixed(1)}% | Harsh=${avg(bosses,'harsh').toFixed(1)}% | Stereo=${avg(bosses,'stereo').toFixed(2)}`);
console.log(`Weapon-vs-Step RMS delta:   ${(avg(weapons,'rmsDb') - avg(steps,'rmsDb')).toFixed(1)} dB`);
console.log(`Weapon-vs-Breath RMS delta: ${(avg(weapons,'rmsDb') - avg(breath,'rmsDb')).toFixed(1)} dB`);
