// Pure-Node 48 kHz Offline WebAudio PCM Renderer & Psychoacoustic Spectral/Transient Analyzer
// Zero external dependencies. Renders real audio from Harmony's WebAudio synthesis graphs
// (including audio-rate FM modulation, RBJ biquad filters, waveshapers, compressors, stereo panners,
// and Safari-strict AudioParam validation) and measures real waveforms, Welch FFT spectra,
// crest factor, DC offset, click discontinuities, and multi-take round-robin timbre variation.

const BLOCK = 128;
const TAU = Math.PI * 2;

function assertFinite(v, label) {
  if (!Number.isFinite(v)) throw new Error(`AudioParam ${label} non-finite value: ${v}`);
}
function assertNonNegTime(t, label) {
  if (!Number.isFinite(t) || t < 0) throw new Error(`AudioParam ${label} invalid time: ${t}`);
}

class OfflineParam {
  constructor(ctx, initial = 0, name = 'param') {
    this.ctx = ctx;
    this.name = name;
    this.v = initial;
    this.pv = initial;
    this.pt = 0;
    this.ev = [];
    this.i = 0;
    this.mode = null;
    this.inputs = [];
    this.buf = new Float32Array(BLOCK);
  }
  get value() { return this.v; }
  set value(x) {
    assertFinite(x, `${this.name}.value`);
    if (!this.ev.length && !this.mode) {
      this.v = this.pv = x;
    } else {
      this.setValueAtTime(x, this.ctx.currentTime);
    }
  }
  _push(e) {
    const ev = this.ev;
    let p = ev.length;
    while (p > this.i && ev[p - 1].t > e.t) p--;
    ev.splice(p, 0, e);
    return this;
  }
  setValueAtTime(v, t) {
    assertFinite(v, `${this.name}.setValueAtTime`);
    assertNonNegTime(t, `${this.name}.setValueAtTime`);
    return this._push({ k: 's', v, t });
  }
  linearRampToValueAtTime(v, t) {
    assertFinite(v, `${this.name}.linearRamp`);
    assertNonNegTime(t, `${this.name}.linearRamp`);
    return this._push({ k: 'l', v, t });
  }
  exponentialRampToValueAtTime(v, t) {
    if (!Number.isFinite(v) || v <= 0) {
      throw new Error(`Safari AudioParam ${this.name}.exponentialRamp requires positive finite value, got ${v}`);
    }
    assertNonNegTime(t, `${this.name}.exponentialRamp`);
    return this._push({ k: 'e', v, t });
  }
  setTargetAtTime(v, t, tau) {
    assertFinite(v, `${this.name}.setTarget`);
    assertNonNegTime(t, `${this.name}.setTarget`);
    if (!Number.isFinite(tau) || tau <= 0) throw new Error(`AudioParam ${this.name}.setTarget invalid tau: ${tau}`);
    return this._push({ k: 't', v, t, c: Math.max(1e-4, tau) });
  }
  cancelScheduledValues(t) {
    assertNonNegTime(t, `${this.name}.cancelScheduledValues`);
    this.ev = this.ev.filter((e, j) => j < this.i || e.t < t);
    return this;
  }
  cancelAndHoldAtTime(t) {
    assertNonNegTime(t, `${this.name}.cancelAndHoldAtTime`);
    const held = this.at(t);
    this.ev = this.ev.filter((e, j) => j < this.i || e.t < t);
    this.mode = null;
    this.pv = held;
    this.pt = t;
    return this;
  }
  at(t) {
    const n = this.ev[this.i];
    if (n && n.k === 'l') {
      const frac = Math.min(1, Math.max(0, (t - this.pt) / Math.max(1e-9, n.t - this.pt)));
      return this.pv + (n.v - this.pv) * frac;
    }
    if (n && n.k === 'e' && this.pv > 0 && n.v > 0) {
      const frac = Math.min(1, Math.max(0, (t - this.pt) / Math.max(1e-9, n.t - this.pt)));
      return this.pv * Math.pow(n.v / this.pv, frac);
    }
    if (this.mode) {
      return this.mode.v + (this.mode.v0 - this.mode.v) * Math.exp(-Math.max(0, t - this.mode.t) / this.mode.c);
    }
    return this.pv;
  }
  fill(t0, dt) {
    const b = this.buf;
    const ev = this.ev;
    if (!ev.length || (this.i >= ev.length && !this.mode)) {
      b.fill(this.pv);
    } else {
      for (let s = 0; s < BLOCK; s++) {
        const t = t0 + s * dt;
        while (this.i < ev.length && ev[this.i].t <= t) {
          const e = ev[this.i];
          if (e.k === 't') {
            const v0 = this.at(e.t);
            this.mode = { v: e.v, v0, t: e.t, c: e.c };
            this.pv = v0;
          } else {
            this.pv = e.v;
            this.mode = null;
          }
          this.pt = e.t;
          this.i++;
        }
        b[s] = this.at(t);
      }
    }
    this.v = b[BLOCK - 1];
    if (this.i > 64) {
      ev.splice(0, this.i);
      this.i = 0;
    }
    for (let k = 0; k < this.inputs.length; k++) {
      const o = this.inputs[k].pull()[0];
      for (let s = 0; s < BLOCK; s++) b[s] += o[s];
    }
    if (this.inputs.length) this.inputs = this.inputs.filter(n => !n.dead);
    return b;
  }
}

class OfflineNode {
  constructor(ctx) {
    this.ctx = ctx;
    this.inputs = [];
    this.outputs = [];
    this.L = new Float32Array(BLOCK);
    this.R = new Float32Array(BLOCK);
    this.out = [this.L, this.R];
    this.stamp = -1;
    this.dead = false;
  }
  connect(dest) {
    if (!dest) throw new Error('connect requires destination');
    if (dest instanceof OfflineParam) {
      if (!dest.inputs.includes(this)) dest.inputs.push(this);
    } else {
      if (!dest.inputs.includes(this)) dest.inputs.push(this);
    }
    this.outputs.push(dest);
    return dest;
  }
  disconnect() {
    for (const d of this.outputs) {
      const idx = d.inputs.indexOf(this);
      if (idx >= 0) d.inputs.splice(idx, 1);
    }
    this.outputs.length = 0;
    this.dead = true;
  }
  mix() {
    const L = this.L, R = this.R;
    L.fill(0);
    R.fill(0);
    for (let i = 0; i < this.inputs.length; i++) {
      const n = this.inputs[i];
      const [a, b] = n.pull();
      for (let s = 0; s < BLOCK; s++) {
        L[s] += a[s];
        R[s] += b[s];
      }
    }
    if (this.inputs.some(n => n.dead)) {
      this.inputs = this.inputs.filter(n => !n.dead);
    }
  }
  pull() {
    if (this.stamp !== this.ctx.frame) {
      this.stamp = this.ctx.frame;
      this.process();
    }
    return this.out;
  }
  process() { this.mix(); }
}

class GainNode extends OfflineNode {
  constructor(c) {
    super(c);
    this.gain = new OfflineParam(c, 1, 'gain');
  }
  process() {
    this.mix();
    const g = this.gain.fill(this.ctx.t0, this.ctx.dt);
    for (let s = 0; s < BLOCK; s++) {
      this.L[s] *= g[s];
      this.R[s] *= g[s];
    }
  }
}

class BiquadNode extends OfflineNode {
  constructor(c) {
    super(c);
    this.type = 'lowpass';
    this.frequency = new OfflineParam(c, 350, 'frequency');
    this.Q = new OfflineParam(c, 1, 'Q');
    this.gain = new OfflineParam(c, 0, 'filterGain');
    this.z = new Float64Array(8);
  }
  process() {
    this.mix();
    const sr = this.ctx.sampleRate;
    const f = Math.min(sr * 0.48, Math.max(10, this.frequency.fill(this.ctx.t0, this.ctx.dt)[0]));
    const q = Math.max(1e-4, this.Q.fill(this.ctx.t0, this.ctx.dt)[0]);
    const gDb = this.gain.fill(this.ctx.t0, this.ctx.dt)[0];
    const w = (TAU * f) / sr;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    let b0, b1, b2, a0, a1, a2;

    if (this.type === 'lowshelf') {
      const A = Math.pow(10, gDb / 40);
      const al = (sw / 2) * Math.SQRT2;
      const sa = 2 * Math.sqrt(A) * al;
      b0 = A * ((A + 1) - (A - 1) * cw + sa);
      b1 = 2 * A * ((A - 1) - (A + 1) * cw);
      b2 = A * ((A + 1) - (A - 1) * cw - sa);
      a0 = (A + 1) + (A - 1) * cw + sa;
      a1 = -2 * ((A - 1) + (A + 1) * cw);
      a2 = (A + 1) + (A - 1) * cw - sa;
    } else if (this.type === 'highshelf') {
      const A = Math.pow(10, gDb / 40);
      const al = (sw / 2) * Math.SQRT2;
      const sa = 2 * Math.sqrt(A) * al;
      b0 = A * ((A + 1) + (A - 1) * cw + sa);
      b1 = -2 * A * ((A - 1) + (A + 1) * cw);
      b2 = A * ((A + 1) + (A - 1) * cw - sa);
      a0 = (A + 1) - (A - 1) * cw + sa;
      a1 = 2 * ((A - 1) - (A + 1) * cw);
      a2 = (A + 1) - (A - 1) * cw - sa;
    } else if (this.type === 'peaking') {
      const A = Math.pow(10, gDb / 40);
      const al = sw / (2 * q);
      b0 = 1 + al * A;
      b1 = -2 * cw;
      b2 = 1 - al * A;
      a0 = 1 + al / A;
      a1 = b1;
      a2 = 1 - al / A;
    } else if (this.type === 'bandpass') {
      const al = sw / (2 * q);
      b0 = al;
      b1 = 0;
      b2 = -al;
      a0 = 1 + al;
      a1 = -2 * cw;
      a2 = 1 - al;
    } else if (this.type === 'notch') {
      const al = sw / (2 * q);
      b0 = 1;
      b1 = -2 * cw;
      b2 = 1;
      a0 = 1 + al;
      a1 = -2 * cw;
      a2 = 1 - al;
    } else {
      // WebAudio spec: lowpass & highpass use Q in dB!
      const qLin = Math.pow(10, q / 20);
      const al = sw / (2 * Math.max(0.05, qLin));
      a0 = 1 + al;
      a1 = -2 * cw;
      a2 = 1 - al;
      if (this.type === 'highpass') {
        b0 = (1 + cw) / 2;
        b1 = -(1 + cw);
        b2 = (1 + cw) / 2;
      } else {
        b0 = (1 - cw) / 2;
        b1 = 1 - cw;
        b2 = (1 - cw) / 2;
      }
    }

    b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
    const z = this.z;
    for (let ch = 0; ch < 2; ch++) {
      const arr = ch === 0 ? this.L : this.R;
      const o = ch * 4;
      let x1 = z[o], x2 = z[o + 1], y1 = z[o + 2], y2 = z[o + 3];
      for (let s = 0; s < BLOCK; s++) {
        const x = arr[s];
        const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1; x1 = x;
        y2 = y1; y1 = Math.abs(y) < 1e-25 ? 0 : y;
        arr[s] = y1;
      }
      z[o] = x1; z[o + 1] = x2; z[o + 2] = y1; z[o + 3] = y2;
    }
  }
}

class SourceNode extends OfflineNode {
  constructor(c) {
    super(c);
    this.t1 = -1;
    this.t2 = Infinity;
    this.onended = null;
    this._firedEnd = false;
  }
  start(t = 0) {
    assertNonNegTime(t, 'source.start');
    this.t1 = t;
  }
  stop(t = 0) {
    assertNonNegTime(t, 'source.stop');
    this.t2 = t;
  }
  gate(s) {
    const t = this.ctx.t0 + s * this.ctx.dt;
    return this.t1 >= 0 && t >= this.t1 && t < this.t2;
  }
  process() {
    if (this.t1 < 0 || this.ctx.t0 + BLOCK * this.ctx.dt < this.t1) {
      this.L.fill(0); this.R.fill(0); return;
    }
    if (this.ctx.t0 >= this.t2) {
      this.L.fill(0); this.R.fill(0);
      if (!this._firedEnd) {
        this._firedEnd = true;
        this.dead = true;
        if (typeof this.onended === 'function') this.onended();
      }
      return;
    }
    if (!this.gen(this.L, this.R)) this.R.set(this.L);
  }
}

const polyBlep = (t, dt) => (
  t < dt ? (t /= dt, t + t - t * t - 1)
    : t > 1 - dt ? (t = (t - 1) / dt, t * t + t + t + 1) : 0
);

class OscNode extends SourceNode {
  constructor(c) {
    super(c);
    this.type = 'sine';
    this.frequency = new OfflineParam(c, 440, 'oscFreq');
    this.detune = new OfflineParam(c, 0, 'detune');
    this.ph = 0;
  }
  gen(o) {
    const f = this.frequency.fill(this.ctx.t0, this.ctx.dt);
    const sr = this.ctx.sampleRate;
    const ty = this.type;
    for (let s = 0; s < BLOCK; s++) {
      if (!this.gate(s)) { o[s] = 0; continue; }
      const inc = Math.min(0.49, Math.abs(f[s]) / sr);
      const p = this.ph;
      let v;
      if (ty === 'sine') v = Math.sin(TAU * p);
      else if (ty === 'sawtooth') v = 2 * p - 1 - polyBlep(p, inc);
      else if (ty === 'square') {
        v = (p < 0.5 ? 1 : -1) + polyBlep(p, inc) - polyBlep((p + 0.5) % 1, inc);
      } else {
        // Exact phase-locked triangle wave (zero DC drift unlike leaky integrator)
        v = p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4;
      }
      o[s] = v;
      this.ph = (p + inc) % 1;
    }
    return false;
  }
}

class BufSrcNode extends SourceNode {
  constructor(c) {
    super(c);
    this.buffer = null;
    this.loop = false;
    this.playbackRate = new OfflineParam(c, 1, 'playbackRate');
    this.pos = 0;
    this.off = 0;
    this.dur = Infinity;
    this.began = false;
  }
  start(t = 0, off = 0, dur) {
    super.start(t);
    assertNonNegTime(off, 'bufsrc.offset');
    this.off = off;
    if (dur !== undefined) this.dur = dur;
  }
  gen(left, right) {
    const buf = this.buffer;
    const a = buf ? buf.getChannelData(0) : null;
    const b = buf && buf.numberOfChannels > 1 ? buf.getChannelData(1) : a;
    const n = a ? a.length : 0;
    const rate = this.playbackRate.fill(this.ctx.t0, this.ctx.dt)[0] * (buf ? buf.sampleRate / this.ctx.sampleRate : 1);
    for (let s = 0; s < BLOCK; s++) {
      left[s] = 0; right[s] = 0;
      if (!this.gate(s) || !n) continue;
      if (!this.began) {
        this.began = true;
        this.pos = (this.off * buf.sampleRate) % n;
        this.stopAt = this.t1 + this.dur;
      }
      if (this.ctx.t0 + s * this.ctx.dt >= this.stopAt) continue;
      let p = this.pos;
      if (p >= n) {
        if (this.loop) p %= n;
        else continue;
      }
      const i = p | 0;
      const j = i + 1 < n ? i + 1 : this.loop ? 0 : i;
      const fr = p - i;
      left[s] = a[i] + (a[j] - a[i]) * fr;
      right[s] = b[i] + (b[j] - b[i]) * fr;
      this.pos = p + rate;
    }
    return true;
  }
}

class StereoPannerNode extends OfflineNode {
  constructor(c) {
    super(c);
    this.pan = new OfflineParam(c, 0, 'pan');
  }
  process() {
    this.mix();
    const pan = this.pan.fill(this.ctx.t0, this.ctx.dt);
    for (let s = 0; s < BLOCK; s++) {
      const p = Math.max(-1, Math.min(1, pan[s]));
      const x = (p + 1) * 0.5;
      const gL = Math.cos(x * Math.PI * 0.5);
      const gR = Math.sin(x * Math.PI * 0.5);
      const l = this.L[s], r = this.R[s];
      if (p <= 0) {
        this.L[s] = l + r * gL;
        this.R[s] = r * gR;
      } else {
        this.L[s] = l * gL;
        this.R[s] = r + l * gR;
      }
    }
  }
}

class ShaperNode extends OfflineNode {
  constructor(c) {
    super(c);
    this.curve = null;
    this.oversample = 'none';
  }
  process() {
    this.mix();
    const cv = this.curve;
    if (!cv || cv.length < 2) return;
    const n = cv.length - 1;
    for (let ch = 0; ch < 2; ch++) {
      const arr = ch === 0 ? this.L : this.R;
      for (let s = 0; s < BLOCK; s++) {
        const x = Math.max(-1, Math.min(1, arr[s]));
        const p = ((x + 1) * 0.5) * n;
        const i = p | 0;
        const fr = p - i;
        arr[s] = cv[i] + (cv[Math.min(n, i + 1)] - cv[i]) * fr;
      }
    }
  }
}

class CompNode extends OfflineNode {
  constructor(c) {
    super(c);
    this.threshold = new OfflineParam(c, -24, 'threshold');
    this.knee = new OfflineParam(c, 30, 'knee');
    this.ratio = new OfflineParam(c, 12, 'ratio');
    this.attack = new OfflineParam(c, 0.003, 'attack');
    this.release = new OfflineParam(c, 0.25, 'release');
    this.env = 0;
  }
  process() {
    this.mix();
    const sr = this.ctx.sampleRate;
    const th = this.threshold.value;
    const kn = Math.max(0.01, this.knee.value);
    const ra = Math.max(1, this.ratio.value);
    const ca = Math.exp(-1 / (sr * Math.max(1e-4, this.attack.value)));
    const cr = Math.exp(-1 / (sr * Math.max(1e-3, this.release.value)));
    const curve = (x) => {
      const o = x - th;
      if (o <= 0) return 0;
      if (o <= kn) return (1 - 1 / ra) * o * o / (2 * kn);
      return o - (kn / 2 + kn / (2 * ra) + (o - kn) / ra);
    };
    for (let s = 0; s < BLOCK; s++) {
      const lv = Math.max(Math.abs(this.L[s]), Math.abs(this.R[s]));
      this.env = lv > this.env ? ca * this.env + (1 - ca) * lv : cr * this.env + (1 - cr) * lv;
      const db = 20 * Math.log10(this.env + 1e-9);
      const g = Math.pow(10, -curve(db) / 20);
      this.L[s] *= g;
      this.R[s] *= g;
    }
  }
}

class DelayNode extends OfflineNode {
  constructor(c, maxSec = 1.0) {
    super(c);
    this.delayTime = new OfflineParam(c, 0, 'delayTime');
    this.n = Math.ceil(Math.max(0.05, maxSec) * c.sampleRate) + BLOCK;
    this.bufL = new Float32Array(this.n);
    this.bufR = new Float32Array(this.n);
    this.w = 0;
  }
  process() {
    this.mix();
    const dt = this.delayTime.fill(this.ctx.t0, this.ctx.dt);
    const sr = this.ctx.sampleRate;
    const top = this.n - BLOCK - 2;
    for (let s = 0; s < BLOCK; s++) {
      const d = Math.max(0, Math.min(top, dt[s] * sr));
      const di = d | 0;
      const fr = d - di;
      this.bufL[this.w] = this.L[s];
      this.bufR[this.w] = this.R[s];
      const i0 = (this.w - di + this.n) % this.n;
      const i1 = (i0 - 1 + this.n) % this.n;
      this.L[s] = this.bufL[i0] * (1 - fr) + this.bufL[i1] * fr;
      this.R[s] = this.bufR[i0] * (1 - fr) + this.bufR[i1] * fr;
      this.w = (this.w + 1) % this.n;
    }
  }
}

function ifftRadix2(re, im) {
  const n = re.length;
  for (let i = 0; i < n; i++) im[i] = -im[i];
  fftRadix2(re, im);
  const inv = 1 / n;
  for (let i = 0; i < n; i++) {
    re[i] *= inv;
    im[i] = -im[i] * inv;
  }
}

// Exact zero-latency uniformly partitioned overlap-add FFT ConvolverNode (B=128, Nfft=256)
class ConvolverNode extends OfflineNode {
  constructor(c) {
    super(c);
    this._buffer = null;
    this.normalize = true;
    this.parts = null;
    this.ovL = new Float32Array(BLOCK);
    this.ovR = new Float32Array(BLOCK);
    this.head = 0;
  }
  get buffer() { return this._buffer; }
  set buffer(b) {
    this._buffer = b;
    this.ovL.fill(0);
    this.ovR.fill(0);
    this.head = 0;
    if (!b) { this.parts = null; return; }
    const NFFT = BLOCK * 2;
    const srcL = b.getChannelData(0);
    const srcR = b.numberOfChannels > 1 ? b.getChannelData(1) : srcL;
    const ratio = b.sampleRate / this.ctx.sampleRate;
    const outLen = Math.max(1, Math.floor(srcL.length / ratio));
    const numP = Math.ceil(outLen / BLOCK);
    const hLRe = [], hLIm = [], hRRe = [], hRIm = [];
    const xLRe = [], xLIm = [], xRRe = [], xRIm = [];
    for (let p = 0; p < numP; p++) {
      const rl = new Float64Array(NFFT), il = new Float64Array(NFFT);
      const rr = new Float64Array(NFFT), ir = new Float64Array(NFFT);
      const base = p * BLOCK;
      for (let s = 0; s < BLOCK; s++) {
        const idx = base + s;
        if (idx < outLen) {
          const si = Math.min(srcL.length - 1, (idx * ratio) | 0);
          rl[s] = srcL[si];
          rr[s] = srcR[si];
        }
      }
      fftRadix2(rl, il);
      fftRadix2(rr, ir);
      hLRe.push(rl); hLIm.push(il); hRRe.push(rr); hRIm.push(ir);
      xLRe.push(new Float64Array(NFFT)); xLIm.push(new Float64Array(NFFT));
      xRRe.push(new Float64Array(NFFT)); xRIm.push(new Float64Array(NFFT));
    }
    this.parts = {
      numP, hLRe, hLIm, hRRe, hRIm, xLRe, xLIm, xRRe, xRIm,
      yLRe: new Float64Array(NFFT), yLIm: new Float64Array(NFFT),
      yRRe: new Float64Array(NFFT), yRIm: new Float64Array(NFFT),
      nonzero: new Uint8Array(numP),
    };
  }
  process() {
    this.mix();
    const P = this.parts;
    if (!P) { this.L.fill(0); this.R.fill(0); return; }
    const NFFT = BLOCK * 2;
    const h = this.head;
    const xlRe = P.xLRe[h], xlIm = P.xLIm[h];
    const xrRe = P.xRRe[h], xrIm = P.xRIm[h];
    xlRe.fill(0); xlIm.fill(0); xrRe.fill(0); xrIm.fill(0);
    let any = 0;
    for (let s = 0; s < BLOCK; s++) {
      const l = this.L[s], r = this.R[s];
      xlRe[s] = l; xrRe[s] = r;
      if (l !== 0 || r !== 0) any = 1;
    }
    P.nonzero[h] = any;
    if (any) {
      fftRadix2(xlRe, xlIm);
      fftRadix2(xrRe, xrIm);
    }
    const yLRe = P.yLRe, yLIm = P.yLIm, yRRe = P.yRRe, yRIm = P.yRIm;
    yLRe.fill(0); yLIm.fill(0); yRRe.fill(0); yRIm.fill(0);
    let activeParts = 0;
    for (let p = 0; p < P.numP; p++) {
      const xi = (h - p + P.numP) % P.numP;
      if (!P.nonzero[xi]) continue;
      activeParts++;
      const aL = P.xLRe[xi], bL = P.xLIm[xi], cL = P.hLRe[p], dL = P.hLIm[p];
      const aR = P.xRRe[xi], bR = P.xRIm[xi], cR = P.hRRe[p], dR = P.hRIm[p];
      for (let k = 0; k < NFFT; k++) {
        yLRe[k] += aL[k] * cL[k] - bL[k] * dL[k];
        yLIm[k] += aL[k] * dL[k] + bL[k] * cL[k];
        yRRe[k] += aR[k] * cR[k] - bR[k] * dR[k];
        yRIm[k] += aR[k] * dR[k] + bR[k] * cR[k];
      }
    }
    if (activeParts > 0) {
      ifftRadix2(yLRe, yLIm);
      ifftRadix2(yRRe, yRIm);
    }
    for (let s = 0; s < BLOCK; s++) {
      this.L[s] = yLRe[s] + this.ovL[s];
      this.R[s] = yRRe[s] + this.ovR[s];
      this.ovL[s] = yLRe[BLOCK + s];
      this.ovR[s] = yRRe[BLOCK + s];
    }
    this.head = (h + 1) % P.numP;
  }
}

export class OfflineAudioContext {
  constructor({ sampleRate = 48000 } = {}) {
    this.sampleRate = sampleRate;
    this.dt = 1 / sampleRate;
    this.state = 'running';
    this.currentTime = 0;
    this.t0 = 0;
    this.frame = 0;
    this.destination = new OfflineNode(this);
  }
  async suspend() { this.state = 'suspended'; }
  async resume() { if (this.state !== 'closed') this.state = 'running'; }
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
  }
  createGain() { return new GainNode(this); }
  createBiquadFilter() { return new BiquadNode(this); }
  createOscillator() { return new OscNode(this); }
  createBufferSource() { return new BufSrcNode(this); }
  createStereoPanner() { return new StereoPannerNode(this); }
  createWaveShaper() { return new ShaperNode(this); }
  createDynamicsCompressor() { return new CompNode(this); }
  createDelay(maxSec = 1.0) { return new DelayNode(this, maxSec); }
  createConvolver() { return new ConvolverNode(this); }

  render(seconds, onTick = null, tickStep = 0.05) {
    const blocks = Math.ceil((seconds * this.sampleRate) / BLOCK);
    const L = new Float32Array(blocks * BLOCK);
    const R = new Float32Array(blocks * BLOCK);
    const baseTime = this.currentTime;
    let nextTick = baseTime;
    for (let b = 0; b < blocks; b++) {
      this.t0 = this.currentTime = baseTime + b * BLOCK * this.dt;
      while (onTick && this.currentTime >= nextTick) {
        onTick(nextTick);
        nextTick += tickStep;
      }
      this.frame++;
      const [l, r] = this.destination.pull();
      L.set(l, b * BLOCK);
      R.set(r, b * BLOCK);
    }
    this.t0 = this.currentTime = baseTime + blocks * BLOCK * this.dt;
    return [L, R];
  }
}

// Fast in-place iterative radix-2 Cooley-Tukey FFT
export function fftRadix2(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
      tmp = im[i]; im[i] = im[j]; im[j] = tmp;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -TAU / len;
    const wRe = Math.cos(ang), wIm = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let curRe = 1, curIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j], uIm = im[i + j];
        const vRe = re[i + j + half] * curRe - im[i + j + half] * curIm;
        const vIm = re[i + j + half] * curIm + im[i + j + half] * curRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nRe;
      }
    }
  }
}

/**
 * Analyze a stereo PCM render (48 kHz) for dynamics, DC purity, click artifacts,
 * attack speed, and 6-band Welch FFT psychoacoustic spectral balance.
 */
export function analyzePcm(L, R, sampleRate = 48000) {
  const n = L.length;
  let peak = 0;
  let sumL = 0, sumR = 0;
  let sumSq = 0;
  let midSq = 0, sideSq = 0;
  let harshClips = 0;
  let nonFinite = 0;

  for (let i = 0; i < n; i++) {
    const l = L[i], r = R[i];
    if (!Number.isFinite(l) || !Number.isFinite(r)) { nonFinite++; continue; }
    const al = Math.abs(l), ar = Math.abs(r);
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
    if (al > 0.975 || ar > 0.975) harshClips++;
    sumL += l;
    sumR += r;
    sumSq += 0.5 * (l * l + r * r);
    const mid = 0.5 * (l + r), side = 0.5 * (l - r);
    midSq += mid * mid;
    sideSq += side * side;
  }

  // Active window: samples where envelope > 1% of peak (measures real RMS & crest factor of the sound, not silence)
  const thresh = Math.max(1e-5, peak * 0.015);
  let firstIdx = 0, lastIdx = n - 1;
  while (firstIdx < n && Math.max(Math.abs(L[firstIdx]), Math.abs(R[firstIdx])) < thresh) firstIdx++;
  while (lastIdx > firstIdx && Math.max(Math.abs(L[lastIdx]), Math.abs(R[lastIdx])) < thresh) lastIdx--;
  let activeSq = 0;
  const activeLen = Math.max(1, lastIdx - firstIdx + 1);
  for (let i = firstIdx; i <= lastIdx; i++) {
    activeSq += 0.5 * (L[i] * L[i] + R[i] * R[i]);
  }
  const activeRms = Math.sqrt(activeSq / activeLen);
  const fullRms = Math.sqrt(sumSq / Math.max(1, n));
  const peakDb = 20 * Math.log10(peak + 1e-12);
  const activeRmsDb = 20 * Math.log10(activeRms + 1e-12);
  const crestDb = peakDb - activeRmsDb;

  // Attack time: first sample reaching 85% of peak minus onset
  let peakReachIdx = firstIdx;
  const p85 = peak * 0.85;
  for (let i = firstIdx; i <= lastIdx; i++) {
    if (Math.max(Math.abs(L[i]), Math.abs(R[i])) >= p85) {
      peakReachIdx = i;
      break;
    }
  }
  const attackMs = ((peakReachIdx - firstIdx) / sampleRate) * 1000;

  // End-of-buffer tail click check (last 3 ms)
  const tailN = Math.min(n, Math.floor(sampleRate * 0.003));
  let tailEndPeak = 0;
  for (let i = n - tailN; i < n; i++) {
    tailEndPeak = Math.max(tailEndPeak, Math.abs(L[i]), Math.abs(R[i]));
  }

  // Welch FFT periodogram (2048-point Hann window, 50% overlap over active window)
  const winSize = 2048;
  const hop = 1024;
  const magSq = new Float64Array(winSize >> 1);
  const re = new Float64Array(winSize);
  const im = new Float64Array(winSize);
  const hann = new Float64Array(winSize);
  for (let i = 0; i < winSize; i++) hann[i] = 0.5 * (1 - Math.cos((TAU * i) / (winSize - 1)));

  let frames = 0;
  const startF = Math.max(0, firstIdx - 64);
  const endF = Math.min(n, Math.max(startF + winSize, lastIdx + 256));
  for (let pos = startF; pos < endF; pos += hop) {
    re.fill(0); im.fill(0);
    for (let i = 0; i < winSize; i++) {
      const idx = pos + i;
      const mono = idx < n ? 0.5 * (L[idx] + R[idx]) : 0;
      re[i] = mono * hann[i];
    }
    fftRadix2(re, im);
    for (let b = 1; b < (winSize >> 1); b++) {
      magSq[b] += re[b] * re[b] + im[b] * im[b];
    }
    frames++;
    if (pos + winSize >= endF) break;
  }

  const binHz = sampleRate / winSize;
  const rawBands = { sub: 0, lowMid: 0, mid: 0, presence: 0, harsh: 0, air: 0 };
  let totalE = 0, weightedF = 0;
  let logSum = 0, linSum = 0, flatBins = 0;
  for (let b = 1; b < (winSize >> 1); b++) {
    const f = b * binHz;
    if (f < 20 || f > 16000) continue;
    const e = magSq[b] / Math.max(1, frames);
    totalE += e;
    weightedF += f * e;
    if (f < 80) rawBands.sub += e;
    else if (f < 350) rawBands.lowMid += e;
    else if (f < 1500) rawBands.mid += e;
    else if (f < 3200) rawBands.presence += e;
    else if (f < 6200) rawBands.harsh += e;
    else rawBands.air += e;

    if (f >= 80 && f <= 8000) {
      logSum += Math.log(e + 1e-18);
      linSum += e;
      flatBins++;
    }
  }
  const denom = totalE + 1e-18;
  const bands = {
    sub: rawBands.sub / denom,
    lowMid: rawBands.lowMid / denom,
    mid: rawBands.mid / denom,
    presence: rawBands.presence / denom,
    harsh: rawBands.harsh / denom,
    air: rawBands.air / denom,
  };
  const centroidHz = weightedF / denom;
  const spectralFlatness = flatBins > 0
    ? Math.exp(logSum / flatBins) / ((linSum / flatBins) + 1e-18)
    : 0;

  return {
    nonFinite,
    peak,
    peakDb,
    fullRms,
    activeRms,
    activeRmsDb,
    crestDb,
    dcOffset: Math.max(Math.abs(sumL / n), Math.abs(sumR / n)),
    harshClipRatio: harshClips / Math.max(1, n),
    attackMs,
    activeDurMs: (activeLen / sampleRate) * 1000,
    tailEndPeak,
    centroidHz,
    spectralFlatness,
    stereoWidth: Math.sqrt(sideSq / (midSq + 1e-12)),
    bands,
  };
}

/**
 * Measure round-robin timbre/timing variation across N repeated takes of the same cue.
 * Each take is { L, R, metrics }.
 */
export function measureVariation(takes) {
  let maxPairCorr = -1;
  let sumCorr = 0;
  let pairs = 0;
  const centroids = takes.map(t => t.metrics.centroidHz);
  const cMin = Math.min(...centroids);
  const cMax = Math.max(...centroids);
  const cMean = centroids.reduce((a, b) => a + b, 0) / Math.max(1, centroids.length);

  for (let i = 0; i < takes.length; i++) {
    for (let j = i + 1; j < takes.length; j++) {
      const a = takes[i].L, b = takes[j].L;
      const n = Math.min(a.length, b.length);
      let dot = 0, ea = 0, eb = 0;
      for (let k = 0; k < n; k++) {
        dot += a[k] * b[k];
        ea += a[k] * a[k];
        eb += b[k] * b[k];
      }
      const corr = Math.abs(dot) / (Math.sqrt(ea * eb) + 1e-12);
      if (corr > maxPairCorr) maxPairCorr = corr;
      sumCorr += corr;
      pairs++;
    }
  }
  return {
    maxPairCorr,
    meanPairCorr: pairs ? sumCorr / pairs : 1,
    centroidSpreadPct: cMean > 1 ? ((cMax - cMin) / cMean) * 100 : 0,
  };
}
