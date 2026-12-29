import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameMusic, makeMusic, MUSIC_THEMES } from '../web/js/game-music.js';
import { createGameMusic as apiCreateGameMusic, MUSIC_THEMES as apiMusicThemes } from '../web/js/aether-api.js';

// Strict Safari-faithful Mock AudioContext (catches NaN/Inf, negative times, expRamp <= 0)
function createMockAudioContext(opts = {}) {
  const {
    initialState = 'running',
    sampleRate = 48000,
    withStereoPanner = true,
    withPeriodicWave = true,
    withDelay = true,
    offline = false,
  } = opts;
  const sources = [];
  const allNodes = [];
  let now = 0.25;

  function makeParam(initial = 0, name = 'param') {
    const events = [];
    return {
      value: initial,
      events,
      setValueAtTime(v, t) {
        assert.ok(Number.isFinite(v), `${name}.setValueAtTime non-finite: ${v}`);
        assert.ok(Number.isFinite(t) && t >= 0, `${name}.setValueAtTime invalid time: ${t}`);
        this.value = v;
        events.push(['set', v, t]);
      },
      linearRampToValueAtTime(v, t) {
        assert.ok(Number.isFinite(v), `${name}.linearRamp non-finite: ${v}`);
        assert.ok(Number.isFinite(t) && t >= 0, `${name}.linearRamp invalid time: ${t}`);
        this.value = v;
        events.push(['lin', v, t]);
      },
      exponentialRampToValueAtTime(v, t) {
        assert.ok(Number.isFinite(v) && v > 0, `${name}.expRamp requires > 0 (Safari), got ${v}`);
        assert.ok(Number.isFinite(t) && t >= 0, `${name}.expRamp invalid time: ${t}`);
        this.value = v;
        events.push(['exp', v, t]);
      },
      setTargetAtTime(v, t, tau) {
        assert.ok(Number.isFinite(v), `${name}.setTarget non-finite: ${v}`);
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
    createOscillator() {
      const s = Object.assign(baseNode('osc'), {
        type: 'sine',
        frequency: makeParam(440, 'oscFreq'),
        onended: null,
        _started: false,
        _ended: false,
        _stopAt: null,
        setPeriodicWave(w) { this._wave = w; },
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

  if (withStereoPanner) {
    ctx.createStereoPanner = () => Object.assign(baseNode('panner'), { pan: makeParam(0, 'pan') });
  }
  if (withPeriodicWave) {
    ctx.createPeriodicWave = (real, imag) => ({ real, imag });
  }
  if (withDelay) {
    ctx.createDelay = () => Object.assign(baseNode('delay'), { delayTime: makeParam(0, 'delayTime') });
  }
  if (offline) {
    ctx.startRendering = async () => ctx.createBuffer(2, sampleRate * 2, sampleRate);
    ctx.length = sampleRate * 2;
  }

  return ctx;
}

test('MUSIC_THEMES & aether-api retain all 5 Harmony theme descriptors', () => {
  assert.equal(apiCreateGameMusic, createGameMusic);
  assert.equal(apiMusicThemes, MUSIC_THEMES);
  assert.equal(makeMusic, createGameMusic);
  for (const id of ['dream', 'deep', 'nightmare', 'boss', 'sky']) {
    assert.ok(MUSIC_THEMES[id], `missing theme: ${id}`);
    assert.equal(MUSIC_THEMES[id].id, id);
    assert.ok(MUSIC_THEMES[id].scaleSemis.length >= 6);
  }
});

test('createGameMusic tracks all five moods without starting any score, even in Boss mode', () => {
  const ctx = createMockAudioContext({ sampleRate: 48000 });
  const music = createGameMusic(ctx, ctx.destination, { maxVoices: 18, seed: 42 });

  // 1. Default Dream mode
  assert.equal(music.getState().theme, 'dream');
  music._tickPhrase();
  assert.equal(music.getState().activeVoices, 0);
  ctx.advance(6);
  ctx.flushEnded();
  assert.equal(music.getState().activeVoices, 0);

  // 2. Open Sky mode (mood.sky + large roomSize)
  music.setMood({ lit: 1, sky: 0.9, roomSize: 1.0, dark: 0, boss: 0 });
  assert.equal(music.getState().theme, 'sky');
  music._tickPhrase();
  ctx.advance(6);
  ctx.flushEnded();
  assert.equal(music.getState().activeVoices, 0);

  // 3. Deep Descent mode
  music.setMood({ lit: 0.15, sky: 0, depth: 0.85, lava: 0.5, dark: 0.25, boss: 0, nightmare: 0 });
  assert.equal(music.getState().theme, 'deep');
  music._tickPhrase();
  ctx.advance(7);
  ctx.flushEnded();
  assert.equal(music.getState().activeVoices, 0);

  // 4. Nightmare mode
  music.setMood({ lit: 0, dark: 0.9, nightmare: 1, sky: 0, boss: 0 });
  assert.equal(music.getState().theme, 'nightmare');
  music._tickPhrase();
  ctx.advance(7);
  ctx.flushEnded();
  assert.equal(music.getState().activeVoices, 0);

  // 5. Boss encounter & rage escalation (0.3 -> 0.65 -> 1.0)
  for (const bossLevel of [0.3, 0.65, 1.0]) {
    music.set({ lit: 0.2, dark: 0.6, boss: bossLevel, bossRage: bossLevel, sky: 0 });
    assert.equal(music.getState().theme, 'boss');
    for (let step = 0; step < 16; step++) {
      music._tickBoss();
      ctx.advance(0.11);
      ctx.flushEnded();
    }
    music._tickPhrase();
    ctx.advance(5);
    ctx.flushEnded();
  }
  assert.equal(music.getState().activeVoices, 0);

  assert.equal(ctx.sources.length, 0, 'legacy ticks must not allocate a single audio source');
  music.dispose();
  assert.equal(music.getState().disposed, true);
  assert.equal(music.getState().activeVoices, 0);
});

test('stingers stay silent and repeated legacy calls respect the PA voice cap on 2019 iPad Safari', () => {
  const ctx = createMockAudioContext({ sampleRate: 44100 });
  const music = createGameMusic(ctx, ctx.destination, { maxVoices: 6, seed: 7 });

  for (const kind of ['victory', 'won', 'level_unlock', 'lvl', 'discovery', 'relic', 'boss_intro', 'boss_phase']) {
    assert.equal(music.triggerStinger(kind, { volume: 0.85 }), false, `stinger '${kind}' played`);
    assert.ok(music.getState().activeVoices <= 6, `exceeded voice cap on ${kind}: ${music.getState().activeVoices}`);
    ctx.advance(5);
    ctx.flushEnded();
    assert.equal(music.getState().activeVoices, 0, `leaked voices on ${kind}`);
  }

  assert.equal(ctx.sources.length, 0);
  assert.equal(music.triggerSpeaker([4, 3, 5]).spawned, true);
  const paVoices = music.getState().activeVoices;
  assert.ok(paVoices > 0 && paVoices <= 6);
  // Stress test: flood boss steps + phrases + stingers during a PA transmission
  music.setMood({ boss: 1, bossRage: 1 });
  for (let i = 0; i < 32; i++) {
    music._tickBoss();
    if (i % 4 === 0) music._tickPhrase();
    if (i % 8 === 0) music.triggerStinger('boss_phase');
    assert.equal(music.getState().activeVoices, paVoices);
    ctx.advance(0.05);
  }

  music.stop();
  assert.equal(music.getState().disposed, true);
  assert.equal(music.getState().activeVoices, 0);
});

test('Safari fallback (no StereoPanner / PeriodicWave / Delay), mute/pause/resume, offline & null ctx safety', () => {
  // Null context returns safe no-op
  const noop = createGameMusic(null);
  noop.setMood({ boss: 1, sky: NaN });
  noop.setMuted(true);
  noop.pause();
  noop.resume();
  assert.equal(noop.triggerStinger('victory'), false);
  noop.dispose();
  assert.equal(noop.getState().disposed, true);

  // Older Safari without StereoPanner, PeriodicWave, or Delay
  const legacyCtx = createMockAudioContext({
    withStereoPanner: false,
    withPeriodicWave: false,
    withDelay: false,
  });
  const legacyMusic = createGameMusic(legacyCtx, legacyCtx.destination, { seed: 99 });
  legacyMusic.setMood({ sky: 0.7, roomSize: 0.8 });
  legacyMusic._tickPhrase();
  legacyMusic.setMuted(true);
  assert.equal(legacyMusic.getState().muted, true);
  legacyMusic.setMuted(false);
  legacyMusic.setVolume(0.6);
  legacyMusic.pause();
  assert.equal(legacyMusic.getState().paused, true);
  assert.equal(legacyMusic.triggerStinger('victory'), false);
  legacyMusic.resume();
  assert.equal(legacyMusic.getState().paused, false);
  assert.equal(legacyMusic.triggerStinger('victory'), false);
  // Malformed mood values must never throw
  legacyMusic.setMood(null);
  legacyMusic.setMood({ boss: NaN, sky: Infinity, dark: -5, roomSize: NaN });
  assert.equal(legacyCtx.sources.length, 0);
  // Without a sample source the small JS fallback still obeys the cap and
  // stops using the context clock even without game-loop ticks or timers.
  legacyCtx.createBufferSource = undefined;
  assert.equal(legacyMusic.triggerSpeaker([1, 0, 3]).spawned, true);
  assert.equal(legacyMusic.getState().activeVoices, 3);
  legacyCtx.advance(60);
  legacyCtx.flushEnded();
  assert.equal(legacyMusic.getState().activeVoices, 0);
  assert.ok(legacyCtx.sources.every(s => s.disconnected));
  legacyMusic.dispose();

  // OfflineAudioContext mode schedules deterministically without real timers
  const offlineCtx = createMockAudioContext({ offline: true });
  const offMusic = createGameMusic(offlineCtx, offlineCtx.destination, { seed: 11 });
  offMusic.setMood({ boss: 0.8 });
  assert.equal(offlineCtx.sources.length, 0);
  offMusic.dispose();
});
