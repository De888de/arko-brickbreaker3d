// Sound effects through Web Audio. The waveforms are synthesized by the wasm
// core (core/Assets.cpp, same tones as the desktop SoundBank).

export const Sound = {
  Paddle: 0, Wall: 1, Brick: 2, Tough: 3, Unbreakable: 4, PowerUp: 5, Laser: 6, LifeLost: 7, LevelCleared: 8,
};
const SOUND_COUNT = 9;

export class Sounds {
  constructor(core) {
    this.core = core;
    this.ctx = null;
    this.buffers = [];
    try {
      this.muted = localStorage.getItem('bb3d.muted') === '1';
    } catch {
      this.muted = false;
    }
  }

  // Browsers only allow audio after a user gesture, so the context is made
  // (or resumed) on the first click or key press.
  unlock() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      this.ctx = new Ctx();
      for (let i = 0; i < SOUND_COUNT; ++i) {
        const { samples, volume, rate } = this.core.sound(i);
        const buffer = this.ctx.createBuffer(1, samples.length, rate);
        buffer.copyToChannel(samples, 0);
        this.buffers.push({ buffer, volume });
      }
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  play(which) {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const { buffer, volume } = this.buffers[which];
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const gain = this.ctx.createGain();
    gain.gain.value = volume;
    src.connect(gain).connect(this.ctx.destination);
    src.start();
  }

  setMuted(muted) {
    this.muted = muted;
    try {
      localStorage.setItem('bb3d.muted', muted ? '1' : '0');
    } catch {
      // Storage can be unavailable (private mode, sandboxed frames).
    }
  }
}
