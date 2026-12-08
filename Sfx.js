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
    // Layer 1 — leather contact snap (bright, very short)
    playFilteredNoise({
      duration: 0.045,
      filterType: 'bandpass',
      freqStart: 2200 + p * 900,
      freqEnd: 800,
      q: 1.6,
      peakGain: 0.2 + p * 0.16,
      attack: 0.0015,
    });
    // Layer 2 — leather-thump body (mid punch, gives the "boot on ball" weight)
    playFilteredNoise({
      startOffset: 0.004,
      duration: 0.09,
      filterType: 'bandpass',
      freqStart: 1400 + p * 500,
      freqEnd: 380,
      q: 0.9,
      peakGain: 0.24 + p * 0.18,
    });
    // Layer 3 — low sub-kick punch (thump chest)
    playTone({
      duration: 0.13 + p * 0.05,
      type: 'sine',
      freqStart: 135 + p * 35,
      freqEnd: 48,
      peakGain: 0.32 + p * 0.2,
    });
    playTone({
      startOffset: 0.002,
      duration: 0.16 + p * 0.06,
      type: 'sine',
      freqStart: 82 + p * 18,
      freqEnd: 30,
      peakGain: 0.18 + p * 0.16,
      attack: 0.004,
    });
  },

  /**
   * Power-shot boom — deep sub-bass punch + air burst
   */
  boom() {
    if (!ensurePlayable()) return;
    // Air crack — swept lowpass burst with a sharper initial transient
    playFilteredNoise({
      duration: 0.05,
      filterType: 'highpass',
      freqStart: 3600,
      freqEnd: 1400,
      q: 1.2,
      peakGain: 0.24,
      attack: 0.0015,
    });
    playFilteredNoise({
      duration: 0.18,
      filterType: 'lowpass',
      freqStart: 2200,
      freqEnd: 220,
      q: 0.8,
      peakGain: 0.42,
    });
    // Sub-kick core
    playTone({
      duration: 0.34,
      type: 'sine',
      freqStart: 115,
      freqEnd: 36,
      peakGain: 0.52,
    });
    // Deep sub layer for AAA "chest" punch
    playTone({
      startOffset: 0.006,
      duration: 0.42,
      type: 'sine',
      freqStart: 68,
      freqEnd: 26,
      peakGain: 0.3,
      attack: 0.005,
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
    // Post contact click
    playFilteredNoise({
      duration: 0.035,
      filterType: 'bandpass',
      freqStart: 3200,
      freqEnd: 2000,
      q: 2.2,
      peakGain: 0.22,
      attack: 0.001,
    });
    playFilteredNoise({
      duration: 0.05,
      filterType: 'highpass',
      freqStart: 2400,
      freqEnd: 1800,
      q: 1.5,
      peakGain: 0.28,
    });
    // Resonant metallic ring — rich inharmonic partial bank (cross-frame beat)
    const partials = [
      { f: 392, g: 0.22, d: 0.6 },
      { f: 628, g: 0.19, d: 0.5 },
      { f: 733, g: 0.1, d: 0.44 },
      { f: 985, g: 0.14, d: 0.4 },
      { f: 1274, g: 0.08, d: 0.32 },
      { f: 1470, g: 0.1, d: 0.3 },
      { f: 2011, g: 0.06, d: 0.24 },
    ];
    for (let i = 0; i < partials.length; i++) {
      const p = partials[i];
      playTone({
        duration: p.d,
        type: 'sine',
        freqStart: p.f,
        freqEnd: p.f * 0.988,
        peakGain: p.g,
        attack: 0.002,
      });
    }
    // Shimmer / harmonic tail as the metal settles
    playTone({
      startOffset: 0.01,
      duration: 0.55,
      type: 'triangle',
      freqStart: 3140,
      freqEnd: 2460,
      peakGain: 0.05,
      attack: 0.01,
    });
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
      // Final long blast — airy pea-rattle shimmer on top
      playFilteredNoise({
        startOffset: 0.58,
        duration: 0.5,
        filterType: 'bandpass',
        freqStart: 3000,
        freqEnd: 3400,
        q: 6,
        peakGain: 0.05,
        attack: 0.03,
      });
      return;
    }
    if (type === 'foul') {
      this._whistleBlast(0, 0.13, 2920);
      this._whistleBlast(0.20, 0.34, 2840);
      return;
    }
    if (type === 'goal') {
      this._whistleBlast(0, 0.65, 2820);
      playFilteredNoise({
        startOffset: 0.02,
        duration: 0.6,
        filterType: 'bandpass',
        freqStart: 3100,
        freqEnd: 3500,
        q: 6,
        peakGain: 0.05,
        attack: 0.03,
      });
      return;
    }
    this._whistleBlast(0, 0.36, 2660);
    playFilteredNoise({
      startOffset: 0.01,
      duration: 0.33,
      filterType: 'bandpass',
      freqStart: 3050,
      freqEnd: 3300,
      q: 6,
      peakGain: 0.045,
      attack: 0.025,
    });
  },

  _whistleBlast(startOffset, duration, baseFreq) {
    if (!ctx || !masterGain) return;
    const now = ctx.currentTime + startOffset;
    const end = now + duration;

    // Dual-tone core (two detuned pipes) + breath noise + pea-rattle AM LFO
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const pipeLfo = ctx.createOscillator();
    const peaOsc = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const peaDepth = ctx.createGain();
    const gain = ctx.createGain();

    osc1.type = 'sine';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(baseFreq * 0.94, now);
    osc1.frequency.exponentialRampToValueAtTime(baseFreq, now + 0.04);
    // Dual-tone warble: second pipe slowly glides up in pitch (peer/pierce feel)
    osc2.frequency.setValueAtTime(baseFreq * 1.03, now);
    osc2.frequency.linearRampToValueAtTime(baseFreq * 1.055, end - 0.02);

    // Primary trill — pitch vibrato (~34 Hz + slight drift)
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(34, now);
    lfo.frequency.linearRampToValueAtTime(42, end);
    lfoGain.gain.setValueAtTime(65, now);

    // Secondary slow second-tone warble (dual-tone beat)
    pipeLfo.type = 'sine';
    pipeLfo.frequency.setValueAtTime(6.5, now);

    // Pea-rattle amplitude tremolo (filtered texture on the pipe tone)
    peaOsc.type = 'sine';
    peaOsc.frequency.setValueAtTime(58, now);
    peaDepth.gain.setValueAtTime(0.05, now);

    lfo.connect(lfoGain);
    lfoGain.connect(osc1.frequency);
    lfoGain.connect(osc2.frequency);
    pipeLfo.connect(gain.gain);
    peaOsc.connect(peaDepth);
    peaDepth.connect(gain.gain);

    // Breath pipe air — bandpass noise glued to the whistle envelope
    if (noiseBuffer) {
      const air = ctx.createBufferSource();
      air.buffer = noiseBuffer;
      air.loop = true;
      const airFilter = ctx.createBiquadFilter();
      airFilter.type = 'bandpass';
      airFilter.frequency.setValueAtTime(baseFreq * 1.15, now);
      airFilter.Q.setValueAtTime(4, now);
      const airGain = ctx.createGain();
      airGain.gain.setValueAtTime(0.0001, now);
      airGain.gain.linearRampToValueAtTime(0.05, now + 0.03);
      airGain.gain.setValueAtTime(0.045, end - 0.06);
      airGain.gain.exponentialRampToValueAtTime(0.0001, end);
      air.connect(airFilter);
      airFilter.connect(airGain);
      airGain.connect(gain.gain);
      air.start(now, Math.random() * 1.4);
      air.stop(end + 0.02);
      osc1.onended = () => safeDisconnect(air, airFilter, airGain);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.025);
    gain.gain.setValueAtTime(0.2, end - 0.06);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);

    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(masterGain);

    lfo.start(now);
    pipeLfo.start(now);
    peaOsc.start(now);
    osc1.start(now);
    osc2.start(now);

    lfo.stop(end + 0.02);
    pipeLfo.stop(end + 0.02);
    peaOsc.stop(end + 0.02);
    osc1.stop(end + 0.02);
    osc2.stop(end + 0.02);
    osc1.onended = () => safeDisconnect(lfo, pipeLfo, peaOsc, lfoGain, peaDepth, osc1, osc2, gain);
  },

  /**
   * Stadium crowd roar / chant swell
   */
  crowd(type = 'near-miss') {
    if (!ensurePlayable()) return;
    const isGoal = type === 'goal';
    const isSave = type === 'save';
    const duration = isGoal ? 2.4 : isSave ? 1.5 : 0.75;

    if (isGoal) {
      // Intake gasp → full roar swell
      playFilteredNoise({
        duration,
        filterType: 'bandpass',
        freqStart: 520,
        freqEnd: 1150,
        q: 0.65,
        peakGain: 0.42,
        attack: 0.14,
      });
      // Chest-filling low roar body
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
      // Bright filtered roar top layer (crowd "aah")
      playFilteredNoise({
        startOffset: 0.22,
        duration: 2.05,
        filterType: 'bandpass',
        freqStart: 1500,
        freqEnd: 2400,
        q: 1.1,
        peakGain: 0.16,
        attack: 0.28,
      });
      // Sustained rumble tail as the roar settles
      playFilteredNoise({
        startOffset: 0.9,
        duration: 1.5,
        filterType: 'lowpass',
        freqStart: 420,
        freqEnd: 260,
        q: 0.6,
        peakGain: 0.18,
        attack: 0.3,
      });
      // Subtle "clap/chant" pulse bed
      playTone({
        startOffset: 0.5,
        duration: 1.3,
        type: 'triangle',
        freqStart: 118,
        freqEnd: 96,
        peakGain: 0.03,
        attack: 0.35,
      });
      return;
    }

    if (isSave) {
      // Sharp "ooooh" rise + warm body for a great save
      playFilteredNoise({
        duration,
        filterType: 'bandpass',
        freqStart: 420,
        freqEnd: 900,
        q: 0.8,
        peakGain: 0.26,
        attack: 0.07,
      });
      playFilteredNoise({
        startOffset: 0.1,
        duration: 1.3,
        filterType: 'lowpass',
        freqStart: 760,
        freqEnd: 380,
        q: 0.7,
        peakGain: 0.2,
        attack: 0.16,
      });
      playFilteredNoise({
        startOffset: 0.16,
        duration: 1.2,
        filterType: 'bandpass',
        freqStart: 1300,
        freqEnd: 1900,
        q: 1.2,
        peakGain: 0.09,
        attack: 0.2,
      });
      return;
    }

    playFilteredNoise({
      duration,
      filterType: 'bandpass',
      freqStart: 420,
      freqEnd: 680,
      q: 0.65,
      peakGain: 0.22,
      attack: 0.06,
    });
    playFilteredNoise({
      startOffset: 0.06,
      duration: 0.62,
      filterType: 'bandpass',
      freqStart: 1100,
      freqEnd: 1600,
      q: 1.2,
      peakGain: 0.07,
      attack: 0.12,
    });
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

// Mobil haptik titreşim kalıpları + iOS Safari AudioContext otomatik uyandırma koruması
const _HAPTICS = {
  pass: 12,
  shot: [26, 16, 12],
  throwIn: [10, 22, 16],
  slideTackle: [16, 18, 24],
  postHit: [42, 30, 18],
  goal: [55, 35, 45, 30, 90],
};

Sfx.vibrate = function vibrate(type = 'pass') {
  try {
    if (typeof navigator !== 'undefined' && navigator.vibrate && _HAPTICS[type]) {
      navigator.vibrate(_HAPTICS[type]);
    }
  } catch { /* ignore */ }
};

if (typeof window !== 'undefined') {
  const _resumeAudioGuard = () => {
    try { unlockAudio(); } catch { /* ignore */ }
  };
  window.addEventListener('pointerdown', _resumeAudioGuard, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') _resumeAudioGuard();
  });
}
