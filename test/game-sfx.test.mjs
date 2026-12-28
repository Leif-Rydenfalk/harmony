import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGameSfx,
  createMasterCeiling,
  computeSpatialFromListener,
  SFX_CATALOG,
  makeCeilingCurve,
  makeSaturatorCurve,
  makeNoiseData,
  createRng,
} from '../web/js/game-sfx.js';
import {
  createGameAmbience,
  createBufferMaker,
  AMBIENCE_RECIPES,
} from '../web/js/game-ambience.js';

// Strict Safari-faithful Mock WebAudio AudioContext that catches NaN/Inf, negative time,
// and exponentialRampToValueAtTime(<= 0) errors immediately.
function createMockAudioContext(initialState = 'running', sampleRate = 48000) {
  const sources = [];
  const allNodes = [];
  let now = 0.25;

  function makeParam(initial = 0, name = 'param') {
    const events = [];
    return {
      value: initial,
      events,
      setValueAtTime(v, t) {
        assert.ok(Number.isFinite(v), `${name}.setValueAtTime non-finite value: ${v}`);
        assert.ok(Number.isFinite(t) && t >= 0, `${name}.setValueAtTime invalid time: ${t}`);
        this.value = v;
        events.push(['set', v, t]);
      },
      linearRampToValueAtTime(v, t) {
        assert.ok(Number.isFinite(v), `${name}.linearRamp non-finite value: ${v}`);
        assert.ok(Number.isFinite(t) && t >= 0, `${name}.linearRamp invalid time: ${t}`);
        this.value = v;
        events.push(['lin', v, t]);
      },
      exponentialRampToValueAtTime(v, t) {
        assert.ok(Number.isFinite(v) && v > 0, `${name}.expRamp requires positive finite value (Safari throws on <=0), got: ${v}`);
        assert.ok(Number.isFinite(t) && t >= 0, `${name}.expRamp invalid time: ${t}`);
        this.value = v;
        events.push(['exp', v, t]);
      },
      setTargetAtTime(v, t, tau) {
        assert.ok(Number.isFinite(v), `${name}.setTarget non-finite value: ${v}`);
        assert.ok(Number.isFinite(t) && t >= 0, `${name}.setTarget invalid time: ${t}`);
        assert.ok(Number.isFinite(tau) && tau > 0, `${name}.setTarget invalid tau: ${tau}`);
        this.value = v;
        events.push(['target', v, t, tau]);
      },
      cancelScheduledValues(t) {
        assert.ok(Number.isFinite(t) && t >= 0, `${name}.cancel invalid time: ${t}`);
      },
      cancelAndHoldAtTime(t) {
        assert.ok(Number.isFinite(t) && t >= 0, `${name}.cancelAndHold invalid time: ${t}`);
      },
    };
  }

  function baseNode(kind) {
    const n = {
      kind,
      connected: new Set(),
      disconnected: false,
      connect(dest) {
        assert.ok(dest, `${kind}.connect requires destination`);
        this.connected.add(dest);
        return dest;
      },
      disconnect() {
        this.disconnected = true;
        this.connected.clear();
      },
    };
    allNodes.push(n);
    return n;
  }

  const ctx = {
    sampleRate,
    state: initialState,
    get currentTime() { return now; },
    advance(dt) { now += dt; },
    destination: baseNode('destination'),
    sources,
    allNodes,
    flushEnded() {
      for (const s of [...sources]) {
        if (s._started && !s._ended && s._stopAt != null && now >= s._stopAt) {
          s._ended = true;
          if (typeof s.onended === 'function') s.onended();
        }
      }
    },
    async suspend() { this.state = 'suspended'; },
    async resume() { if (this.state !== 'closed') this.state = 'running'; },
    createBuffer(channels, length, sr) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: sr,
        duration: length / sr,
        getChannelData: c => data[c],
        copyToChannel(src, c) { data[c].set(src); },
      };
    },
    createGain() {
      return Object.assign(baseNode('gain'), { gain: makeParam(1, 'gain') });
    },
    createBiquadFilter() {
      return Object.assign(baseNode('biquad'), {
        type: 'lowpass',
        frequency: makeParam(350, 'frequency'),
        Q: makeParam(1, 'Q'),
        gain: makeParam(0, 'filterGain'),
      });
    },
    createWaveShaper() {
      return Object.assign(baseNode('waveshaper'), { curve: null, oversample: 'none' });
    },
    createDynamicsCompressor() {
      return Object.assign(baseNode('compressor'), {
        threshold: makeParam(-24, 'threshold'),
        knee: makeParam(30, 'knee'),
        ratio: makeParam(12, 'ratio'),
        attack: makeParam(0.003, 'attack'),
        release: makeParam(0.25, 'release'),
      });
    },
    createStereoPanner() {
      return Object.assign(baseNode('panner'), { pan: makeParam(0, 'pan') });
    },
    createOscillator() {
      const s = Object.assign(baseNode('osc'), {
        type: 'sine',
        frequency: makeParam(440, 'oscFreq'),
        onended: null,
        _started: false,
        _ended: false,
        _stopAt: null,
        start(t = 0) {
          assert.ok(Number.isFinite(t) && t >= 0, `osc.start invalid time: ${t}`);
          this._started = true;
        },
        stop(t = 0) {
          assert.ok(Number.isFinite(t) && t >= 0, `osc.stop invalid time: ${t}`);
          this._stopAt = t;
        },
      });
      sources.push(s);
      return s;
    },
    createBufferSource() {
      const s = Object.assign(baseNode('bufsrc'), {
        buffer: null,
        loop: false,
        playbackRate: makeParam(1, 'playbackRate'),
        onended: null,
        _started: false,
        _ended: false,
        _stopAt: null,
        start(t = 0, off = 0) {
          assert.ok(Number.isFinite(t) && t >= 0, `bufsrc.start invalid time: ${t}`);
          assert.ok(Number.isFinite(off) && off >= 0, `bufsrc.start invalid offset: ${off}`);
          this._started = true;
        },
        stop(t = 0) {
          assert.ok(Number.isFinite(t) && t >= 0, `bufsrc.stop invalid time: ${t}`);
          this._stopAt = t;
        },
      });
      sources.push(s);
      return s;
    },
  };
  return ctx;
}

test('DSP curves & procedural noise generators produce clean, bounded, finite audio', () => {
  const ceil = makeCeilingCurve();
  assert.equal(ceil.length, 2048);
  for (let i = 0; i < ceil.length; i++) {
    assert.ok(Number.isFinite(ceil[i]) && Math.abs(ceil[i]) <= 0.99);
  }
  const sat = makeSaturatorCurve();
  assert.equal(sat.length, 1024);
  for (let i = 0; i < sat.length; i++) {
    assert.ok(Number.isFinite(sat[i]) && Math.abs(sat[i]) <= 1.0001);
  }
  const rng = createRng(1337);
  for (const kind of ['white', 'pink', 'brown', 'crackle', 'water']) {
    const pcm = makeNoiseData(24000, 0.5, kind, rng);
    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < pcm.length; i++) {
      assert.ok(Number.isFinite(pcm[i]), `${kind}: finite`);
      const a = Math.abs(pcm[i]);
      if (a > peak) peak = a;
      sumSq += pcm[i] * pcm[i];
    }
    assert.ok(peak > 0.05 && peak <= 1.0, `${kind}: peak ${peak}`);
    assert.ok(Math.sqrt(sumSq / pcm.length) > 0.01, `${kind}: non-silent RMS`);
  }
});

test('all 90+ Harmony game SFX cues synthesize cleanly with Safari-safe AudioParams and auto-cleanup', () => {
  const ctx = createMockAudioContext('running', 48000);
  const ceiling = createMasterCeiling(ctx);
  ceiling.output.connect(ctx.destination);
  const roomIn = ctx.createGain();
  roomIn.connect(ceiling.input);

  const sfx = createGameSfx(ctx, roomIn, ceiling.input, { maxVoices: 24, seed: 42 });
  const names = sfx.listSounds();
  assert.ok(names.length >= 105, `expected >= 105 cues, got ${names.length}`);
  for (const required of [
    'lava_hiss', 'steam_burst', 'ricochet', 'bullet_water', 'dash', 'portal_hum', 'ability_unlock',
    'swim_stroke', 'tread_water', 'swim_breath', 'ladder_climb', 'door_open', 'door_close',
    'reload_mag_out', 'reload_mag_in', 'reload_rack',
    'vent', 'duct_hum', 'air_rush', 'pipe_creak', 'fluorescent_buzz', 'water_pipe_flow', 'drain_gurgle', 'metal_ping', 'distant_door_thud', 'vent_rattle',
  ]) {
    assert.ok(names.includes(required), `missing 0.5.0 cue: ${required}`);
  }

  // Exercise every cue both center-panned and spatially panned + distance low-passed
  for (const name of names) {
    const ok1 = sfx.play(name, 0.85);
    assert.equal(ok1, true, `cue '${name}' failed to play`);
    ctx.advance(0.25);
    const ok2 = sfx.play(name, 0.55, [-0.45, 2200]);
    assert.equal(ok2, true, `spatial cue '${name}' failed to play`);
    ctx.advance(3.5);
    ctx.flushEnded();
    assert.equal(sfx.getActiveVoices(), 0, `cue '${name}' leaked active voices`);
  }

  sfx.dispose();
  ceiling.dispose();
});

test('3D stereo panning & distance air-absorption compute accurate left/right pan and HF rolloff', () => {
  // Listener at origin facing +Z, right vector is [+1, 0] in XZ
  const nearRight = computeSpatialFromListener([8, 0, 0], [0, 0, 0], [1, 0]);
  const nearLeft = computeSpatialFromListener([-8, 0, 0], [0, 0, 0], [1, 0]);
  const farCenter = computeSpatialFromListener([0, 0, 36], [0, 0, 0], [1, 0]);
  const closeCenter = computeSpatialFromListener([0, 0, 2], [0, 0, 0], [1, 0]);

  assert.ok(nearRight.pan > 0.6, `expected right pan > 0.6, got ${nearRight.pan}`);
  assert.ok(nearLeft.pan < -0.6, `expected left pan < -0.6, got ${nearLeft.pan}`);
  assert.ok(Math.abs(farCenter.pan) < 0.05, `expected centered pan, got ${farCenter.pan}`);
  assert.ok(farCenter.lp < closeCenter.lp * 0.5, `expected distance air-absorption rolloff: far=${farCenter.lp} vs close=${closeCenter.lp}`);
  assert.ok(farCenter.gain < closeCenter.gain, `expected distance gain rolloff: far=${farCenter.gain} vs close=${closeCenter.gain}`);

  // Live 3D listener positioning inside createGameSfx
  const ctx = createMockAudioContext('running', 48000);
  const sfx = createGameSfx(ctx, ctx.destination, null, { seed: 12 });
  sfx.setListener([0, 1.5, 0], [1, 0]);
  assert.equal(sfx.play('ricochet', 0.9, [10, 1.5, 2]), true);
  ctx.advance(0.1);
  assert.equal(sfx.play('roar', 0.95, { pos: [-14, 2, 6], maxDist: 60 }), true);
  // Out of range should gracefully skip playback
  assert.equal(sfx.play('step', 0.8, [120, 0, 120]), false);
  ctx.advance(4);
  ctx.flushEnded();
  assert.equal(sfx.getActiveVoices(), 0);
  sfx.dispose();
});

test('strict voice limiting & priority stealing prevent overload on mobile/iPad Safari', () => {
  const ctx = createMockAudioContext('running', 44100);
  const sfx = createGameSfx(ctx, ctx.destination, null, { maxVoices: 8, seed: 7 });

  // Flood with 30 low-priority ambient/step sounds
  for (let i = 0; i < 30; i++) {
    sfx.play(i % 2 ? 'far1' : 'far4', 0.6);
    assert.ok(sfx.getActiveVoices() <= 8, `exceeded maxVoices: ${sfx.getActiveVoices()}`);
  }
  assert.equal(sfx.getActiveVoices(), 8);

  // High-priority boss roar & explosion MUST steal from low-priority voices and succeed
  assert.equal(sfx.play('boom', 1.0), true);
  assert.equal(sfx.play('roar', 1.0), true);
  assert.ok(sfx.getActiveVoices() <= 8);

  // Fill all 8 slots with critical priority-4 sounds; low-priority sound should gracefully yield
  for (let i = 0; i < 8; i++) sfx.play('boom', 0.9);
  assert.equal(sfx.getActiveVoices(), 8);
  assert.equal(sfx.play('drip', 0.5), false);

  sfx.dispose();
  assert.equal(sfx.getActiveVoices(), 0);
});

test('graceful fallback when AudioContext is suspended/locked/null and NaN/extreme param resilience', async () => {
  // Null context returns safe no-op engine
  const noop = createGameSfx(null);
  assert.equal(noop.play('gun0', 1), false);
  noop.setUnderwater(1);
  noop.dispose();

  // Locked/suspended AudioContext (Safari before user gesture)
  const ctx = createMockAudioContext('suspended', 44100);
  const sfx = createGameSfx(ctx, ctx.destination, null, { seed: 9 });
  assert.equal(sfx.play('splash', 1), false);
  assert.equal(sfx.getActiveVoices(), 0);

  await sfx.resume();
  assert.equal(ctx.state, 'running');
  assert.equal(sfx.play('splash', 1), true);

  // Malformed / NaN / Infinity / unknown cue calls must never throw
  assert.equal(sfx.play('unknown_sound_xyz', 1), false);
  assert.equal(sfx.play('gun0', 0), false);
  assert.equal(sfx.play('gun0', -5), false);
  assert.equal(sfx.play('gun0', NaN), true); // clamped to safe default 1
  assert.equal(sfx.play('slide_enter', Infinity, [NaN, Infinity]), true);
  assert.equal(sfx.play('slide_exit', 0.9, [-999, -50]), true);

  sfx.setUnderwater(true);
  sfx.setUnderwater(NaN);
  sfx.setUnderwater(0);
  await sfx.suspend();
  assert.equal(sfx.play('key', 1), false);
  sfx.dispose();
});

test('all 14 Harmony ambience procedural DSP recipes render clean, bounded stereo loops/IRs', () => {
  const recipes = [
    ['ir', [1.2, 22050]],
    ['air', []],
    ['vent', []],
    ['plumbing', []],
    ['lap', []],
    ['rush', []],
    ['melt', []],
    ['steam', []],
    ['wind', []],
    ['works', []],
    ['dream', []],
    ['beast', [0]],
    ['strain', [0]],
    ['blow', [0]],
  ];
  for (const [name, args] of recipes) {
    const [ch, sr] = AMBIENCE_RECIPES[name](...args);
    assert.equal(ch.length, 2, `${name}: stereo`);
    assert.ok(sr >= 12000, `${name}: sampleRate ${sr}`);
    assert.ok(ch[0].length > 2000 && ch[0].length === ch[1].length, `${name}: length`);
    let peak = 0, sumSq = 0;
    for (let c = 0; c < 2; c++) {
      for (let i = 0; i < ch[c].length; i++) {
        const v = ch[c][i];
        assert.ok(Number.isFinite(v), `${name}[${c}][${i}] finite`);
        const a = Math.abs(v);
        if (a > peak) peak = a;
        sumSq += v * v;
      }
    }
    assert.ok(peak > 0.02 && peak <= 1.0, `${name}: peak=${peak}`);
    assert.ok(Math.sqrt(sumSq / (2 * ch[0].length)) > 0.005, `${name}: non-silent RMS`);
  }
});

test('createGameAmbience drives Dream, Nightmare, Underwater, and Hydro-Slide states cleanly and disposes', async () => {
  const ctx = createMockAudioContext('running', 44100);
  const ambOut = ctx.createGain();
  const roomIn = ctx.createGain();
  ambOut.connect(ctx.destination);
  roomIn.connect(ctx.destination);

  const make = createBufferMaker(ctx, { worker: false });
  const amb = createGameAmbience(ctx, ambOut, roomIn, make);
  // Let inline recipe promises resolve
  await new Promise(r => setTimeout(r, 20));

  // 1. Sunlit poolroom (Dream harmonic bed + water lapping + drips)
  amb.set({ water: 0.85, slide: 0, lit: 0.9, dark: 0.1, big: 0.7, wind: 0, nightmare: false, submerged: false });
  ctx.advance(20);
  amb.set({ water: 0.85, slide: 0, lit: 0.9, dark: 0.1, big: 0.7, wind: 0, nightmare: false, submerged: false });

  // 2. Underwater submerged
  amb.set({ water: 1.0, slide: 0, lit: 0.7, dark: 0.3, big: 0.5, wind: 0, submerged: true });

  // 3. Closed-pipe water slide accelerating from 8 m/s -> 15 m/s (Doppler pitch lift + banking stereo pan)
  amb.set({ water: 0.8, slide: 8, slideBank: -0.4, open: false, lit: 0.5, dark: 0.2, ice: 0, big: 0.2, wind: 0, submerged: false });
  ctx.advance(0.25);
  amb.set({ water: 0.8, slide: 15, slideBank: 0.6, open: false, lit: 0.5, dark: 0.2, ice: 0, big: 0.2, wind: 0, submerged: false });

  // 4. Open-trough fast ice slide at 16 m/s + boiling lava/steam chamber with localized 3D listener
  amb.set({ water: 0.5, slide: 16, open: true, lit: 0.8, dark: 0.1, ice: 1, big: 0.8, wind: 0.6 });
  ctx.advance(6);
  amb.set({
    water: 0.4, lava: 0.9, steam: 0.8, slide: 0, lit: 0.5, dark: 0.3, big: 0.6,
    listenerPos: [0, 1.5, 0], listenerRight: [1, 0], lavaPos: [6, 0, 2], waterPos: [-5, 0, 4],
  });

  // 5. Deep Nightmare darkness
  ctx.advance(60);
  amb.set({ water: 0.1, slide: 0, lit: 0, dark: 1, big: 0.9, wind: 0, nightmare: true, boss: 0 });

  // 6. Malformed state ignored safely
  amb.set(null);
  amb.set({ slide: NaN, water: Infinity, lit: -3, dark: NaN });

  amb.dispose();
  // Post-dispose calls are safe no-ops
  amb.set({ water: 1, lit: 1 });
});
