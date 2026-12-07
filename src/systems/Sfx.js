/**
 * HexArena 3D — Procedural WebAudio DSP Sound Effects
 * Zero external audio assets. All SFX are synthesized in real-time via WebAudio.
 */

let ctx = null;
let masterGain = null;
let compressor = null;
let noiseBuffer = null;
let isMuted = false;
let globalVolume = 0.85;

function getAudioContextClass() {
  return window.AudioContext || window.webkitAudioContext || null;
}

function buildNoiseBuffer(audioCtx) {
  const length = audioCtx.sampleRate * 2;
  const buf = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  return buf;
}

export function initAudio() {
  if (ctx) return ctx;
  const AudioCtx = getAudioContextClass();
  if (!AudioCtx) return null;

  try {
    ctx = new AudioCtx({ latencyHint: 'interactive' });
    compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-14, ctx.currentTime);
    compressor.knee.setValueAtTime(18, ctx.currentTime);
    compressor.ratio.setValueAtTime(6, ctx.currentTime);
    compressor.attack.setValueAtTime(0.003, ctx.currentTime);
    compressor.release.setValueAtTime(0.18, ctx.currentTime);

    masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(isMuted ? 0 : globalVolume, ctx.currentTime);

    masterGain.connect(compressor);
    compressor.connect(ctx.destination);

    noiseBuffer = buildNoiseBuffer(ctx);
  } catch {
    ctx = null;
    masterGain = null;
    compressor = null;
  }
  return ctx;
}

export function unlockAudio() {
  if (!ctx) initAudio();
  if (!ctx) return Promise.resolve();
  if (ctx.state === 'suspended') {
    try {
      return Promise.resolve(ctx.resume()).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  }
  return Promise.resolve();
}

export function setMute(muted) {
  isMuted = !!muted;
  if (masterGain && ctx) {
    masterGain.gain.setTargetAtTime(isMuted ? 0 : globalVolume, ctx.currentTime, 0.015);
  }
}

export function setVolume(vol) {
  const num = Number(vol);
  if (Number.isNaN(num)) return;
  globalVolume = Math.max(0, Math.min(1, num));
  if (masterGain && ctx) {
    masterGain.gain.setTargetAtTime(isMuted ? 0 : globalVolume, ctx.currentTime, 0.015);
  }
}

export function isAudioMuted() {
  return isMuted;
}

export function getVolume() {
  return globalVolume;
}

function ensurePlayable() {
  if (isMuted || globalVolume <= 0.001) return false;
  if (!ctx) initAudio();
  if (!ctx || !masterGain || ctx.state === 'closed') return false;
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
    return false;
  }
  return true;
}

function safeDisconnect(...nodes) {
  for (let i = 0; i < nodes.length; i++) {
    try {
      nodes[i]?.disconnect();
    } catch {
      // Ignore already-disconnected nodes
    }
  }
}

function playFilteredNoise({
  startOffset = 0,
  duration = 0.15,
  filterType = 'bandpass',
  freqStart = 900,
  freqEnd = 400,
  q = 1.2,
  peakGain = 0.35,
  attack = 0.004,
}) {
  if (!ctx || !noiseBuffer || !masterGain) return;
  const now = ctx.currentTime + startOffset;
  const end = now + Math.max(0.02, duration);

  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  src.loop = true;

  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.Q.setValueAtTime(q, now);
  filter.frequency.setValueAtTime(Math.max(40, freqStart), now);
  if (freqEnd !== freqStart) {
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), end);
  }

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(Math.max(0.001, peakGain), now + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, end);

  src.connect(filter);
  filter.connect(gain);
  gain.connect(masterGain);

  const offset = Math.random() * 1.2;
  src.start(now, offset);
  src.stop(end + 0.02);
  src.onended = () => safeDisconnect(src, filter, gain);
}

function playTone({
  startOffset = 0,
  duration = 0.16,
  type = 'sine',
  freqStart = 180,
  freqEnd = 65,
  peakGain = 0.35,
  attack = 0.003,
}) {
  if (!ctx || !masterGain) return;
  const now = ctx.currentTime + startOffset;
  const end = now + Math.max(0.02, duration);

  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(20, freqStart), now);
  if (freqEnd !== freqStart) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), end);
  }

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(Math.max(0.001, peakGain), now + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, end);

  osc.connect(gain);
  gain.connect(masterGain);

  osc.start(now);
  osc.stop(end + 0.02);
  osc.onended = () => safeDisconnect(osc, gain);
}

export const Sfx = {
  /**
   * Crisp leather ball kick — short filtered snap + punchy pitch-drop thump
   */
  kick(power = 0.55) {
    if (!ensurePlayable()) return;
    const p = Math.max(0.2, Math.min(1, Number(power) || 0.55));
    playFilteredNoise({
      duration: 0.075,
      filterType: 'bandpass',
      freqStart: 1600 + p * 600,
      freqEnd: 420,
      q: 1.1,
      peakGain: 0.24 + p * 0.18,
    });
    playTone({
      duration: 0.13 + p * 0.05,
      type: 'sine',
      freqStart: 135 + p * 35,
      freqEnd: 48,
      peakGain: 0.32 + p * 0.2,
    });
  },

  /**
   * Power-shot boom — deep sub-bass punch + air burst
   */
  boom() {
    if (!ensurePlayable()) return;
    playFilteredNoise({
      duration: 0.18,
      filterType: 'lowpass',
      freqStart: 2200,
      freqEnd: 220,
      q: 0.8,
      peakGain: 0.42,
    });
    playTone({
      duration: 0.34,
      type: 'sine',
      freqStart: 115,
      freqEnd: 36,
      peakGain: 0.52,
    });
    playTone({
      duration: 0.18,
      type: 'triangle',
      freqStart: 210,
      freqEnd: 62,
      peakGain: 0.22,
    });
  },

  /**
   * Goalpost metallic clang — inharmonic damped partials + transient click
   */
  clang() {
    if (!ensurePlayable()) return;
    playFilteredNoise({
      duration: 0.05,
      filterType: 'highpass',
      freqStart: 2400,
      freqEnd: 1800,
      q: 1.5,
      peakGain: 0.28,
    });
    const partials = [
      { f: 392, g: 0.22, d: 0.42 },
      { f: 628, g: 0.18, d: 0.36 },
      { f: 985, g: 0.13, d: 0.28 },
      { f: 1470, g: 0.09, d: 0.2 },
    ];
    for (let i = 0; i < partials.length; i++) {
      const p = partials[i];
      playTone({
        duration: p.d,
        type: 'sine',
        freqStart: p.f,
        freqEnd: p.f * 0.992,
        peakGain: p.g,
        attack: 0.002,
      });
    }
  },

  /**
   * Soft wall / post bounce
   */
  bounce(intensity = 0.5) {
    if (!ensurePlayable()) return;
    const v = Math.max(0.15, Math.min(1, Number(intensity) || 0.5));
    playTone({
      duration: 0.08,
      type: 'triangle',
      freqStart: 160 + v * 60,
      freqEnd: 72,
      peakGain: 0.14 * v,
    });
  },

  /**
   * Net swish — swept airy band-pass noise
   */
  swish() {
    if (!ensurePlayable()) return;
    playFilteredNoise({
      duration: 0.55,
      filterType: 'bandpass',
      freqStart: 1200,
      freqEnd: 3400,
      q: 1.4,
      peakGain: 0.28,
      attack: 0.06,
    });
    playFilteredNoise({
      startOffset: 0.12,
      duration: 0.5,
      filterType: 'bandpass',
      freqStart: 2800,
      freqEnd: 950,
      q: 1.2,
      peakGain: 0.2,
      attack: 0.05,
    });
  },

  /**
   * Referee pea whistle — modulated dual-tone trill
   */
  whistle(type = 'kickoff') {
    if (!ensurePlayable()) return;
    if (type === 'fulltime') {
      this._whistleBlast(0, 0.22, 2680);
      this._whistleBlast(0.29, 0.22, 2720);
      this._whistleBlast(0.58, 0.52, 2780);
      return;
    }
    if (type === 'goal') {
      this._whistleBlast(0, 0.65, 2820);
      return;
    }
    this._whistleBlast(0, 0.36, 2660);
  },

  _whistleBlast(startOffset, duration, baseFreq) {
    if (!ctx || !masterGain) return;
    const now = ctx.currentTime + startOffset;
    const end = now + duration;

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const gain = ctx.createGain();

    osc1.type = 'sine';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(baseFreq * 0.94, now);
    osc1.frequency.exponentialRampToValueAtTime(baseFreq, now + 0.04);
    osc2.frequency.setValueAtTime(baseFreq * 1.03, now);

    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(34, now);
    lfoGain.gain.setValueAtTime(65, now);

    lfo.connect(lfoGain);
    lfoGain.connect(osc1.frequency);
    lfoGain.connect(osc2.frequency);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.025);
    gain.gain.setValueAtTime(0.2, end - 0.06);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);

    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(masterGain);

    lfo.start(now);
    osc1.start(now);
    osc2.start(now);

    lfo.stop(end + 0.02);
    osc1.stop(end + 0.02);
    osc2.stop(end + 0.02);
    osc1.onended = () => safeDisconnect(lfo, lfoGain, osc1, osc2, gain);
  },

  /**
   * Stadium crowd roar / chant swell
   */
  crowd(type = 'near-miss') {
    if (!ensurePlayable()) return;
    const isGoal = type === 'goal';
    const duration = isGoal ? 2.4 : 0.75;
    playFilteredNoise({
      duration,
      filterType: 'bandpass',
      freqStart: isGoal ? 520 : 420,
      freqEnd: isGoal ? 1150 : 680,
      q: 0.65,
      peakGain: isGoal ? 0.42 : 0.22,
      attack: isGoal ? 0.14 : 0.06,
    });
    if (isGoal) {
      playFilteredNoise({
        startOffset: 0.15,
        duration: 2.1,
        filterType: 'lowpass',
        freqStart: 900,
        freqEnd: 460,
        q: 0.7,
        peakGain: 0.28,
        attack: 0.2,
      });
    }
  },

  /**
   * Crisp UI click
   */
  click() {
    if (!ctx) initAudio();
    if (!ctx || isMuted || globalVolume <= 0.001) return;
    if (ctx.state === 'suspended') {
      Promise.resolve(ctx.resume()).then(() => {
        if (!isMuted) {
          playTone({ duration: 0.045, type: 'sine', freqStart: 1350, freqEnd: 620, peakGain: 0.14 });
        }
      }).catch(() => {});
      return;
    }
    playTone({
      duration: 0.045,
      type: 'sine',
      freqStart: 1350,
      freqEnd: 620,
      peakGain: 0.14,
      attack: 0.002,
    });
  },

  /**
   * Pass call chime — clean ascending esports ping
   */
  chime() {
    if (!ensurePlayable()) return;
    const notes = [587.33, 783.99, 1046.5];
    for (let i = 0; i < notes.length; i++) {
      playTone({
        startOffset: i * 0.055,
        duration: 0.18,
        type: 'triangle',
        freqStart: notes[i],
        freqEnd: notes[i],
        peakGain: 0.14,
        attack: 0.004,
      });
    }
  },

  /**
   * Kickoff / Golden goal countdown beep
   */
  countdown(final = false) {
    if (!ensurePlayable()) return;
    playTone({
      duration: final ? 0.26 : 0.11,
      type: 'sine',
      freqStart: final ? 880 : 520,
      freqEnd: final ? 880 : 500,
      peakGain: 0.18,
      attack: 0.004,
    });
  },
};
