/**
 * Звук целиком синтезируется в WebAudio: ни одного аудиофайла.
 * AudioContext создаётся только в unlock() из обработчика жеста пользователя.
 */

export type SoundName =
  | 'ui'
  | 'start'
  | 'jump'
  | 'land'
  | 'letter'
  | 'checkpoint'
  | 'locked'
  | 'splash'
  | 'theft'
  | 'recover'
  | 'bump'
  | 'win'
  | 'lose';

const MASTER_GAIN = 0.5;

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private failed = false;

  get isMuted(): boolean {
    return this.muted;
  }

  get isReady(): boolean {
    return this.ctx !== null;
  }

  get isSuspended(): boolean {
    return this.ctx?.state === 'suspended';
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyGain();
  }

  private applyGain(): void {
    if (!this.ctx || !this.master) return;
    const target = this.muted ? 0 : MASTER_GAIN;
    try {
      this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.012);
    } catch {
      this.master.gain.value = target;
    }
  }

  /** Вызывать из keydown / pointerdown: только после жеста создаём звук. */
  unlock(): void {
    if (this.failed) return;
    try {
      if (!this.ctx) {
        const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
        const Ctor = w.AudioContext ?? w.webkitAudioContext;
        if (!Ctor) {
          this.failed = true;
          return;
        }
        const ctx = new Ctor();
        const master = ctx.createGain();
        master.gain.value = this.muted ? 0 : MASTER_GAIN;
        master.connect(ctx.destination);
        this.ctx = ctx;
        this.master = master;
        // Белый шум для всплеска: буфер на 0.4 с, переиспользуется.
        const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.4), ctx.sampleRate);
        const data = buf.getChannelData(0);
        let seed = 1234567;
        for (let i = 0; i < data.length; i++) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          data[i] = (seed / 4294967296) * 2 - 1;
        }
        this.noiseBuffer = buf;
      }
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
    } catch {
      this.failed = true;
    }
  }

  suspend(): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    try {
      void this.ctx.suspend().catch(() => undefined);
    } catch {
      /* пауза звука не критична */
    }
  }

  resume(): void {
    if (!this.ctx || this.ctx.state !== 'suspended') return;
    try {
      void this.ctx.resume().catch(() => undefined);
    } catch {
      /* нечего возобновлять */
    }
  }

  private tone(
    freq: number,
    delay: number,
    dur: number,
    type: OscillatorType,
    vol: number,
    glideTo?: number,
  ): void {
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    try {
      const t0 = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(20, freq), t0);
      if (glideTo !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(20, glideTo), t0 + dur);
      const peak = Math.max(0.0002, vol);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(peak, t0 + Math.min(0.018, dur * 0.3));
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.04);
    } catch {
      /* WebAudio отверг узел: просто пропускаем ноту */
    }
  }

  private noise(delay: number, dur: number, vol: number, cutoff: number): void {
    const ctx = this.ctx;
    const master = this.master;
    const buf = this.noiseBuffer;
    if (!ctx || !master || !buf) return;
    try {
      const t0 = ctx.currentTime + delay;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(cutoff, t0);
      filter.frequency.exponentialRampToValueAtTime(Math.max(80, cutoff * 0.35), t0 + dur);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(Math.max(0.0002, vol), t0);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(master);
      src.start(t0);
      src.stop(t0 + dur + 0.02);
    } catch {
      /* пропускаем шум */
    }
  }

  play(name: SoundName): void {
    if (!this.ctx || !this.master || this.failed) return;
    if (this.ctx.state === 'suspended') {
      // Жест мог прийти до возобновления контекста: пробуем ещё раз.
      void this.ctx.resume().catch(() => undefined);
    }
    switch (name) {
      case 'ui':
        this.tone(620, 0, 0.05, 'triangle', 0.09, 700);
        break;
      case 'start':
        this.tone(392, 0, 0.09, 'triangle', 0.14);
        this.tone(523, 0.08, 0.12, 'triangle', 0.14);
        this.tone(659, 0.17, 0.18, 'triangle', 0.12);
        break;
      case 'jump':
        this.tone(300, 0, 0.15, 'triangle', 0.24, 560);
        break;
      case 'land':
        this.tone(120, 0, 0.08, 'sine', 0.2, 70);
        this.noise(0, 0.07, 0.07, 700);
        break;
      case 'letter':
        this.tone(659, 0, 0.1, 'triangle', 0.2);
        this.tone(880, 0.08, 0.12, 'triangle', 0.19);
        this.tone(1319, 0.16, 0.22, 'sine', 0.11);
        break;
      case 'checkpoint':
        this.tone(523, 0, 0.09, 'square', 0.055);
        this.tone(784, 0.09, 0.16, 'square', 0.055);
        this.tone(1047, 0.2, 0.16, 'triangle', 0.08);
        break;
      case 'locked':
        this.tone(196, 0, 0.1, 'square', 0.1, 160);
        this.tone(165, 0.12, 0.14, 'square', 0.09, 130);
        break;
      case 'splash':
        this.noise(0, 0.36, 0.3, 1100);
        this.tone(190, 0, 0.3, 'sine', 0.22, 60);
        this.tone(420, 0.02, 0.12, 'triangle', 0.1, 220);
        break;
      case 'theft':
        this.tone(554, 0, 0.08, 'square', 0.09, 440);
        this.tone(440, 0.09, 0.1, 'square', 0.09, 330);
        this.tone(294, 0.2, 0.18, 'triangle', 0.13, 220);
        this.noise(0.01, 0.1, 0.06, 1500);
        break;
      case 'recover':
        this.tone(440, 0, 0.07, 'triangle', 0.16, 660);
        this.tone(660, 0.07, 0.1, 'triangle', 0.18);
        this.tone(880, 0.15, 0.2, 'triangle', 0.17);
        break;
      case 'bump':
        this.tone(150, 0, 0.13, 'sine', 0.26, 90);
        this.noise(0, 0.1, 0.1, 650);
        break;
      case 'win':
        this.tone(262, 0, 0.5, 'triangle', 0.12);
        this.tone(523, 0, 0.14, 'triangle', 0.2);
        this.tone(659, 0.11, 0.14, 'triangle', 0.2);
        this.tone(784, 0.22, 0.14, 'triangle', 0.2);
        this.tone(1047, 0.33, 0.2, 'triangle', 0.2);
        this.tone(1319, 0.47, 0.42, 'triangle', 0.15);
        this.tone(784, 0.47, 0.42, 'sine', 0.09);
        break;
      case 'lose':
        this.tone(440, 0, 0.18, 'triangle', 0.2);
        this.tone(370, 0.17, 0.2, 'triangle', 0.2);
        this.tone(311, 0.35, 0.22, 'triangle', 0.2);
        this.tone(233, 0.55, 0.42, 'triangle', 0.2, 185);
        break;
    }
  }
}
