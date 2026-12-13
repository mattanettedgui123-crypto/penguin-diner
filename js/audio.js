/**
 * js/audio.js
 * Procedural Web Audio API sound synthesizer (zero external audio files).
 * Safe in headless Node environments (no-op when window/AudioContext unavailable).
 */
(function (root) {
  'use strict';

  const PD = root.PD = root.PD || {};

  class SoundManager {
    constructor() {
      this.ctx = null;
      this.muted = false;
      this.lastSkateTime = 0;
      this._loadMutePref();
    }

    _loadMutePref() {
      try {
        if (typeof localStorage !== 'undefined') {
          this.muted = localStorage.getItem('pd_muted') === '1';
        }
      } catch (_) {}
    }

    _saveMutePref() {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('pd_muted', this.muted ? '1' : '0');
        }
      } catch (_) {}
    }

    ensureContext() {
      if (this.muted) return null;
      if (typeof window === 'undefined') return null;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!this.ctx) {
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    toggleMute() {
      this.muted = !this.muted;
      this._saveMutePref();
      if (!this.muted) {
        this.playPop(660);
      }
      return this.muted;
    }

    setMuted(flag) {
      this.muted = !!flag;
      this._saveMutePref();
    }

    _tone(freq, duration, type, gainPeak, startTimeOffset = 0, freqEnd = null) {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime + startTimeOffset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, now);
      if (freqEnd !== null) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);
      }
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(gainPeak, now + Math.min(0.015, duration * 0.25));
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    _noise(duration, gainPeak, bandpassFreq = 1800, q = 2.5, startOffset = 0) {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime + startOffset;
      const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * duration));
      const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < sampleCount; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / sampleCount);
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(bandpassFreq, now);
      filter.Q.setValueAtTime(q, now);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(gainPeak, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      src.start(now);
      src.stop(now + duration + 0.02);
    }

    /** Soft UI / order pop */
    playPop(pitch = 520) {
      this._tone(pitch, 0.09, 'sine', 0.14, 0, pitch * 1.45);
    }

    /** Seating customer chime */
    playSeat() {
      this._tone(440, 0.08, 'triangle', 0.12, 0, 554);
      this._tone(587, 0.11, 'triangle', 0.12, 0.06, 660);
    }

    /** Kitchen bell "ding!" when dish finishes cooking */
    playKitchenBell() {
      this._tone(1318.5, 0.38, 'sine', 0.16, 0);
      this._tone(2637, 0.26, 'sine', 0.07, 0.005);
    }

    /** Dish pickup / delivery clink */
    playServe() {
      this._tone(620, 0.08, 'triangle', 0.14, 0, 880);
      this._tone(932, 0.12, 'sine', 0.12, 0.05);
    }

    /** Trash discard thud */
    playTrash() {
      this._tone(210, 0.14, 'sawtooth', 0.10, 0, 95);
      this._noise(0.1, 0.08, 600, 1.5);
    }

    /** Cash register "cha-ching!" */
    playCash(comboMult = 1) {
      const boost = Math.min(1.5, 1 + (comboMult - 1) * 0.22);
      this._noise(0.06, 0.08, 3200, 2.0, 0);
      this._tone(1046.5 * boost, 0.11, 'triangle', 0.15, 0.03);
      this._tone(1568.0 * boost, 0.28, 'sine', 0.17, 0.09);
    }

    /** Subtle ice-skate swoosh (throttled) */
    playSkateSwoosh() {
      const ctx = this.ensureContext();
      if (!ctx) return;
      if (ctx.currentTime - this.lastSkateTime < 0.34) return;
      this.lastSkateTime = ctx.currentTime;
      this._noise(0.11, 0.035, 2400, 3.5);
    }

    /** Angry penguin squawk on customer walkout */
    playAngrySquawk() {
      this._tone(480, 0.16, 'sawtooth', 0.14, 0, 250);
      this._tone(430, 0.22, 'sawtooth', 0.14, 0.14, 180);
    }

    /** Heart lost warning in Endless Mode */
    playHeartLost() {
      this._tone(330, 0.15, 'square', 0.11, 0, 262);
      this._tone(247, 0.28, 'sawtooth', 0.13, 0.14, 146);
    }

    /** Quick-buy / shop upgrade chime */
    playUpgrade() {
      this._tone(523.25, 0.10, 'triangle', 0.14, 0);
      this._tone(659.25, 0.10, 'triangle', 0.14, 0.07);
      this._tone(783.99, 0.12, 'triangle', 0.15, 0.14);
      this._tone(1046.5, 0.24, 'sine', 0.16, 0.21);
    }

    /** Food Critic room-wide buff sparkle */
    playCriticBonus() {
      const notes = [587.33, 739.99, 880, 1174.66, 1479.98];
      notes.forEach((n, idx) => {
        this._tone(n, 0.18, 'sine', 0.13, idx * 0.055);
      });
    }

    /** Rush hour siren / upbeat bell */
    playRushHour() {
      this._tone(784, 0.12, 'triangle', 0.15, 0);
      this._tone(987.77, 0.12, 'triangle', 0.15, 0.11);
      this._tone(1174.66, 0.24, 'triangle', 0.17, 0.22);
    }

    /** End-of-day fanfare (win or fail) */
    playFanfare(success = true) {
      if (success) {
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((f, i) => {
          this._tone(f, i === 3 ? 0.42 : 0.14, 'triangle', 0.16, i * 0.11);
        });
      } else {
        const notes = [392.0, 369.99, 349.23, 311.13];
        notes.forEach((f, i) => {
          this._tone(f, i === 3 ? 0.45 : 0.16, 'sawtooth', 0.11, i * 0.14);
        });
      }
    }
  }

  PD.SoundManager = SoundManager;
  PD.audio = new SoundManager();

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { SoundManager };
  }
})(typeof window !== 'undefined' ? window : globalThis);
