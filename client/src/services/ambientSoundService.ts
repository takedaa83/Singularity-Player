/**
 * Ambient Sound Generator Service
 * Synthesizes procedural white, pink, and brown noise, plus synthesized rain soundscapes
 * using Web Audio API AudioNodes. Reuses noise buffers and properly disposes all nodes/timers.
 */

export type AmbientSoundType = 'off' | 'rain' | 'brown_noise' | 'pink_noise' | 'waves';

class AmbientSoundService {
  private ctx: AudioContext | null = null;
  private noiseNode: AudioBufferSourceNode | null = null;
  private filterNode: BiquadFilterNode | null = null;
  private lfoNode: OscillatorNode | null = null;
  private lfoGainNode: GainNode | null = null;
  private gainNode: GainNode | null = null;
  private bufferCache = new Map<string, AudioBuffer>();
  private activeSound: AmbientSoundType = 'off';
  private volume: number = 0.5;

  private initContext() {
    if (!this.ctx || this.ctx.state === 'closed') {
      const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
      this.ctx = new AudioCtxClass();
      this.bufferCache.clear();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  private getOrCreateBuffer(type: Exclude<AmbientSoundType, 'off'>): AudioBuffer {
    const cacheKey = type === 'rain' ? 'brown_noise' : type;
    const cached = this.bufferCache.get(cacheKey);
    if (cached) return cached;

    const ctx = this.ctx!;
    const bufferSize = ctx.sampleRate * 2;
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const output = noiseBuffer.getChannelData(0);

    if (cacheKey === 'brown_noise') {
      let lastOut = 0.0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        output[i] = (lastOut + 0.02 * white) / 1.02;
        lastOut = output[i];
        output[i] *= 3.5;
      }
    } else if (cacheKey === 'pink_noise') {
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        output[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
        output[i] *= 0.11;
        b6 = white * 0.115926;
      }
    } else if (cacheKey === 'waves') {
      let lastOut = 0.0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        output[i] = (lastOut + 0.02 * white) / 1.02;
        lastOut = output[i];
      }
    }

    this.bufferCache.set(cacheKey, noiseBuffer);
    return noiseBuffer;
  }

  public setSound(type: AmbientSoundType) {
    this.stopNodes();
    if (type === 'off') {
      this.activeSound = 'off';
      if (this.ctx && this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
      return;
    }

    this.initContext();
    if (!this.ctx) return;

    this.activeSound = type;
    this.gainNode = this.ctx.createGain();
    this.gainNode.gain.setValueAtTime(this.volume, this.ctx.currentTime);
    this.gainNode.connect(this.ctx.destination);

    const whiteSource = this.ctx.createBufferSource();
    whiteSource.buffer = this.getOrCreateBuffer(type);
    whiteSource.loop = true;

    if (type === 'rain') {
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1000;
      whiteSource.connect(filter);
      filter.connect(this.gainNode);
      this.filterNode = filter;
    } else if (type === 'waves') {
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 400;

      const lfo = this.ctx.createOscillator();
      lfo.frequency.value = 0.1;
      const lfoGain = this.ctx.createGain();
      lfoGain.gain.value = 300;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();

      whiteSource.connect(filter);
      filter.connect(this.gainNode);
      this.filterNode = filter;
      this.lfoNode = lfo;
      this.lfoGainNode = lfoGain;
    } else {
      whiteSource.connect(this.gainNode);
    }

    whiteSource.start();
    this.noiseNode = whiteSource;
  }

  public setVolume(vol: number) {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.gainNode && this.ctx) {
      this.gainNode.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
  }

  private stopNodes() {
    if (this.lfoNode) {
      try {
        this.lfoNode.stop();
        this.lfoNode.disconnect();
      } catch {}
      this.lfoNode = null;
    }
    if (this.lfoGainNode) {
      try {
        this.lfoGainNode.disconnect();
      } catch {}
      this.lfoGainNode = null;
    }
    if (this.noiseNode) {
      try {
        this.noiseNode.stop();
        this.noiseNode.disconnect();
      } catch {}
      this.noiseNode = null;
    }
    if (this.filterNode) {
      try {
        this.filterNode.disconnect();
      } catch {}
      this.filterNode = null;
    }
    if (this.gainNode) {
      try {
        this.gainNode.disconnect();
      } catch {}
      this.gainNode = null;
    }
  }

  public stop() {
    this.stopNodes();
    this.activeSound = 'off';
    if (this.ctx && this.ctx.state === 'running') {
      this.ctx.suspend().catch(() => {});
    }
  }

  public destroy() {
    this.stopNodes();
    this.activeSound = 'off';
    this.bufferCache.clear();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }

  public getActiveSound(): AmbientSoundType {
    return this.activeSound;
  }
}

export const ambientSoundService = new AmbientSoundService();
