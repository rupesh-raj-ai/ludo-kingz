// Chausar — sound effects synthesised in the browser (no audio files, nothing borrowed).

let ctx = null;
let master = null;
let muted = false;

function ac() {
  if (!ctx) {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    ctx = new C();
    master = ctx.createGain();
    master.gain.value = 0.35;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

export function unlock() { ac(); }

export function setMuted(v) {
  muted = v;
  if (master) master.gain.value = v ? 0 : 0.35;
}

export function isMuted() { return muted; }

let musicOn = false;
let musicTimer = null;
let musicGain = null;
const MUSIC_SCALE = [261.63, 329.63, 392.0, 523.25, 466.16, 392.0, 329.63, 293.66];

export function setMusic(on) {
  musicOn = !!on;
  if (musicTimer) { clearInterval(musicTimer); musicTimer = null; }
  if (!musicOn) {
    if (musicGain) { try { musicGain.gain.value = 0; } catch {} }
    return;
  }
  const c = ac();
  if (!c) return;
  if (!musicGain) {
    musicGain = c.createGain();
    musicGain.gain.value = 0.06;
    musicGain.connect(master);
  } else {
    musicGain.gain.value = 0.06;
  }
  let i = 0;
  const step = () => {
    if (!musicOn) return;
    const t0 = c.currentTime + 0.02;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'sine';
    o.frequency.value = MUSIC_SCALE[i % MUSIC_SCALE.length];
    i++;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.18, t0 + 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.7);
    o.connect(g).connect(musicGain);
    o.start(t0);
    o.stop(t0 + 1.8);
  };
  step();
  musicTimer = setInterval(step, 1400);
}

export function isMusicOn() { return musicOn; }

function tone(freq, dur, { type = 'sine', gain = 0.3, delay = 0, slide = null } = {}) {
  const c = ac();
  if (!c || muted) return;
  const t0 = c.currentTime + delay;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(slide, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(master);
  o.start(t0);
  o.stop(t0 + dur + 0.02);
}

function noise(dur, { gain = 0.25, delay = 0, freq = 900, q = 1 } = {}) {
  const c = ac();
  if (!c || muted) return;
  const t0 = c.currentTime + delay;
  const len = Math.floor(c.sampleRate * dur);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = c.createBufferSource();
  src.buffer = buf;
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = freq;
  bp.Q.value = q;
  const g = c.createGain();
  g.gain.value = gain;
  src.connect(bp).connect(g).connect(master);
  src.start(t0);
}

export const sfx = {
  click() { tone(520, 0.06, { type: 'triangle', gain: 0.16 }); },
  tap() { tone(360, 0.05, { type: 'sine', gain: 0.12 }); },
  dice() {
    for (let i = 0; i < 7; i++) noise(0.05, { gain: 0.16, delay: i * 0.055, freq: 1400 + Math.random() * 900, q: 2 });
    tone(180, 0.18, { type: 'sine', gain: 0.14, delay: 0.42, slide: 120 });
  },
  hop() { tone(640 + Math.random() * 90, 0.07, { type: 'triangle', gain: 0.13 }); },
  capture() {
    noise(0.18, { gain: 0.3, freq: 420, q: 0.8 });
    tone(160, 0.22, { type: 'sawtooth', gain: 0.14, slide: 70 });
  },
  home() {
    [523, 659, 784].forEach((f, i) => tone(f, 0.16, { type: 'triangle', gain: 0.2, delay: i * 0.08 }));
  },
  win() {
    [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.3, { type: 'triangle', gain: 0.22, delay: i * 0.13 }));
    [392, 523, 659].forEach((f, i) => tone(f, 0.5, { type: 'sine', gain: 0.16, delay: 0.6 + i * 0.05 }));
  },
  nope() { tone(220, 0.14, { type: 'square', gain: 0.1, slide: 160 }); },
  turn() { tone(880, 0.09, { type: 'sine', gain: 0.1 }); },
  chat() { tone(980, 0.08, { type: 'sine', gain: 0.12 }); tone(1320, 0.08, { type: 'sine', gain: 0.08, delay: 0.07 }); }
};
