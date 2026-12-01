// Offline synthesiser + composer for Nizam's music and sound effects.
// node art/audio/synth.mjs [only,names]  -> art/audio/out/*.wav  (then encode.sh -> public/assets/audio/*.ogg)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'out');
fs.mkdirSync(OUT, { recursive: true });
const SR = 44100;
const TAU = Math.PI * 2;
const ONLY = process.argv[2] ? process.argv[2].split(',') : null;

// ------------------------------------------------------------------ rng
let seed = 12345;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const rr = (a, b) => a + (b - a) * rnd();
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

// ------------------------------------------------------------------ buffers
class Track {
  constructor(sec) {
    this.n = Math.ceil(sec * SR);
    this.L = new Float32Array(this.n);
    this.R = new Float32Array(this.n);
  }
  add(buf, t, gain = 1, pan = 0) {
    const off = Math.floor(t * SR);
    const gl = gain * Math.cos(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
    const gr = gain * Math.sin(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
    for (let i = 0; i < buf.length; i++) {
      const j = off + i;
      if (j < 0 || j >= this.n) continue;
      this.L[j] += buf[i] * gl;
      this.R[j] += buf[i] * gr;
    }
  }
  mix(other, gain = 1) {
    for (let i = 0; i < Math.min(this.n, other.n); i++) {
      this.L[i] += other.L[i] * gain;
      this.R[i] += other.R[i] * gain;
    }
  }
}

// ------------------------------------------------------------------ dsp primitives
function biquad(buf, type, freq, q = 0.707, gainDb = 0) {
  const w = (TAU * Math.min(freq, SR * 0.45)) / SR, c = Math.cos(w), s = Math.sin(w), a = s / (2 * q);
  const A = Math.pow(10, gainDb / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'lp') [b0, b1, b2, a0, a1, a2] = [(1 - c) / 2, 1 - c, (1 - c) / 2, 1 + a, -2 * c, 1 - a];
  else if (type === 'hp') [b0, b1, b2, a0, a1, a2] = [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + a, -2 * c, 1 - a];
  else if (type === 'bp') [b0, b1, b2, a0, a1, a2] = [a, 0, -a, 1 + a, -2 * c, 1 - a];
  else if (type === 'peak') [b0, b1, b2, a0, a1, a2] = [1 + a * A, -2 * c, 1 - a * A, 1 + a / A, -2 * c, 1 - a / A];
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const out = new Float32Array(buf.length);
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    out[i] = y;
  }
  return out;
}

/** time-varying one-pole lowpass: cutoff(i) in Hz */
function lpVar(buf, cutoffFn) {
  const out = new Float32Array(buf.length);
  let y = 0;
  for (let i = 0; i < buf.length; i++) {
    const fc = cutoffFn(i / SR);
    const a = 1 - Math.exp((-TAU * fc) / SR);
    y += a * (buf[i] - y);
    out[i] = y;
  }
  return out;
}

/** 2-pole resonant lowpass (state variable) with time-varying cutoff */
function svfLP(buf, cutoffFn, res = 0.2) {
  const out = new Float32Array(buf.length);
  let low = 0, band = 0;
  for (let i = 0; i < buf.length; i++) {
    const f = 2 * Math.sin((Math.PI * Math.min(cutoffFn(i / SR), SR * 0.2)) / SR);
    const q = 1 - res;
    low += f * band;
    const high = buf[i] - low - q * band;
    band += f * high;
    out[i] = low;
  }
  return out;
}

function env(n, a, d, s, r, dur) {
  // dur = note-on seconds; total buffer n samples
  const out = new Float32Array(n);
  const A = a * SR, D = d * SR, ON = dur * SR, R = r * SR;
  for (let i = 0; i < n; i++) {
    let v;
    if (i < A) v = i / A;
    else if (i < A + D) v = 1 - (1 - s) * ((i - A) / D);
    else v = s;
    if (i > ON) v *= Math.max(0, 1 - (i - ON) / R);
    out[i] = v;
  }
  return out;
}

function noise(n, color = 'white') {
  const out = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0, last = 0;
  for (let i = 0; i < n; i++) {
    const w = rnd() * 2 - 1;
    if (color === 'white') out[i] = w;
    else if (color === 'pink') {
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      out[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2;
    } else {
      last = (last + 0.02 * w) / 1.02;
      out[i] = last * 3.5;
    }
  }
  return out;
}

function saw(phase) {
  return 2 * (phase - Math.floor(phase + 0.5));
}

/** band-limited-ish saw via polyBLEP */
function blepSaw(n, freqFn, detune = 0) {
  const out = new Float32Array(n);
  let ph = rnd();
  for (let i = 0; i < n; i++) {
    const f = freqFn(i / SR) * Math.pow(2, detune / 1200);
    const dt = f / SR;
    ph += dt;
    if (ph >= 1) ph -= 1;
    let v = 2 * ph - 1;
    if (ph < dt) {
      const t = ph / dt;
      v -= t + t - t * t - 1;
    } else if (ph > 1 - dt) {
      const t = (ph - 1) / dt;
      v -= t * t + t + t + 1;
    }
    out[i] = v;
  }
  return out;
}

function sine(n, freqFn, ph0 = 0) {
  const out = new Float32Array(n);
  let ph = ph0;
  for (let i = 0; i < n; i++) {
    ph += freqFn(i / SR) / SR;
    out[i] = Math.sin(TAU * ph);
  }
  return out;
}

function mul(a, b) {
  for (let i = 0; i < a.length; i++) a[i] *= b[i];
  return a;
}
function scale(a, g) {
  for (let i = 0; i < a.length; i++) a[i] *= g;
  return a;
}
function addInto(a, b, g = 1) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) a[i] += b[i] * g;
  return a;
}
function tanhSat(a, drive = 1.5) {
  for (let i = 0; i < a.length; i++) a[i] = Math.tanh(a[i] * drive) / Math.tanh(drive);
  return a;
}

// Freeverb-style stereo reverb
function reverb(track, room = 0.84, damp = 0.3, wet = 1) {
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const alls = [556, 441, 341, 225];
  const proc = (inp, spread) => {
    const out = new Float32Array(inp.length);
    for (const len0 of combs) {
      const len = len0 + spread;
      const buf = new Float32Array(len);
      let idx = 0, store = 0;
      for (let i = 0; i < inp.length; i++) {
        const o = buf[idx];
        store = o * (1 - damp) + store * damp;
        buf[idx] = inp[i] * 0.015 + store * room;
        idx = (idx + 1) % len;
        out[i] += o;
      }
    }
    for (const len0 of alls) {
      const len = len0 + spread;
      const buf = new Float32Array(len);
      let idx = 0;
      for (let i = 0; i < out.length; i++) {
        const b = buf[idx];
        const x = out[i];
        out[i] = -x + b;
        buf[idx] = x + b * 0.5;
        idx = (idx + 1) % len;
      }
    }
    return out;
  };
  const r = new Track(track.n / SR);
  r.L = proc(track.L, 0);
  r.R = proc(track.R, 23);
  for (let i = 0; i < r.n; i++) {
    r.L[i] *= wet;
    r.R[i] *= wet;
  }
  return r;
}

// ------------------------------------------------------------------ instruments
const vib = (f, rate = 5.2, depth = 0.004, delay = 0.25) => (t) => f * (1 + depth * Math.min(1, t / Math.max(0.01, delay)) * Math.sin(TAU * rate * t));

function strings(midi, dur, { att = 0.35, rel = 0.6, bright = 1800, voices = 6, vel = 1 } = {}) {
  const n = Math.ceil((dur + rel + 0.1) * SR);
  const f = mtof(midi);
  const out = new Float32Array(n);
  for (let v = 0; v < voices; v++) {
    const det = (v - (voices - 1) / 2) * 7 + rr(-2, 2);
    addInto(out, blepSaw(n, vib(f, rr(4.6, 5.6), 0.0035, 0.4), det), 1 / voices);
  }
  let o = svfLP(out, (t) => bright * (0.55 + 0.45 * Math.min(1, t / (att * 1.5))) * (0.8 + 0.2 * vel), 0.1);
  o = biquad(o, 'hp', 70);
  o = biquad(o, 'peak', 2600, 1.2, -4);
  return scale(mul(o, env(n, att, 0.3, 0.85, rel, dur)), 0.5 * vel);
}

function spiccato(midi, dur, vel = 1) {
  const n = Math.ceil((dur + 0.3) * SR);
  const f = mtof(midi);
  const o = new Float32Array(n);
  for (let v = 0; v < 4; v++) addInto(o, blepSaw(n, () => f, (v - 1.5) * 8), 0.25);
  let s = svfLP(o, (t) => 300 + 2200 * Math.exp(-t * 14), 0.2);
  s = biquad(s, 'hp', 50);
  return scale(mul(s, env(n, 0.008, Math.min(0.22, dur), 0.25, 0.12, dur * 0.8)), 0.7 * vel);
}

function brass(midi, dur, { vel = 1, att = 0.06, bright = 1 } = {}) {
  const n = Math.ceil((dur + 0.5) * SR);
  const f = mtof(midi);
  const o = blepSaw(n, vib(f, 5.5, 0.005, 0.35), 0);
  addInto(o, blepSaw(n, vib(f, 5.3, 0.005, 0.35), 9), 0.8);
  const e = env(n, att, 0.25, 0.8, 0.35, dur);
  let s = svfLP(o, (t) => (500 + 2400 * bright * vel * Math.min(1, t / (att * 2.5)) * (0.75 + 0.25 * Math.exp(-t * 2))), 0.25);
  s = biquad(s, 'peak', 1200, 1.0, 3);
  s = tanhSat(s, 1.3);
  return scale(mul(s, e), 0.38 * vel);
}

function choir(midi, dur, { vel = 1, vowel = 'a' } = {}) {
  const n = Math.ceil((dur + 1.2) * SR);
  const f = mtof(midi);
  const src = new Float32Array(n);
  for (let v = 0; v < 5; v++) addInto(src, blepSaw(n, vib(f, rr(4.5, 5.5), 0.006, 0.6), (v - 2) * 11 + rr(-3, 3)), 0.2);
  addInto(src, noise(n, 'pink'), 0.04);
  const F = { a: [[800, 6], [1150, 7], [2900, 9]], o: [[450, 6], [800, 7], [2830, 9]], u: [[325, 6], [700, 7], [2530, 9]] }[vowel];
  const out = new Float32Array(n);
  F.forEach(([fr, q], k) => addInto(out, biquad(src, 'bp', fr, q), [1, 0.6, 0.25][k]));
  return scale(mul(out, env(n, 0.7, 0.4, 0.9, 1.1, dur)), 1.4 * vel);
}

function flute(midi, dur, vel = 1) {
  const n = Math.ceil((dur + 0.4) * SR);
  const f = mtof(midi);
  const fr = vib(f, 5.4, 0.008, 0.3);
  const o = sine(n, fr);
  addInto(o, sine(n, (t) => fr(t) * 2), 0.18);
  addInto(o, sine(n, (t) => fr(t) * 3), 0.05);
  const br = biquad(noise(n, 'white'), 'bp', f * 2, 2.5);
  addInto(o, br, 0.14);
  return scale(mul(o, env(n, 0.07, 0.2, 0.85, 0.22, dur)), 0.32 * vel);
}

/** Karplus-Strong plucked string (oud / lute / harp) */
function pluck(midi, dur, { bright = 0.5, decay = 0.996, vel = 1, body = 1 } = {}) {
  const n = Math.ceil((dur + 1.2) * SR);
  const f = mtof(midi);
  const N = Math.max(2, Math.round(SR / f));
  const buf = new Float32Array(N);
  for (let i = 0; i < N; i++) buf[i] = (rnd() * 2 - 1) * (1 - bright) + (i < N / 2 ? 1 : -1) * bright * 0.6;
  // pre-filter excitation
  let p = 0;
  for (let i = 0; i < N; i++) {
    p += 0.5 * (buf[i] - p);
    buf[i] = p;
  }
  const out = new Float32Array(n);
  let idx = 0, last = 0;
  for (let i = 0; i < n; i++) {
    const cur = buf[idx];
    const nv = decay * (0.5 * (cur + last));
    last = cur;
    buf[idx] = nv;
    out[i] = cur;
    idx = (idx + 1) % N;
  }
  let o = body ? biquad(out, 'peak', 220, 1.2, 5) : out;
  o = biquad(o, 'hp', 60);
  const e = env(n, 0.002, 0.05, 1, 0.3, dur + 0.6);
  return scale(mul(o, e), 0.6 * vel);
}

function taiko(vel = 1, pitch = 1) {
  const n = Math.ceil(1.6 * SR);
  const body = sine(n, (t) => (52 + 90 * Math.exp(-t * 18)) * pitch);
  mul(body, env(n, 0.002, 0.9, 0, 0.1, 0.9));
  const nz = biquad(noise(n, 'white'), 'lp', 900);
  mul(nz, env(n, 0.001, 0.12, 0, 0.05, 0.1));
  const click = biquad(noise(n, 'white'), 'bp', 2500, 1.5);
  mul(click, env(n, 0.0005, 0.015, 0, 0.01, 0.01));
  addInto(body, nz, 0.6);
  addInto(body, click, 0.25);
  return tanhSat(scale(body, 0.9 * vel), 1.6);
}

function frameDrum(vel = 1, accent = false) {
  const n = Math.ceil(0.5 * SR);
  const body = sine(n, (t) => 160 + 120 * Math.exp(-t * 30));
  mul(body, env(n, 0.001, accent ? 0.3 : 0.12, 0, 0.05, 0.2));
  const sk = biquad(noise(n, 'white'), 'bp', 1400, 1.2);
  mul(sk, env(n, 0.0005, 0.05, 0, 0.02, 0.04));
  const jing = biquad(noise(n, 'white'), 'hp', 6500);
  mul(jing, env(n, 0.001, 0.18, 0, 0.05, 0.15));
  addInto(body, sk, 0.5);
  addInto(body, jing, accent ? 0.25 : 0.12);
  return scale(body, 0.5 * vel);
}

function timpani(midi, vel = 1, roll = 0) {
  const dur = roll || 1.8;
  const n = Math.ceil((dur + 1.6) * SR);
  const f = mtof(midi);
  const out = new Float32Array(n);
  const hits = roll ? Math.floor(roll * 16) : 1;
  for (let h = 0; h < hits; h++) {
    const t0 = roll ? h / 16 + rr(0, 0.012) : 0;
    const v = roll ? 0.25 + 0.75 * Math.pow(h / hits, 1.5) : 1;
    const m = Math.ceil(1.6 * SR);
    const s = sine(m, (t) => f * (1 + 0.04 * Math.exp(-t * 10)));
    addInto(s, sine(m, () => f * 1.5), 0.35);
    addInto(s, sine(m, () => f * 1.98), 0.18);
    mul(s, env(m, 0.002, 1.4, 0, 0.1, 1.4));
    const nz = biquad(noise(m, 'white'), 'lp', 600);
    mul(nz, env(m, 0.001, 0.05, 0, 0.02, 0.03));
    addInto(s, nz, 0.5);
    const off = Math.floor(t0 * SR);
    for (let i = 0; i < m && off + i < n; i++) out[off + i] += s[i] * v;
  }
  return scale(out, 0.55 * vel);
}

function cymbal(dur = 3, swell = true) {
  const n = Math.ceil((dur + 1) * SR);
  let s = biquad(noise(n, 'white'), 'hp', 5000);
  s = biquad(s, 'peak', 9000, 1, 4);
  const e = swell ? env(n, dur * 0.85, 0.1, 1, 0.8, dur) : env(n, 0.002, dur, 0, 0.3, dur);
  return scale(mul(s, e), 0.16);
}

// ------------------------------------------------------------------ helpers for composing
const BPMs = {};
function beat(bpm) {
  return 60 / bpm;
}
const chordNotes = (root, type) => {
  const iv = { m: [0, 3, 7], M: [0, 4, 7], sus: [0, 5, 7], dim: [0, 3, 6], m7: [0, 3, 7, 10] }[type];
  return iv.map((x) => root + x);
};

function master(track, gain = 0.9, revWet = 0.25, room = 0.86) {
  const rv = reverb(track, room, 0.35, 1);
  const out = new Track(track.n / SR);
  out.mix(track, 1);
  out.mix(rv, revWet);
  // normalise + soft limit
  let peak = 0;
  for (let i = 0; i < out.n; i++) peak = Math.max(peak, Math.abs(out.L[i]), Math.abs(out.R[i]));
  const g = gain / Math.max(peak, 1e-6);
  for (let i = 0; i < out.n; i++) {
    out.L[i] = Math.tanh(out.L[i] * g * 1.2) / Math.tanh(1.2);
    out.R[i] = Math.tanh(out.R[i] * g * 1.2) / Math.tanh(1.2);
  }
  return out;
}

/** crossfade the tail into the head so the loop is seamless */
function loopify(track, loopSec, fadeSec = 1.5) {
  const L = Math.floor(loopSec * SR), F = Math.floor(fadeSec * SR);
  const out = new Track(loopSec);
  for (let i = 0; i < L; i++) {
    out.L[i] = track.L[i];
    out.R[i] = track.R[i];
  }
  // tail beyond loop end is mixed into the start
  for (let i = 0; i < F && L + i < track.n; i++) {
    const k = i / F;
    out.L[i] = out.L[i] * Math.sqrt(k) + track.L[L + i] * Math.sqrt(1 - k);
    out.R[i] = out.R[i] * Math.sqrt(k) + track.R[L + i] * Math.sqrt(1 - k);
  }
  return out;
}

function writeWav(name, track) {
  const n = track.n;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(track.L[i] * 32767))), 44 + i * 4);
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(track.R[i] * 32767))), 46 + i * 4);
  }
  fs.writeFileSync(path.join(OUT, name + '.wav'), buf);
  console.log('wrote', name, (n / SR).toFixed(1) + 's');
}

function mono(buf, gain = 1) {
  const t = new Track(buf.length / SR);
  t.add(buf, 0, gain, 0);
  return t;
}

function normalizeMono(buf, peak = 0.9) {
  let p = 0;
  for (const v of buf) p = Math.max(p, Math.abs(v));
  return scale(buf, peak / Math.max(p, 1e-6));
}

// =================================================================== MUSIC
const D2 = 38, D3 = 50, D4 = 62, D5 = 74;

function titleTheme() {
  seed = 101;
  const bpm = 70, b = beat(bpm), bar = 4 * b;
  const bars = 26;
  const T = new Track(bars * bar + 6);
  // chords: (root midi, type) per bar
  const prog = [
    [D3, 'm'], [D3, 'm'], [D3, 'sus'], [D3, 'm'],
    [D3, 'm'], [46, 'M'], [41, 'M'], [48, 'M'], [D3, 'm'], [43, 'm'], [46, 'M'], [45, 'M'],
    [D3, 'm'], [46, 'M'], [41, 'M'], [48, 'M'], [D3, 'm'], [43, 'm'], [46, 'M'], [45, 'M'],
    [46, 'M'], [48, 'M'], [D3, 'm'], [45, 'M'], [D3, 'm'], [D3, 'm'],
  ];
  // intro timpani roll + drone
  T.add(timpani(D2, 0.9, bar * 3.6), 0, 0.9, 0);
  for (let i = 0; i < bars; i++) {
    const [root, type] = prog[i];
    const t = i * bar;
    const full = i >= 12;
    // low strings sustained
    T.add(strings(root - 12, bar * 0.98, { att: 0.5, bright: 900, vel: i < 4 ? 0.7 : 0.9 }), t, 0.55, -0.2);
    for (const nn of chordNotes(root, type)) T.add(strings(nn + 12, bar * 0.98, { att: 0.6, bright: 1600, vel: full ? 0.8 : 0.55 }), t, 0.25, rr(-0.5, 0.5));
    if (i >= 2) T.add(choir(root + 12 + (type === 'M' ? 4 : 3), bar, { vel: full ? 0.7 : 0.4, vowel: i % 2 ? 'o' : 'a' }), t, 0.3, 0.3);
    if (full || i === 4 || i === 8) {
      T.add(taiko(1, 1), t, 0.8, 0);
      T.add(taiko(0.6, 1.05), t + 2 * b, 0.6, 0.1);
      if (i % 2) T.add(taiko(0.5, 1.1), t + 3.5 * b, 0.5, -0.1);
    }
    if (i >= 4 && i < 24 && i % 4 === 0) T.add(cymbal(bar * 0.9, true), t + bar * 0.1 - 0.0, 0.5, 0);
  }
  // horn melody (bars 4-11, repeated 12-19 with strings an octave up)
  const mel = [
    [[62, 2], [69, 2]], [[67, 1], [65, 1], [62, 2]], [[60, 1], [62, 1], [65, 1], [69, 1]], [[67, 3], [64, 1]],
    [[62, 2], [69, 2]], [[70, 2], [69, 1], [67, 1]], [[65, 1], [64, 1], [62, 1], [61, 1]], [[62, 4]],
  ];
  for (const [startBar, inst] of [[4, 'horn'], [12, 'tutti']]) {
    let t = startBar * bar;
    for (const barNotes of mel) {
      for (const [m, len] of barNotes) {
        const d = len * b;
        T.add(brass(m - 12 + (inst === 'tutti' ? 12 : 0), d * 0.95, { vel: inst === 'tutti' ? 0.95 : 0.8 }), t, inst === 'tutti' ? 0.5 : 0.6, -0.15);
        if (inst === 'tutti') {
          T.add(strings(m + 12, d * 0.95, { att: 0.08, bright: 2600, vel: 0.9, voices: 5 }), t, 0.35, 0.2);
          T.add(brass(m - 12 - 3, d * 0.95, { vel: 0.6 }), t, 0.25, 0.25);
        }
        t += d;
      }
    }
  }
  // final swell
  T.add(timpani(D2, 1, bar * 1.5), 22 * bar + bar * 0.5, 0.8, 0);
  T.add(cymbal(bar * 2, true), 22 * bar, 0.7, 0);
  T.add(brass(D4 - 12, bar * 2.5, { vel: 1 }), 24 * bar, 0.6, 0);
  T.add(brass(D4 - 12 + 7, bar * 2.5, { vel: 0.8 }), 24 * bar, 0.5, 0.2);
  return master(T, 0.85, 0.42);
}

function campaignTheme() {
  seed = 202;
  const bpm = 84, b = beat(bpm), bar = 4 * b;
  const bars = 32;
  const T = new Track(bars * bar + 5);
  const prog = [[D3, 'm'], [48, 'M'], [43, 'M'], [D3, 'm'], [41, 'M'], [48, 'M'], [43, 'M'], [45, 'm']];
  const arp = [0, 7, 12, 15, 12, 7, 3, 7];
  for (let i = 0; i < bars; i++) {
    const [root, type] = prog[i % 8];
    const ch = chordNotes(root, type);
    const t = i * bar;
    // oud arpeggio (8ths)
    for (let k = 0; k < 8; k++) {
      const off = arp[k];
      const nn = root + (type === 'M' && off === 15 ? 16 : type === 'M' && off === 3 ? 4 : off);
      const accent = k === 0 || k === 4;
      T.add(pluck(nn, b * 0.5, { bright: accent ? 0.55 : 0.35, decay: 0.9965, vel: accent ? 0.9 : 0.65 }), t + k * b * 0.5 + rr(0, 0.008), 0.55, -0.35);
    }
    // bass
    T.add(pluck(root - 12, bar * 0.9, { bright: 0.2, decay: 0.998, vel: 0.9 }), t, 0.6, 0);
    // soft pad
    if (i >= 4) for (const nn of ch) T.add(strings(nn + 12, bar * 0.98, { att: 1.0, rel: 1.2, bright: 1200, vel: 0.45 }), t, 0.2, rr(-0.6, 0.6));
    // frame drum
    if (i >= 8 && i < 28) {
      const pat = [[0, 1, true], [1.5, 0.6], [2, 0.8], [3, 0.5], [3.5, 0.6]];
      for (const [bt, v, acc] of pat) T.add(frameDrum(v, !!acc), t + bt * b, 0.45, 0.25);
    }
    // harp sparkles
    if (i >= 16 && i % 2 === 1) for (let k = 0; k < 4; k++) T.add(pluck(ch[k % 3] + 24, b, { bright: 0.2, decay: 0.997, body: 0, vel: 0.4 }), t + (2 + k * 0.25) * b, 0.3, 0.5);
  }
  // flute melody (bars 8-15, 20-27)
  const phrase = [
    [74, 1.5], [72, 0.5], [74, 1], [77, 1], [76, 2], [72, 2], [71, 1.5], [72, 0.5], [74, 1], [71, 1], [69, 4],
    [69, 1], [72, 1], [74, 1.5], [76, 0.5], [77, 2], [76, 1], [74, 1], [72, 1.5], [71, 0.5], [72, 1], [69, 1], [74, 4],
  ];
  for (const sb of [8, 20]) {
    let t = sb * bar;
    for (const [m, len] of phrase) {
      T.add(flute(m, len * b * 0.95, 0.9), t, 0.55, 0.15);
      t += len * b;
    }
  }
  const looped = loopify(master(T, 0.8, 0.38), bars * bar, 2.0);
  return looped;
}

function battleTheme() {
  seed = 303;
  const bpm = 132, b = beat(bpm), bar = 4 * b;
  const bars = 40;
  const T = new Track(bars * bar + 4);
  const prog = [[D3, 'm'], [46, 'M'], [48, 'M'], [45, 'M']];
  for (let i = 0; i < bars; i++) {
    const [root, type] = prog[Math.floor(i / 2) % 4];
    const t = i * bar;
    const brk = i >= 32 && i < 36;
    // ostinato low strings 8ths
    const pat = [0, 0, 12, 0, 0, 12, 7, 12];
    for (let k = 0; k < 8; k++) T.add(spiccato(root - 12 + pat[k], b * 0.45, k % 2 ? 0.65 : 0.95), t + k * b * 0.5, 0.5, -0.2);
    if (!brk) for (let k = 0; k < 8; k++) T.add(spiccato(root + pat[k], b * 0.45, 0.5), t + k * b * 0.5, 0.25, 0.3);
    // drums
    const tk = [[0, 1], [1.5, 0.7], [2, 0.9], [3, 0.6], [3.5, 0.8]];
    for (const [bt, v] of tk) T.add(taiko(v, bt === 0 ? 1 : 1.12), t + bt * b, 0.55, 0);
    if (!brk) for (let k = 0; k < 16; k++) T.add(frameDrum(k % 4 === 0 ? 0.7 : 0.35, k % 4 === 0), t + k * b * 0.25, 0.3, 0.35);
    // brass stabs at chord change
    if (!brk && i % 2 === 0) for (const nn of chordNotes(root, type)) T.add(brass(nn, b * 0.6, { vel: 0.9, att: 0.02 }), t, 0.32, rr(-0.3, 0.3));
    // sustained strings
    if (i >= 8 && !brk) for (const nn of chordNotes(root, type)) T.add(strings(nn + 12, bar * 0.98, { att: 0.15, bright: 2400, vel: 0.7 }), t, 0.22, rr(-0.5, 0.5));
    if (i >= 16 && i < 32) T.add(choir(root + 12 + (type === 'M' ? 4 : 3), bar, { vel: 0.7, vowel: 'a' }), t, 0.3, 0);
    if (i % 8 === 7) T.add(cymbal(bar, true), t, 0.6, 0);
  }
  // heroic horn melody bars 8-23 (two 8-bar phrases)
  const mel = [
    [74, 2], [72, 1], [69, 1], [70, 3], [69, 1], [67, 2], [65, 2], [69, 4],
    [74, 2], [76, 1], [77, 1], [79, 3], [77, 1], [76, 2], [73, 2], [74, 4],
    [77, 1.5], [76, 0.5], [74, 2], [72, 1.5], [70, 0.5], [69, 2], [70, 2], [72, 2], [69, 4],
    [74, 2], [72, 1], [70, 1], [69, 2], [67, 2], [65, 2], [64, 2], [62, 4],
  ];
  let t = 8 * bar;
  for (const [m, len] of mel) {
    T.add(brass(m - 12, len * b * 0.95, { vel: 0.95, bright: 1.2 }), t, 0.55, -0.1);
    T.add(strings(m, len * b * 0.95, { att: 0.05, bright: 3000, vel: 0.8, voices: 5 }), t, 0.3, 0.15);
    t += len * b;
  }
  return loopify(master(T, 0.85, 0.3), bars * bar, 0.8);
}

function deployTheme() {
  seed = 404;
  const bpm = 90, b = beat(bpm), bar = 4 * b;
  const bars = 16;
  const T = new Track(bars * bar + 6);
  for (let i = 0; i < bars; i++) {
    const t = i * bar;
    const root = i % 4 === 3 ? 46 : D3;
    T.add(strings(root - 12, bar, { att: 1.2, rel: 1.5, bright: 700, vel: 0.8 }), t, 0.6, 0);
    T.add(strings(root - 5, bar, { att: 1.2, rel: 1.5, bright: 900, vel: 0.5 }), t, 0.3, 0.3);
    T.add(taiko(0.8, 0.95), t, 0.6, 0);
    T.add(taiko(0.5, 1.05), t + 2 * b, 0.45, 0);
    if (i >= 8) {
      for (let k = 0; k < 4; k++) T.add(spiccato(root - 12 + (k % 2 ? 0 : 0), b * 0.4, 0.6), t + k * b, 0.35, -0.2);
      T.add(choir(root + 15, bar, { vel: 0.4, vowel: 'u' }), t, 0.3, 0.2);
    }
    if (i === 7 || i === 15) T.add(timpani(D2, 0.8, bar * 0.9), t, 0.6, 0);
  }
  return loopify(master(T, 0.75, 0.45), bars * bar, 2.5);
}

function stingVictory() {
  seed = 505;
  const b = beat(100);
  const T = new Track(9);
  const fan = [[62, 0.5], [62, 0.25], [62, 0.25], [69, 1], [66, 0.5], [69, 0.5], [74, 3]];
  let t = 0.1;
  for (const [m, len] of fan) {
    T.add(brass(m - 12, len * b * 0.92, { vel: 1, att: 0.03 }), t, 0.6, 0);
    T.add(brass(m - 12 - 5, len * b * 0.92, { vel: 0.7, att: 0.03 }), t, 0.35, 0.3);
    t += len * b;
  }
  for (const nn of [50, 54, 57, 62]) T.add(strings(nn + 12, 4, { att: 0.3, bright: 2400, vel: 0.9 }), t - 3 * b, 0.3, rr(-0.5, 0.5));
  T.add(timpani(D2, 1, 1.2), t - 3 * b - 1.0, 0.8, 0);
  T.add(cymbal(1.2, false), t - 3 * b, 0.8, 0);
  T.add(choir(66, 3.5, { vel: 0.9 }), t - 3 * b, 0.4, 0);
  return master(T, 0.85, 0.45);
}

function stingDefeat() {
  seed = 606;
  const T = new Track(10);
  T.add(strings(38, 7, { att: 1.5, rel: 2, bright: 600, vel: 0.9 }), 0, 0.6, 0);
  T.add(strings(45, 7, { att: 1.5, rel: 2, bright: 700, vel: 0.6 }), 0.2, 0.4, -0.3);
  T.add(strings(53, 7, { att: 1.8, rel: 2, bright: 900, vel: 0.5 }), 0.4, 0.35, 0.3);
  const lament = [[62, 1.2], [60, 0.6], [58, 0.6], [57, 2.5]];
  let t = 1.2;
  for (const [m, len] of lament) {
    T.add(brass(m - 12, len * 0.95, { vel: 0.7, att: 0.15, bright: 0.6 }), t, 0.5, 0);
    t += len;
  }
  T.add(taiko(0.8, 0.85), 0, 0.6, 0);
  T.add(taiko(0.6, 0.8), 5.2, 0.5, 0);
  return master(T, 0.8, 0.55);
}

// =================================================================== SFX
function sfxClick() {
  seed = 1;
  const n = Math.ceil(0.08 * SR);
  const s = biquad(noise(n), 'bp', 2400, 3);
  mul(s, env(n, 0.0005, 0.02, 0, 0.01, 0.015));
  addInto(s, mul(sine(n, () => 900), env(n, 0.001, 0.03, 0, 0.01, 0.02)), 0.4);
  return mono(normalizeMono(s, 0.7));
}
function sfxOpen() {
  seed = 2;
  const n = Math.ceil(0.5 * SR);
  const s = svfLP(noise(n, 'pink'), (t) => 400 + 3000 * Math.sin(Math.min(1, t / 0.45) * Math.PI), 0.3);
  mul(s, env(n, 0.12, 0.2, 0.2, 0.15, 0.3));
  return mono(normalizeMono(s, 0.6));
}
function sfxCoins() {
  seed = 3;
  const T = new Track(0.9);
  for (let k = 0; k < 6; k++) {
    const n = Math.ceil(0.5 * SR);
    const f0 = rr(2800, 4200);
    const s = new Float32Array(n);
    for (const [r, a] of [[1, 1], [2.76, 0.5], [5.4, 0.25]]) addInto(s, sine(n, () => f0 * r), a);
    mul(s, env(n, 0.001, 0.25, 0, 0.1, 0.2));
    T.add(s, k * rr(0.05, 0.09), 0.25, rr(-0.5, 0.5));
  }
  return master(T, 0.7, 0.15);
}
function sfxUpgrade() {
  seed = 4;
  const T = new Track(1.4);
  [74, 78, 81, 86].forEach((m, i) => T.add(pluck(m, 0.4, { bright: 0.3, body: 0, vel: 0.8 }), i * 0.08, 0.5, 0));
  return master(T, 0.7, 0.4);
}
function sfxHit() {
  seed = 5;
  const n = Math.ceil(0.35 * SR);
  const thump = sine(n, (t) => 70 + 110 * Math.exp(-t * 40));
  mul(thump, env(n, 0.001, 0.12, 0, 0.05, 0.1));
  const slash = biquad(noise(n), 'bp', 1800, 0.8);
  mul(slash, env(n, 0.001, 0.06, 0, 0.03, 0.05));
  const body = biquad(noise(n, 'pink'), 'lp', 600);
  mul(body, env(n, 0.001, 0.1, 0, 0.05, 0.08));
  addInto(thump, slash, 0.5);
  addInto(thump, body, 0.8);
  return mono(normalizeMono(tanhSat(thump, 2), 0.85));
}
function sfxClang() {
  seed = 6;
  const n = Math.ceil(0.9 * SR);
  const s = new Float32Array(n);
  const base = 620;
  for (const [r, a, d] of [[1, 1, 7], [2.32, 0.7, 9], [3.86, 0.55, 11], [5.13, 0.4, 14], [7.21, 0.25, 18]]) {
    const p = sine(n, () => base * r);
    mul(p, env(n, 0.0005, 3 / d, 0, 0.05, 2 / d));
    addInto(s, p, a);
  }
  const tr = biquad(noise(n), 'hp', 3000);
  mul(tr, env(n, 0.0005, 0.02, 0, 0.01, 0.01));
  addInto(s, tr, 0.8);
  const T = mono(normalizeMono(s, 0.8));
  return master(T, 0.8, 0.12, 0.6);
}
function sfxBow() {
  seed = 7;
  const n = Math.ceil(0.5 * SR);
  const tw = pluck(43, 0.15, { bright: 0.8, decay: 0.985, vel: 1, body: 1 });
  const wh = biquad(noise(n), 'bp', 2200, 1.4);
  mul(wh, env(n, 0.02, 0.15, 0, 0.05, 0.12));
  addInto(tw, wh, 0.25);
  return mono(normalizeMono(tw, 0.7));
}
function sfxArrowHit() {
  seed = 8;
  const n = Math.ceil(0.25 * SR);
  const s = sine(n, (t) => 140 + 200 * Math.exp(-t * 50));
  mul(s, env(n, 0.0005, 0.06, 0, 0.02, 0.05));
  const nz = biquad(noise(n), 'bp', 900, 1.2);
  mul(nz, env(n, 0.0005, 0.04, 0, 0.02, 0.03));
  addInto(s, nz, 0.7);
  return mono(normalizeMono(s, 0.7));
}
function sfxArrowShield() {
  seed = 9;
  const n = Math.ceil(0.3 * SR);
  const s = sine(n, (t) => 380 * (1 + 0.1 * Math.exp(-t * 30)));
  mul(s, env(n, 0.0005, 0.08, 0, 0.02, 0.06));
  const nz = biquad(noise(n), 'bp', 1300, 2.5);
  mul(nz, env(n, 0.0005, 0.05, 0, 0.02, 0.04));
  addInto(s, nz, 0.9);
  return mono(normalizeMono(s, 0.7));
}
function sfxDeath() {
  seed = 10;
  const T = new Track(0.9);
  // short grunt (formant) + body fall
  const n = Math.ceil(0.35 * SR);
  const g = blepSaw(n, (t) => 140 - 60 * t, 0);
  let gr = addInto(biquad(g, 'bp', 600, 4), biquad(g, 'bp', 1000, 5), 0.6);
  mul(gr, env(n, 0.02, 0.15, 0.3, 0.1, 0.18));
  T.add(gr, 0, 0.25, 0);
  const m = Math.ceil(0.5 * SR);
  const fall = biquad(noise(m, 'pink'), 'lp', 400);
  mul(fall, env(m, 0.002, 0.18, 0, 0.05, 0.12));
  T.add(fall, 0.32, 0.9, 0);
  T.add(scale(sine(m, (t) => 60 + 40 * Math.exp(-t * 30)), 0.6), 0.32, 0.5, 0);
  return master(T, 0.7, 0.1);
}
function sfxHorseFall() {
  seed = 11;
  const T = new Track(1.2);
  for (const [t0, v] of [[0, 1], [0.18, 0.7], [0.35, 0.5]]) {
    const m = Math.ceil(0.6 * SR);
    const f = biquad(noise(m, 'brown'), 'lp', 300);
    mul(f, env(m, 0.003, 0.25, 0, 0.05, 0.2));
    T.add(f, t0, v, 0);
    T.add(scale(sine(m, (t) => 45 + 50 * Math.exp(-t * 25)), 0.8), t0, v * 0.6, 0);
  }
  return master(T, 0.8, 0.1);
}
function sfxImpact() {
  seed = 12;
  const T = new Track(1.0);
  T.add(taiko(1, 0.7), 0, 0.8, 0);
  const c = sfxClang();
  T.add(c.L, 0.01, 0.4, 0);
  const n = Math.ceil(0.5 * SR);
  const cr = biquad(noise(n), 'bp', 700, 0.7);
  mul(cr, env(n, 0.001, 0.2, 0, 0.05, 0.15));
  T.add(cr, 0, 0.6, 0);
  return master(T, 0.85, 0.15);
}
function horn(notes) {
  const T = new Track(notes.reduce((a, [, d]) => a + d, 0) + 2.5);
  let t = 0.05;
  for (const [m, d] of notes) {
    T.add(brass(m - 12, d * 0.97, { vel: 1, att: 0.08, bright: 0.85 }), t, 0.7, 0);
    T.add(brass(m - 24, d * 0.97, { vel: 0.6, att: 0.1, bright: 0.6 }), t, 0.3, 0);
    t += d;
  }
  return master(T, 0.85, 0.6, 0.9);
}
function sfxDrums() {
  seed = 13;
  const T = new Track(3);
  [0, 0.42, 0.75, 1.0, 1.2, 1.36, 1.5].forEach((t, i) => T.add(taiko(0.7 + i * 0.05, 1 - i * 0.01), t, 0.8, i % 2 ? 0.2 : -0.2));
  return master(T, 0.85, 0.35);
}
function ambBattle() {
  seed = 14;
  const dur = 10;
  const T = new Track(dur + 1);
  // rumble bed
  const n = Math.ceil((dur + 1) * SR);
  const rum = biquad(noise(n, 'brown'), 'lp', 220);
  T.add(rum, 0, 0.6, 0);
  // crowd roar (formant-filtered noise, slowly modulated)
  const crowd = noise(n, 'pink');
  const v1 = biquad(crowd, 'bp', 520, 1.5), v2 = biquad(crowd, 'bp', 950, 1.5);
  addInto(v1, v2, 0.7);
  mul(v1, Float32Array.from({ length: n }, (_, i) => 0.6 + 0.4 * Math.sin((TAU * i) / SR / 3.3) * Math.sin((TAU * i) / SR / 1.7)));
  T.add(v1, 0, 0.35, 0);
  // clashes & thuds
  const cl = sfxClang().L, ht = sfxHit().L, ar = sfxArrowShield().L;
  for (let k = 0; k < 70; k++) T.add(cl, rr(0, dur), rr(0.05, 0.22), rr(-0.9, 0.9));
  for (let k = 0; k < 60; k++) T.add(ht, rr(0, dur), rr(0.08, 0.3), rr(-0.9, 0.9));
  for (let k = 0; k < 25; k++) T.add(ar, rr(0, dur), rr(0.05, 0.15), rr(-0.9, 0.9));
  // distant shouts
  for (let k = 0; k < 14; k++) {
    const m = Math.ceil(rr(0.3, 0.7) * SR);
    const f0 = rr(140, 260);
    const s = blepSaw(m, (t) => f0 * (1 + 0.15 * Math.sin(t * 9)), 0);
    const sh = addInto(biquad(s, 'bp', 700, 5), biquad(s, 'bp', 1150, 6), 0.7);
    mul(sh, env(m, 0.05, 0.2, 0.6, 0.1, m / SR - 0.1));
    T.add(biquad(sh, 'lp', 2000), rr(0, dur), 0.08, rr(-0.8, 0.8));
  }
  return loopify(master(T, 0.75, 0.3), dur, 1);
}
function ambGallop() {
  seed = 15;
  const dur = 4;
  const T = new Track(dur + 1);
  for (let horse = 0; horse < 7; horse++) {
    const period = rr(0.36, 0.42);
    const off = rr(0, period);
    for (let t = off; t < dur + 0.5; t += period) {
      for (const [dt, v] of [[0, 1], [0.07, 0.7], [0.12, 0.85]]) {
        const m = Math.ceil(0.15 * SR);
        const s = sine(m, (q) => 90 + 120 * Math.exp(-q * 40));
        mul(s, env(m, 0.001, 0.06, 0, 0.02, 0.05));
        addInto(s, mul(biquad(noise(m), 'bp', 600, 1), env(m, 0.0005, 0.03, 0, 0.01, 0.02)), 0.5);
        T.add(s, t + dt + rr(0, 0.01), v * rr(0.3, 0.6), rr(-0.7, 0.7));
      }
    }
  }
  const n = Math.ceil((dur + 1) * SR);
  T.add(biquad(noise(n, 'pink'), 'lp', 800), 0, 0.15, 0);
  return loopify(master(T, 0.7, 0.12), dur, 0.5);
}
function ambWind() {
  seed = 16;
  const dur = 12;
  const n = Math.ceil((dur + 2) * SR);
  const src = noise(n, 'pink');
  const s = svfLP(src, (t) => 300 + 260 * Math.sin(t * 0.7) + 160 * Math.sin(t * 1.9), 0.6);
  const T = mono(s);
  return loopify(master(T, 0.5, 0.2), dur, 2);
}

// =================================================================== run
const JOBS = {
  title: titleTheme, campaign: campaignTheme, battle: battleTheme, battle_deploy: deployTheme,
  sting_victory: stingVictory, sting_defeat: stingDefeat,
  ui_click: sfxClick, ui_open: sfxOpen, coins: sfxCoins, upgrade: sfxUpgrade, hit: sfxHit, clang: sfxClang, bow: sfxBow,
  arrow_hit: sfxArrowHit, arrow_shield: sfxArrowShield, death: sfxDeath, horse_fall: sfxHorseFall, impact: sfxImpact,
  horn_charge: () => horn([[62, 0.5], [69, 0.5], [74, 1.6]]), horn_retreat: () => horn([[69, 0.7], [62, 1.6]]),
  drums: sfxDrums, amb_battle: ambBattle, amb_gallop: ambGallop, amb_wind: ambWind,
};
for (const [name, fn] of Object.entries(JOBS)) {
  if (ONLY && !ONLY.includes(name)) continue;
  const t0 = Date.now();
  const tr = fn();
  writeWav(name, tr);
  console.log('  ', ((Date.now() - t0) / 1000).toFixed(1) + 's');
}
void BPMs;
void saw;
void lpVar;
