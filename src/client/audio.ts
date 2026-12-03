/**
 * Synthesised sound effects with WebAudio, so there are zero audio files to
 * download. The AudioContext is created lazily on the first user gesture.
 */
type Wave = OscillatorType;

interface ToneOpts {
  type?: Wave;
  gain?: number;
  attack?: number;
  slide?: number;
  delay?: number;
}

class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  enabled = true;

  unlock(): void {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.ratio.value = 4;
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.55;
        this.master.connect(comp).connect(this.ctx.destination);
        const len = this.ctx.sampleRate;
        this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const d = this.noiseBuf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      }
      if (this.ctx.state === 'suspended') void this.ctx.resume();
    } catch {
      this.ctx = null;
    }
  }

  private ready(): AudioContext | null {
    return this.enabled && this.ctx && this.master ? this.ctx : null;
  }

  private tone(freq: number, dur: number, o: ToneOpts = {}): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime + (o.delay ?? 0);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(freq, t);
    if (o.slide) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq + o.slide), t + dur);
    const peak = o.gain ?? 0.2;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + (o.attack ?? 0.006));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(this.master!);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }

  private noise(dur: number, freq: number, gain: number, delay = 0, q = 1): void {
    const ctx = this.ready();
    if (!ctx || !this.noiseBuf) return;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(freq, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(60, freq * 0.4), t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master!);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.05);
  }

  tap(): void {
    this.tone(1250, 0.035, { type: 'triangle', gain: 0.05 });
  }
  select(): void {
    this.tone(660, 0.07, { type: 'triangle', gain: 0.09 });
    this.tone(990, 0.06, { type: 'sine', gain: 0.05, delay: 0.03 });
  }
  move(): void {
    this.noise(0.16, 1800, 0.12, 0, 0.8);
    this.tone(210, 0.14, { gain: 0.16, slide: -90 });
  }
  jump(): void {
    this.tone(320, 0.2, { type: 'sine', gain: 0.12, slide: 420 });
    this.noise(0.12, 2600, 0.06, 0.18);
    this.tone(150, 0.12, { gain: 0.16, delay: 0.3, slide: -50 });
  }
  capture(): void {
    this.noise(0.35, 1400, 0.32, 0, 0.7);
    this.tone(380, 0.28, { type: 'sawtooth', gain: 0.07, slide: -300 });
    this.tone(85, 0.32, { gain: 0.32, slide: -30 });
  }
  lock(): void {
    this.tone(520, 0.06, { type: 'square', gain: 0.045 });
    this.tone(780, 0.09, { type: 'square', gain: 0.045, delay: 0.06 });
  }
  clash(): void {
    this.noise(0.3, 3000, 0.16, 0, 1.2);
    this.tone(140, 0.25, { gain: 0.22, slide: -60 });
  }
  reveal(good: boolean): void {
    const base = good ? [523.25, 659.25, 783.99] : [440, 415.3, 349.23];
    base.forEach((f, i) => this.tone(f, 0.28, { type: 'triangle', gain: 0.08, delay: i * 0.07 }));
  }
  energy(): void {
    for (let i = 0; i < 4; i++) this.tone(900 + i * 180, 0.07, { type: 'sine', gain: 0.05, delay: i * 0.05 });
  }
  double(): void {
    [392, 523.25, 659.25, 1046.5].forEach((f, i) => this.tone(f, 0.22, { type: 'sawtooth', gain: 0.04, delay: i * 0.06 }));
  }
  promote(): void {
    [659.25, 830.6, 987.77, 1318.5].forEach((f, i) => this.tone(f, 0.3, { type: 'triangle', gain: 0.07, delay: i * 0.06 }));
  }
  tick(): void {
    this.tone(1500, 0.03, { type: 'square', gain: 0.025 });
  }
  victory(): void {
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) =>
      this.tone(f, 0.45, { type: 'triangle', gain: 0.09, delay: i * 0.11 }),
    );
    this.noise(0.8, 4000, 0.05, 0.5, 0.5);
  }
  defeat(): void {
    [392, 349.23, 311.13, 261.63].forEach((f, i) => this.tone(f, 0.5, { type: 'sine', gain: 0.1, delay: i * 0.16 }));
  }
}

export const sfx = new Sfx();

export function buzz(ms: number | number[]): void {
  try {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate(ms);
  } catch {
    /* unsupported */
  }
}
