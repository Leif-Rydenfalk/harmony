import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameMusic, createDiegeticSpeakerMusic } from '../web/js/game-music.js';
import { createPbrConvolverRig } from '../web/js/pbr-acoustics.js';
import { readyBloodDsp } from '../web/js/blood-dsp.js';
import { OfflineAudioContext, analyzePcm } from './offline-audio.mjs';

await readyBloodDsp();

function observe(ctx, method) {
  const nodes = [];
  const create = ctx[method].bind(ctx);
  ctx[method] = (...args) => {
    const node = create(...args);
    nodes.push(node);
    return node;
  };
  return nodes;
}

for (const sampleRate of [44100, 48000]) {
  for (const compact of [false, true]) {
    test(`PA hall at ${sampleRate} Hz, compact=${compact} uses a native-rate IR only on demand`, () => {
      const ctx = new OfflineAudioContext({ sampleRate });
      const convolvers = observe(ctx, 'createConvolver');
      const buffers = observe(ctx, 'createBufferSource');
      const speaker = createGameMusic(ctx, ctx.destination, {
        compact, seed: 56, wetSend: compact ? 0 : 1, roomProbability: 0,
      });
      assert.equal(speaker.onRoomEnter('quiet', [2, 4, 8]).reason, 'rare-roll-silent');
      assert.equal(convolvers.length, 0);
      assert.equal(buffers.length, 0);
      const event = speaker.triggerSpeaker([-2, 4, 8], { durationSec: 30 });
      assert.equal(event.bloodWasm, true);
      assert.equal(event.wetSend, compact ? 0.86 : 0.95);
      const loaded = convolvers.filter(c => c.buffer);
      assert.equal(loaded.length, 1);
      const ir = loaded[0].buffer;
      assert.equal(ir.sampleRate, ctx.sampleRate);
      assert.equal(ir.numberOfChannels, 2);
      assert.ok(ir.duration >= (compact ? 2 : 3.5));
      assert.ok(ir.duration <= (compact ? 2.4 : 4.5));
      assert.equal(buffers.length, 1);
      assert.ok(buffers[0].buffer.duration <= (compact ? 6.5 : 8));
      assert.equal(buffers[0].loop, true);
      speaker.dispose();
      assert.ok(convolvers.every(c => c.dead));
      assert.equal(ctx.destination.inputs.length, 0);
    });
  }
}

test('mesh callback matches the exact PA location, including zero height and forced room transitions', () => {
  const ctx = new OfflineAudioContext();
  const positions = [];
  const events = [];
  ctx.createPanner = () => Object.assign(ctx.createGain(), {
    setPosition(...xyz) { positions.push(xyz); },
  });
  const speaker = createDiegeticSpeakerMusic(ctx, ctx.createGain(), {
    seed: 53, compact: true, roomProbability: 0,
    onSpeakerPosition(pos, details) {
      events.push({ pos: [...pos], ...details });
      pos[0] = 1000; // mutating the renderer argument cannot move the audio
    },
  });
  for (const pos of [null, [], [1, 2], [NaN, 0, 0], [1, 2, Infinity]]) {
    assert.equal(speaker.triggerSpeaker(pos).reason, 'invalid-position');
  }
  assert.equal(speaker.onRoomEnter('empty', [0, 1, 2]).spawned, false);
  assert.equal(events.length, 0);
  const xyz = new Float32Array([0, 0, -6.5]);
  const tx = speaker.onRoomEnter('vault', xyz, { force: true, durationSec: 30 });
  xyz[2] = 55;
  assert.equal(tx.spawned, true);
  assert.deepEqual(tx.speakerPos, [0, 0, -6.5]);
  assert.deepEqual(positions, [tx.speakerPos]);
  assert.deepEqual(events, [{ pos: tx.speakerPos, roomId: 'vault', durationSec: 30 }]);
  assert.equal(speaker.onRoomEnter('exit', [6, 8, 10], { force: true }).reason, 'already-active');
  assert.deepEqual(speaker.getState().speakerPos, tx.speakerPos);
  assert.equal(speaker.updateListener([0, 0, -3.5]).distanceM, 3);
  speaker.tick(40);
  assert.equal(speaker.onRoomEnter('vault', [2, 3, 5]).reason, 'already-visited');
  assert.equal(speaker.onRoomEnter('other', [2, 3, 5]).reason, 'cooldown');
  speaker.dispose();
  assert.equal(speaker.triggerSpeaker([1, 2, 3]).reason, 'disposed');
  assert.equal(events.length, 1);
  assert.equal(positions.length, 1);
});

test('the PA signal passes through tube saturation, horn, panner and a shared compact wet bus', () => {
  const ctx = new OfflineAudioContext();
  const convolvers = observe(ctx, 'createConvolver');
  const rig = createPbrConvolverRig(ctx, ctx.destination, { compact: true });
  rig.update({ dims: [18, 8, 40], material: 'stone_ashlar' });
  const initialCount = convolvers.length;
  const buffers = observe(ctx, 'createBufferSource');
  const panners = observe(ctx, 'createStereoPanner');
  const tubes = observe(ctx, 'createWaveShaper');
  const speaker = createDiegeticSpeakerMusic(ctx, rig.wetInput, {
    dryOut: ctx.destination, compact: true, seed: 8,
  });
  speaker.triggerSpeaker([0, 0, -2]);
  assert.equal(convolvers.length, initialCount, '2019 iPad must reuse its existing convolver');
  assert.equal(tubes.length, 1);
  const tube = tubes[0];
  const curve = tube.curve;
  assert.equal(curve[256], 0);
  assert.ok(Math.abs(curve[128] + curve[384]) > 0.005, 'tube should have asymmetric response');
  assert.ok(curve.every((v, i) => Number.isFinite(v) && Math.abs(v) <= 1 && (!i || v >= curve[i - 1])));
  assert.equal(buffers[0].outputs[0].outputs[0], tube);
  const [hp] = tube.outputs;
  const [lp] = hp.outputs;
  const [throat] = lp.outputs;
  assert.equal(hp.type, 'highpass');
  assert.equal(hp.frequency.value, 380);
  assert.equal(lp.type, 'lowpass');
  assert.equal(lp.frequency.value, 3400);
  assert.equal(throat.type, 'peaking');
  assert.equal(throat.frequency.value, 1350);
  assert.ok(throat.gain.value > 0);
  const [wall] = throat.outputs;
  assert.equal(wall.outputs[0].outputs[0].outputs[0], panners[0]);
  const split = panners[0].outputs[0].outputs[0].outputs;
  assert.equal(split.length, 2);
  assert.ok(split.some(send => send.outputs[0] === ctx.destination));
  assert.ok(split.some(send => send.outputs[0] === rig.wetInput.inputs[0]));
  speaker.dispose();
  assert.equal(rig.wetInput.inputs.length, 0);
  assert.ok(convolvers.every(c => !c.dead), 'shared room must survive speaker disposal');
  rig.dispose();
});

test('PA tape rate has subtle slow wow and fast flutter without extra oscillators', () => {
  const ctx = new OfflineAudioContext();
  const create = ctx.createBufferSource.bind(ctx);
  const oscillators = observe(ctx, 'createOscillator');
  let speed;
  ctx.createBufferSource = () => {
    const src = create();
    src.playbackRate.setValueCurveAtTime = (values, start, duration) => {
      assert.equal(start, ctx.currentTime);
      assert.equal(duration, 30);
      speed = values;
    };
    return src;
  };
  const speaker = createDiegeticSpeakerMusic(ctx, ctx.createGain(), { compact: true });
  speaker.triggerSpeaker([1, 3, 4], { durationSec: 30 });
  assert.equal(oscillators.length, 0);
  assert.ok(speed.every(v => Math.abs(v - 1) < 0.0025));
  function amplitude(hz) {
    let sum = 0;
    for (let i = 0; i < speed.length; i++) {
      sum += (speed[i] - 1) * Math.sin(2 * Math.PI * hz * 30 * i / (speed.length - 1));
    }
    return 2 * sum / speed.length;
  }
  assert.ok(amplitude(0.52) > 0.001);
  assert.ok(amplitude(6.1) > 0.0003);
  speaker.dispose();
});

test('standalone PA produces finite reverberation after the last source is disconnected', () => {
  const ctx = new OfflineAudioContext({ sampleRate: 44100 });
  const speaker = createDiegeticSpeakerMusic(ctx, null, { compact: true, seed: 1 });
  const silence = ctx.render(0.05);
  assert.ok(silence.every(channel => channel.every(v => v === 0)));
  speaker.triggerSpeaker([0, 1.5, 1], { phraseKind: 1, durationSec: 25 });
  const [left, right] = ctx.render(0.55);
  const body = analyzePcm(left, right, ctx.sampleRate);
  assert.equal(body.nonFinite, 0);
  assert.ok(body.peak > 0.001 && body.peak < 1);
  assert.equal(speaker.tick(26), true);
  assert.equal(speaker.getState().activeVoices, 0);
  const [tailL, tailR] = ctx.render(0.22);
  const tail = analyzePcm(tailL, tailR, ctx.sampleRate);
  assert.equal(tail.nonFinite, 0);
  assert.ok(tail.fullRms > 0.00001);
  speaker.dispose();
});

test('native PA listener tracks facing direction as well as position', () => {
  const ctx = new OfflineAudioContext();
  ctx.createPanner = () => Object.assign(ctx.createGain(), { setPosition() {} });
  let forward;
  ctx.listener = { setOrientation(...args) { forward = args; } };
  const pa = createDiegeticSpeakerMusic(ctx, ctx.createGain(), { compact: true, seed: 1 });
  pa.triggerSpeaker([10, 4, 0]);
  pa.updateListener([0, 2, 0], [1, 0]);
  assert.deepEqual(forward, [0, 0, -1, 0, 1, 0]);
  pa.updateListener([0, 2, 0], [-1, 0]);
  assert.deepEqual(forward, [0, 0, 1, 0, 1, 0]);
  pa.dispose();
});
