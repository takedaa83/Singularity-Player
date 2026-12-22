import { useCallback } from 'react';
import { usePlayerStore } from '../stores/playerStore';
import { useToastStore } from './useToast';
import { api } from '../utils/api';
import { Track, SpatialAudioConfig } from '../types';
import { resolveStreamOnClient, isBackendCloudHosted, fetchDurationOnClient } from '../utils/streamResolver';
import { singularityEngine } from '../services/singularityEngine';
import { listenTogetherService } from '../services/listenTogetherService';
import { useSignalStore } from '../stores/signalStore';

// ─── External time store (avoids React re-renders at 60fps) ──────────
type TimeListener = () => void;
const timeListeners = new Set<TimeListener>();
let _currentTime = 0;
let _currentTimeStampedAt = 0; // performance.now() when _currentTime was last set
let _duration = 0;
let _snapshot = { currentTime: 0, duration: 0 };

export const timeStore = {
  getSnapshot: () => _snapshot,
  getCurrentTime: () => _currentTime,
  getStampedAt: () => _currentTimeStampedAt, // expose it
  getDuration: () => _duration,
  subscribe: (listener: TimeListener) => {
    timeListeners.add(listener);
    return () => { timeListeners.delete(listener); };
  },
  _emit: () => {
    _snapshot = { currentTime: _currentTime, duration: _duration };
    for (const l of timeListeners) l();
  },
};

let lastEmitTime = 0;
const EMIT_INTERVAL = 33; // ms (~30fps)

function setTimeValues(current: number, dur: number, forceResetStamp = false) {
  if (current !== _currentTime || forceResetStamp) {
    _currentTime = current;
    _currentTimeStampedAt = performance.now();
  }
  _duration = dur;
  const now = performance.now();
  if (now - lastEmitTime > EMIT_INTERVAL) {
    lastEmitTime = now;
    timeStore._emit();
  }
}

const EQ_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_PROBE_FREQUENCIES = new Float32Array(
  Array.from({ length: 48 }, (_, i) => 20 * Math.pow(1000, i / 47))
);

export class AudioEngine {
  private audio1: HTMLAudioElement;
  private audio2: HTMLAudioElement;
  private activePlayer: 1 | 2 = 1;

  private audioContext: AudioContext | null = null;
  private gainNode1: GainNode | null = null;
  private gainNode2: GainNode | null = null;
  private eqFilters: BiquadFilterNode[] = [];
  private pannerNode: PannerNode | null = null;
  private convolverNode: ConvolverNode | null = null;
  private reverbGainNode: GainNode | null = null;
  private dryGainNode: GainNode | null = null;
  private bypassGainNode: GainNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private mainGainNode: GainNode | null = null;
  private limiterNode: DynamicsCompressorNode | null = null;

  private isCrossfading = false;
  private isPromotingCrossfade = false;
  private rafId: number | null = null;
  private backgroundTimerId: ReturnType<typeof setInterval> | null = null;
  private sourceNodesCreated = false;
  private prefetchedTrackId: string | null = null;
  private crossfadeTimeout: ReturnType<typeof setTimeout> | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private seekTimer: ReturnType<typeof setTimeout> | null = null;
  private convolverSwapTimer: ReturnType<typeof setTimeout> | null = null;
  private mediaSessionHandlersRegistered = false;
  private listenersAbortController = new AbortController();
  private playbackSpeed = 1.0;

  private impulseCache = new Map<string, AudioBuffer>();
  private currentCrossfadeId = 0;

  private activeFadeOutPlayer: HTMLAudioElement | null = null;
  private activeFadeOutEndedListener: (() => void) | null = null;
  private unsubscribeStore: (() => void) | null = null;
  private unlockListener: (() => void) | null = null;
  private currentPlayRequestId = 0;
  private trackFailureCount = 0;
  private lastFailedTrackId: string | null = null;
  private excludedInstances = new Set<string>();
  private pendingRetryListener: { audio: HTMLAudioElement; listener: () => void } | null = null;

  // Cached store state properties
  private cachedCrossfadeDuration = 0;
  private cachedIsPlaying = false;
  private cachedEqualizerBands: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

  private cachedFadeOutCurve: Float32Array | null = null;
  private cachedFadeInCurve: Float32Array | null = null;

  // Store previous values to detect changes
  private prevTrack: Track | null = null;
  private prevIsPlaying = false;
  private prevVolume = 0.7;
  private prevEqualizerBands: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  private prevSpatialAudioEnabled = false;
  private prevSpatialAudioConfig: SpatialAudioConfig = { stereoWidth: 100, roomSize: 'none', elevation: 0 };
  private prevPlaybackSpeed = 1.0;
  private prevStreamingQuality = 'high';

  constructor() {
    this.audio1 = new Audio();
    this.audio2 = new Audio();

    this.audio1.preload = 'auto';
    this.audio1.crossOrigin = 'anonymous';
    this.audio2.preload = 'auto';
    this.audio2.crossOrigin = 'anonymous';
    // Preserve natural pitch when adjusting playback speed
    if ('preservesPitch' in this.audio1) {
      this.audio1.preservesPitch = true;
      this.audio2.preservesPitch = true;
    }

    // Set up event listeners once
    this.setupAudioEventListeners(this.audio1);
    this.setupAudioEventListeners(this.audio2);

    // Sync initial state from store
    const initialState = usePlayerStore.getState();
    this.prevTrack = initialState.currentTrack;
    this.prevIsPlaying = initialState.isPlaying;
    this.prevVolume = initialState.volume;
    this.prevEqualizerBands = [...initialState.equalizerBands];
    this.prevSpatialAudioEnabled = initialState.spatialAudioEnabled;
    this.prevSpatialAudioConfig = { ...initialState.spatialAudioConfig };
    this.prevPlaybackSpeed = initialState.playbackSpeed;
    this.prevStreamingQuality = initialState.streamingQuality;

    this.cachedCrossfadeDuration = initialState.crossfadeDuration;
    this.cachedIsPlaying = initialState.isPlaying;
    this.cachedEqualizerBands = [...initialState.equalizerBands];
    this.playbackSpeed = initialState.playbackSpeed;

    // Subscribe to store updates
    this.unsubscribeStore = usePlayerStore.subscribe((state) => this.handleStoreUpdate(state));

    // Switch progress ticking to 500ms interval while tab is hidden so crossfade still triggers
    document.addEventListener('visibilitychange', () => {
      if (this.cachedIsPlaying) {
        this.startProgressTimer();
      }
    }, { signal: this.listenersAbortController.signal });

    // Interaction unlock
    this.setupUnlockListeners();
  }

  private setupAudioEventListeners(audio: HTMLAudioElement) {
    const signal = this.listenersAbortController.signal;
    audio.addEventListener('durationchange', () => {
      if (this.isActivePlayer(audio)) {
        const duration = (Number.isFinite(audio.duration) && audio.duration > 0)
          ? audio.duration
          : this.getCurrentTrackDuration();
        setTimeValues(audio.currentTime, duration);
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          const track = usePlayerStore.getState().currentTrack;
          if (track && (!track.duration || track.duration === 0)) {
            usePlayerStore.setState({ currentTrack: { ...track, duration: Math.round(audio.duration) } });
          }
        }
      }
    }, { signal });
    audio.addEventListener('loadedmetadata', () => {
      if (this.isActivePlayer(audio)) {
        const duration = (Number.isFinite(audio.duration) && audio.duration > 0)
          ? audio.duration
          : this.getCurrentTrackDuration();
        setTimeValues(audio.currentTime, duration);
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          const track = usePlayerStore.getState().currentTrack;
          if (track && (!track.duration || track.duration === 0)) {
            usePlayerStore.setState({ currentTrack: { ...track, duration: Math.round(audio.duration) } });
          }
        }
      }
    }, { signal });
    audio.addEventListener('waiting', () => {
      if (this.isActivePlayer(audio)) {
        usePlayerStore.getState().setBuffering(true);
      }
    }, { signal });
    audio.addEventListener('playing', () => {
      if (this.isActivePlayer(audio)) {
        usePlayerStore.getState().setBuffering(false);
      }
    }, { signal });
    audio.addEventListener('canplay', () => {
      if (this.isActivePlayer(audio)) {
        usePlayerStore.getState().setBuffering(false);
      }
    }, { signal });
    audio.addEventListener('seeked', () => {
      if (this.isActivePlayer(audio)) {
        usePlayerStore.getState().setBuffering(false);
      }
    }, { signal });
    audio.addEventListener('stalled', () => {
      if (this.isActivePlayer(audio)) {
        console.warn('[Audio Engine] Playback stalled...');
        usePlayerStore.getState().setBuffering(true);
      }
    }, { signal });
    audio.addEventListener('ended', () => {
      if (this.isActivePlayer(audio)) {
        if (!this.isCrossfading && usePlayerStore.getState().isPlaying) {
          usePlayerStore.getState().nextTrack();
        }
      }
    }, { signal });
    audio.addEventListener('error', () => {
      if (this.isActivePlayer(audio)) {
        this.handlePlaybackError(audio);
      }
    }, { signal });
  }

  private isActivePlayer(audio: HTMLAudioElement): boolean {
    const activeAudio = this.activePlayer === 1 ? this.audio1 : this.audio2;
    return audio === activeAudio;
  }

  private getCurrentTrackDuration(): number {
    const track = usePlayerStore.getState().currentTrack;
    return track ? track.duration : 0;
  }

  private computeEqPeakBoostDb(): number {
    const bands = this.cachedEqualizerBands;
    const hasBoost = bands.some((g) => g > 0.01);
    if (!hasBoost) return 0;

    // Exact RBJ biquad magnitude evaluation against target gains (never lags behind setTargetAtTime ramps)
    const sampleRate = this.audioContext?.sampleRate || 48000;
    const n = EQ_PROBE_FREQUENCIES.length;
    const totalMagSq = new Float64Array(n);
    totalMagSq.fill(1.0);

    for (let idx = 0; idx < EQ_FREQUENCIES.length; idx++) {
      const gainDb = bands[idx] || 0;
      if (Math.abs(gainDb) < 0.01) continue;

      const fc = EQ_FREQUENCIES[idx];
      const w0 = (2 * Math.PI * fc) / sampleRate;
      const cosW0 = Math.cos(w0);
      const sinW0 = Math.sin(w0);
      const A = Math.pow(10, gainDb / 40);

      let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
      if (idx === 0) {
        // Low shelf (Q = sqrt(1/2))
        const alpha = (sinW0 / 2) * Math.sqrt(2);
        const sqrtA2Alpha = 2 * Math.sqrt(A) * alpha;
        b0 = A * ((A + 1) - (A - 1) * cosW0 + sqrtA2Alpha);
        b1 = 2 * A * ((A - 1) - (A + 1) * cosW0);
        b2 = A * ((A + 1) - (A - 1) * cosW0 - sqrtA2Alpha);
        a0 = (A + 1) + (A - 1) * cosW0 + sqrtA2Alpha;
        a1 = -2 * ((A - 1) + (A + 1) * cosW0);
        a2 = (A + 1) + (A - 1) * cosW0 - sqrtA2Alpha;
      } else if (idx === EQ_FREQUENCIES.length - 1) {
        // High shelf (Q = sqrt(1/2))
        const alpha = (sinW0 / 2) * Math.sqrt(2);
        const sqrtA2Alpha = 2 * Math.sqrt(A) * alpha;
        b0 = A * ((A + 1) + (A - 1) * cosW0 + sqrtA2Alpha);
        b1 = -2 * A * ((A - 1) + (A + 1) * cosW0);
        b2 = A * ((A + 1) + (A - 1) * cosW0 - sqrtA2Alpha);
        a0 = (A + 1) - (A - 1) * cosW0 + sqrtA2Alpha;
        a1 = 2 * ((A - 1) - (A + 1) * cosW0);
        a2 = (A + 1) - (A - 1) * cosW0 - sqrtA2Alpha;
      } else {
        // ISO 1-octave peaking EQ (Q = sqrt(2))
        const alpha = sinW0 / (2 * Math.SQRT2);
        b0 = 1 + alpha * A;
        b1 = -2 * cosW0;
        b2 = 1 - alpha * A;
        a0 = 1 + alpha / A;
        a1 = -2 * cosW0;
        a2 = 1 - alpha / A;
      }

      const invA0 = 1 / a0;
      b0 *= invA0; b1 *= invA0; b2 *= invA0;
      a1 *= invA0; a2 *= invA0;

      for (let i = 0; i < n; i++) {
        const w = (2 * Math.PI * EQ_PROBE_FREQUENCIES[i]) / sampleRate;
        const c1 = Math.cos(w);
        const s1 = Math.sin(w);
        const c2 = Math.cos(2 * w);
        const s2 = Math.sin(2 * w);
        const numR = b0 + b1 * c1 + b2 * c2;
        const numI = -(b1 * s1 + b2 * s2);
        const denR = 1 + a1 * c1 + a2 * c2;
        const denI = -(a1 * s1 + a2 * s2);
        const denMagSq = denR * denR + denI * denI;
        if (denMagSq > 1e-12) {
          totalMagSq[i] *= (numR * numR + numI * numI) / denMagSq;
        }
      }
    }

    let peakMagSq = 1.0;
    for (let i = 0; i < n; i++) {
      if (totalMagSq[i] > peakMagSq) peakMagSq = totalMagSq[i];
    }
    return 10 * Math.log10(peakMagSq);
  }

  private getPreAmpGain(): number {
    const peakBoostDb = this.computeEqPeakBoostDb();
    useSignalStore.getState().setSignalInfo({ eqHeadroomDb: Math.max(0, peakBoostDb) });
    if (peakBoostDb <= 0.01) return 1.0;
    return Math.pow(10, -peakBoostDb / 20);
  }

  private getLoudnessMultiplier(track: Track | null): number {
    if (!track || track.replayGain == null || !Number.isFinite(track.replayGain)) return 1.0;
    // Clamp abnormal ReplayGain tags to avoid excessive attenuation or limiter crushing
    const clampedDb = Math.max(-12, Math.min(6, track.replayGain));
    return Math.pow(10, clampedDb / 20);
  }

  private syncPreAmpGain(immediate: boolean = false) {
    if (!this.audioContext) return;
    const now = this.audioContext.currentTime;
    const preAmp = this.getPreAmpGain();
    const currentTrack = usePlayerStore.getState().currentTrack;

    if (this.isCrossfading) return;

    const currentMultiplier = this.getLoudnessMultiplier(currentTrack);
    const targetGain = preAmp * currentMultiplier;

    if (this.gainNode1) {
      this.gainNode1.gain.cancelScheduledValues(now);
      const val1 = this.activePlayer === 1 ? targetGain : 0.0;
      if (immediate) {
        this.gainNode1.gain.setValueAtTime(val1, now);
      } else {
        this.gainNode1.gain.setTargetAtTime(val1, now, 0.02);
      }
    }
    if (this.gainNode2) {
      this.gainNode2.gain.cancelScheduledValues(now);
      const val2 = this.activePlayer === 2 ? targetGain : 0.0;
      if (immediate) {
        this.gainNode2.gain.setValueAtTime(val2, now);
      } else {
        this.gainNode2.gain.setTargetAtTime(val2, now, 0.02);
      }
    }
  }

  private handleStoreUpdate(state: any) {
    const volumeChanged = state.volume !== this.prevVolume;
    const eqBandsChanged = state.equalizerBands.some(
      (val: number, idx: number) => val !== this.prevEqualizerBands[idx]
    );
    const spatialChanged = 
      state.spatialAudioEnabled !== this.prevSpatialAudioEnabled ||
      state.spatialAudioConfig.stereoWidth !== this.prevSpatialAudioConfig.stereoWidth ||
      state.spatialAudioConfig.roomSize !== this.prevSpatialAudioConfig.roomSize ||
      state.spatialAudioConfig.elevation !== this.prevSpatialAudioConfig.elevation;
    const speedChanged = state.playbackSpeed !== this.prevPlaybackSpeed;
    const trackChanged = state.currentTrack?.id !== this.prevTrack?.id;
    const isPlayingChanged = state.isPlaying !== this.prevIsPlaying;
    const qualityChanged = state.streamingQuality !== this.prevStreamingQuality;

    this.cachedCrossfadeDuration = state.crossfadeDuration;
    this.cachedIsPlaying = state.isPlaying;
    this.cachedEqualizerBands = [...state.equalizerBands];

    if (volumeChanged) {
      this.prevVolume = state.volume;
      if (this.mainGainNode && this.audioContext) {
        const now = this.audioContext.currentTime;
        this.mainGainNode.gain.cancelScheduledValues(now);
        this.mainGainNode.gain.setTargetAtTime(state.volume, now, 0.015);
      }
    }

    if (eqBandsChanged) {
      this.prevEqualizerBands = [...state.equalizerBands];
      if (this.eqFilters.length > 0 && this.audioContext) {
        const now = this.audioContext.currentTime;
        this.eqFilters.forEach((filter, idx) => {
          if (state.equalizerBands[idx] !== undefined) {
            filter.gain.cancelScheduledValues(now);
            filter.gain.setTargetAtTime(state.equalizerBands[idx], now, 0.015);
          }
        });
      }
      this.syncPreAmpGain();
    }

    if (spatialChanged) {
      this.prevSpatialAudioEnabled = state.spatialAudioEnabled;
      this.prevSpatialAudioConfig = { ...state.spatialAudioConfig };
      this.applySpatialParams(state.spatialAudioEnabled, state.spatialAudioConfig);
    }

    if (speedChanged) {
      this.prevPlaybackSpeed = state.playbackSpeed;
      this.playbackSpeed = state.playbackSpeed;
      this.audio1.playbackRate = state.playbackSpeed;
      this.audio2.playbackRate = state.playbackSpeed;
    }

    if (trackChanged || isPlayingChanged || qualityChanged) {
      this.prevTrack = state.currentTrack;
      this.prevIsPlaying = state.isPlaying;
      this.prevStreamingQuality = state.streamingQuality;
      this.handlePlaybackStateChange(state.currentTrack, state.isPlaying, state.streamingQuality, trackChanged, qualityChanged);
      if (isPlayingChanged) {
        setTimeValues(timeStore.getCurrentTime(), timeStore.getDuration(), true);
      }
    }
  }

  private clearPendingRetryListener() {
    if (this.pendingRetryListener) {
      this.pendingRetryListener.audio.removeEventListener('canplay', this.pendingRetryListener.listener);
      this.pendingRetryListener = null;
    }
  }

  private handlePlaybackStateChange(
    currentTrack: Track | null, 
    isPlaying: boolean, 
    streamingQuality: string,
    trackChanged: boolean = true,
    qualityChanged: boolean = false,
    isRetry: boolean = false
  ) {
    const activePlayerInstance = this.activePlayer === 1 ? this.audio1 : this.audio2;

    if (this.pauseTimer) {
      clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }

    if (!currentTrack) {
      this.currentPlayRequestId++;
      this.clearPendingRetryListener();
      activePlayerInstance.pause();
      activePlayerInstance.src = '';
      this.stopProgressTimer();
      usePlayerStore.getState().setBuffering(false);
      this.updateMediaSession(null, false);
      return;
    }

    if (this.isPromotingCrossfade) {
      this.isPromotingCrossfade = false;
      this.updateMediaSession(currentTrack, isPlaying);
      if (isPlaying) this.startProgressTimer();
      return;
    }

    if (trackChanged || (isPlaying && !isRetry)) {
      this.trackFailureCount = 0;
      this.lastFailedTrackId = currentTrack.id;
      this.excludedInstances.clear();
      this.clearPendingRetryListener();
      if (trackChanged) {
        usePlayerStore.getState().clearAbLoop();
      }
    }

    const requestId = ++this.currentPlayRequestId;

    const setupSource = async () => {
      let targetQuality = streamingQuality;
      if (this.trackFailureCount === 1) {
        targetQuality = 'medium';
      } else if (this.trackFailureCount >= 2) {
        targetQuality = 'low';
      }

      let targetSrc = this.getStreamUrlWithParams(currentTrack.streamUrl, targetQuality);
      const hasSource = activePlayerInstance.src && activePlayerInstance.src !== '';

      if (trackChanged || qualityChanged || !hasSource) {
        usePlayerStore.getState().setBuffering(true);
        console.log(`[Audio Engine] Loading track "${currentTrack.title}" (quality: ${targetQuality}, attempt: ${this.trackFailureCount + 1})...`);

        let resolvedSrc = targetSrc;

        // If this is a retry attempt (primary stream failed), resolve via client-side relay
        if (this.trackFailureCount > 0 && currentTrack.videoId) {
          const excludedArray = Array.from(this.excludedInstances);
          console.log(`[Audio Engine] Attempt ${this.trackFailureCount + 1}: Resolving stream on client with exclusions:`, excludedArray);
          const clientSrc = await resolveStreamOnClient(currentTrack.videoId, targetQuality as 'high' | 'medium' | 'low', excludedArray);

          if (requestId !== this.currentPlayRequestId) {
            console.log(`[Audio Engine] Playback request outdated for "${currentTrack.title}", discarding.`);
            return;
          }

          if (clientSrc) {
            resolvedSrc = clientSrc;
            console.log(`[Audio Engine] Client-side resolution succeeded, using relay: ${resolvedSrc}`);
          }
        }

        targetSrc = resolvedSrc;
      } else {
        targetSrc = activePlayerInstance.src;
      }



      const currentSrc = activePlayerInstance.src;
      this.prefetchedTrackId = null;

      const decodeUrl = (url: string) => {
        try {
          return decodeURIComponent(url);
        } catch {
          return url;
        }
      };

      if (decodeUrl(currentSrc) !== decodeUrl(targetSrc)) {
        if (this.isCrossfading) {
          this.cancelActiveCrossfade();
        }
        activePlayerInstance.src = targetSrc;
        this.probeSignalMetadata(currentTrack, targetSrc);
      }

      if (isPlaying) {
        this.initAudioGraph();
        if (this.audioContext?.state === 'suspended') {
          this.audioContext.resume().catch((err) => console.warn('[AudioEngine] AudioContext resume deferred:', err));
        }
        
        this.updateMediaSession(currentTrack, true);
        this.syncPreAmpGain();

        // Audiophile micro-ramp up to target volume to prevent speaker pops
        if (this.mainGainNode && this.audioContext) {
          const now = this.audioContext.currentTime;
          const targetVol = usePlayerStore.getState().volume;
          this.mainGainNode.gain.cancelScheduledValues(now);
          this.mainGainNode.gain.setValueAtTime(0.0001, now);
          this.mainGainNode.gain.linearRampToValueAtTime(targetVol, now + 0.04);
        }

        activePlayerInstance.play()
          .then(() => {
            if (requestId === this.currentPlayRequestId && usePlayerStore.getState().isPlaying) {
              this.startProgressTimer();
            }
          })
          .catch((e) => {
            this.stopProgressTimer();
            if (e.name !== 'AbortError' && e.name !== 'NotAllowedError') {
              console.warn('Playback failed or interrupted:', e);
              usePlayerStore.getState().setPlaying(false);
              usePlayerStore.getState().setBuffering(false);
              this.showToast('Playback failed. Please check your network or try another track.', 'error');
            }
          });
      } else {
        // Audiophile micro-ramp down before pausing to eliminate speaker pops
        if (this.mainGainNode && this.audioContext && !activePlayerInstance.paused) {
          const now = this.audioContext.currentTime;
          this.mainGainNode.gain.cancelScheduledValues(now);
          this.mainGainNode.gain.setValueAtTime(this.mainGainNode.gain.value, now);
          this.mainGainNode.gain.linearRampToValueAtTime(0.0001, now + 0.03);
          this.pauseTimer = setTimeout(() => {
            this.pauseTimer = null;
            if (usePlayerStore.getState().isPlaying) return;
            activePlayerInstance.pause();
            this.stopProgressTimer();
            usePlayerStore.getState().setBuffering(false);
            this.updateMediaSession(currentTrack, false);
            if (this.mainGainNode && this.audioContext) {
              const resetTime = this.audioContext.currentTime;
              this.mainGainNode.gain.setValueAtTime(usePlayerStore.getState().volume, resetTime);
            }
          }, 30);
        } else {
          activePlayerInstance.pause();
          this.stopProgressTimer();
          usePlayerStore.getState().setBuffering(false);
          this.updateMediaSession(currentTrack, false);
        }
      }
    };

    setupSource();
  }

  private getStreamUrlWithParams(trackUrl: string, quality: string) {
    const base = trackUrl.startsWith('http') ? trackUrl : `${api.baseUrl}${trackUrl}`;
    const separator = base.includes('?') ? '&' : '?';
    return `${base}${separator}quality=${quality}`;
  }

  private setupUnlockListeners() {
    const unlock = () => {
      this.initAudioGraph();
      if (this.audioContext && this.audioContext.state === 'suspended') {
        this.audioContext.resume().catch((err) => console.warn('[AudioEngine] Unlock resume deferred:', err));
      }
      this.removeUnlockListeners();
    };
    this.unlockListener = unlock;
    window.addEventListener('click', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    window.addEventListener('touchstart', unlock, { once: true });
    window.addEventListener('pointerdown', unlock, { once: true });
  }

  private removeUnlockListeners() {
    if (this.unlockListener) {
      window.removeEventListener('click', this.unlockListener);
      window.removeEventListener('keydown', this.unlockListener);
      window.removeEventListener('touchstart', this.unlockListener);
      window.removeEventListener('pointerdown', this.unlockListener);
      this.unlockListener = null;
    }
  }

  public initAudioGraph() {
    if (this.audioContext) return;

    const storeState = usePlayerStore.getState();
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    const ctx = new AudioContextClass({ latencyHint: 'playback' });
    this.audioContext = ctx;

    const measuredLatency = Math.round(
      ((ctx.outputLatency || 0) + (ctx.baseLatency || 0)) * 1000
    );
    usePlayerStore.setState({ measuredAudioLatency: measuredLatency });
    useSignalStore.getState().setSignalInfo({ contextSampleRate: ctx.sampleRate, limiterThresholdDb: -1.0 });

    if (!this.sourceNodesCreated) {
      const source1 = ctx.createMediaElementSource(this.audio1);
      const source2 = ctx.createMediaElementSource(this.audio2);

      const gain1 = ctx.createGain();
      const gain2 = ctx.createGain();
      this.gainNode1 = gain1;
      this.gainNode2 = gain2;

      source1.connect(gain1);
      source2.connect(gain2);

      const filters: BiquadFilterNode[] = [];
      EQ_FREQUENCIES.forEach((freq, idx) => {
        const filter = ctx.createBiquadFilter();
        if (idx === 0) filter.type = 'lowshelf';
        else if (idx === EQ_FREQUENCIES.length - 1) filter.type = 'highshelf';
        else filter.type = 'peaking';
        filter.frequency.value = freq;
        // Exact Butterworth shelf Q and ISO 1-octave peaking Q
        filter.Q.value = idx === 0 || idx === EQ_FREQUENCIES.length - 1 ? Math.SQRT1_2 : Math.SQRT2;
        filter.gain.value = 0;
        filters.push(filter);
      });

      gain1.connect(filters[0]);
      gain2.connect(filters[0]);

      for (let i = 0; i < filters.length - 1; i++) {
        filters[i].connect(filters[i + 1]);
      }

      this.eqFilters = filters;
      const eqOutput = filters[filters.length - 1];

      this.bypassGainNode = ctx.createGain();
      this.bypassGainNode.gain.value = 1.0;

      this.analyserNode = ctx.createAnalyser();
      this.analyserNode.fftSize = 2048;

      this.mainGainNode = ctx.createGain();
      this.mainGainNode.gain.value = 1.0;

      // Transparent true-peak safety limiter: leaves clean audio untouched below -1.0 dBFS
      // while absorbing inter-sample overs from lossy Opus/AAC masters without bass crunch
      this.limiterNode = ctx.createDynamicsCompressor();
      this.limiterNode.threshold.setValueAtTime(-1.0, ctx.currentTime);
      this.limiterNode.knee.setValueAtTime(2.0, ctx.currentTime);
      this.limiterNode.ratio.setValueAtTime(20.0, ctx.currentTime);
      this.limiterNode.attack.setValueAtTime(0.003, ctx.currentTime);
      this.limiterNode.release.setValueAtTime(0.12, ctx.currentTime);

      // Default clean bypass route; HRTF Panner & Convolver are constructed lazily on demand
      eqOutput.connect(this.bypassGainNode);
      this.bypassGainNode.connect(this.analyserNode);
      this.analyserNode.connect(this.mainGainNode);
      this.mainGainNode.connect(this.limiterNode);
      this.limiterNode.connect(ctx.destination);

      this.sourceNodesCreated = true;
    }

    const preAmp = this.getPreAmpGain();
    const currentMultiplier = this.getLoudnessMultiplier(storeState.currentTrack);
    const targetGain = preAmp * currentMultiplier;

    if (this.gainNode1 && this.gainNode2) {
      this.gainNode1.gain.setValueAtTime(this.activePlayer === 1 ? targetGain : 0.0, ctx.currentTime);
      this.gainNode2.gain.setValueAtTime(this.activePlayer === 2 ? targetGain : 0.0, ctx.currentTime);
    }

    if (this.mainGainNode) {
      this.mainGainNode.gain.setValueAtTime(storeState.volume, ctx.currentTime);
    }

    if (this.eqFilters.length > 0) {
      this.eqFilters.forEach((filter, idx) => {
        if (storeState.equalizerBands[idx] !== undefined) {
          filter.gain.setValueAtTime(storeState.equalizerBands[idx], ctx.currentTime);
        }
      });
    }

    // Recompute exact cascaded EQ headroom after filter gains are initialized
    this.syncPreAmpGain(true);

    this.applySpatialParams(storeState.spatialAudioEnabled, storeState.spatialAudioConfig);
  }

  private ensureSpatialNodes() {
    if (!this.audioContext || !this.analyserNode || this.eqFilters.length === 0) return;
    if (this.pannerNode && this.dryGainNode && this.reverbGainNode) return;
    const ctx = this.audioContext;
    const eqOutput = this.eqFilters[this.eqFilters.length - 1];

    this.pannerNode = ctx.createPanner();
    this.pannerNode.panningModel = 'HRTF';
    this.pannerNode.distanceModel = 'inverse';
    this.pannerNode.refDistance = 2;
    this.pannerNode.rolloffFactor = 0;

    this.dryGainNode = ctx.createGain();
    this.dryGainNode.gain.value = 0.0;

    this.reverbGainNode = ctx.createGain();
    this.reverbGainNode.gain.value = 0.0;

    this.convolverNode = ctx.createConvolver();
    this.convolverNode.normalize = false;

    eqOutput.connect(this.dryGainNode);
    this.dryGainNode.connect(this.pannerNode);

    eqOutput.connect(this.convolverNode);
    this.convolverNode.connect(this.reverbGainNode);
    this.reverbGainNode.connect(this.pannerNode);

    this.pannerNode.connect(this.analyserNode);
  }

  private applySpatialParams(enabled: boolean, config: SpatialAudioConfig) {
    if (!this.audioContext || !this.bypassGainNode) return;
    const ctx = this.audioContext;
    const now = ctx.currentTime;

    if (!enabled) {
      this.bypassGainNode.gain.setTargetAtTime(1.0, now, 0.01);
      if (this.dryGainNode) this.dryGainNode.gain.setTargetAtTime(0.0, now, 0.01);
      if (this.reverbGainNode) this.reverbGainNode.gain.setTargetAtTime(0.0, now, 0.01);
      if (this.pannerNode) {
        this.pannerNode.positionX.setTargetAtTime(0, now, 0.01);
        this.pannerNode.positionY.setTargetAtTime(0, now, 0.01);
        this.pannerNode.positionZ.setTargetAtTime(-2, now, 0.01);
      }
      return;
    }

    this.ensureSpatialNodes();
    if (!this.pannerNode || !this.convolverNode || !this.reverbGainNode || !this.dryGainNode) return;

    this.bypassGainNode.gain.setTargetAtTime(0.0, now, 0.01);
    this.dryGainNode.gain.setTargetAtTime(1.0, now, 0.01);

    const elevationRad = (config.elevation * Math.PI) / 180;
    const xPos = (config.stereoWidth - 100) / 100;

    // Web Audio listener faces -Z by default, so negative Z places the stage in front
    this.pannerNode.positionX.setTargetAtTime(xPos * 2, now, 0.01);
    this.pannerNode.positionY.setTargetAtTime(Math.sin(elevationRad) * 2, now, 0.01);
    this.pannerNode.positionZ.setTargetAtTime(-Math.cos(elevationRad) * 2, now, 0.01);

    const roomSize = config.roomSize;
    if (roomSize === 'none') {
      this.reverbGainNode.gain.setTargetAtTime(0.0, now, 0.01);
    } else {
      let wetVolume = 0.15;
      if (roomSize === 'small') wetVolume = 0.12;
      else if (roomSize === 'medium') wetVolume = 0.2;
      else if (roomSize === 'large') wetVolume = 0.3;

      const buffer = this.getCachedImpulseResponse(ctx, roomSize);
      if (this.convolverNode.buffer !== buffer) {
        this.swapConvolverBuffer(buffer, wetVolume);
      } else {
        this.reverbGainNode.gain.setTargetAtTime(wetVolume, now, 0.01);
      }
    }
  }

  private swapConvolverBuffer(buffer: AudioBuffer, targetWetGain: number) {
    if (!this.audioContext || !this.convolverNode || !this.reverbGainNode || this.eqFilters.length === 0) return;
    const ctx = this.audioContext;
    const now = ctx.currentTime;
    const eqOutput = this.eqFilters[this.eqFilters.length - 1];

    if (this.convolverSwapTimer) {
      clearTimeout(this.convolverSwapTimer);
      this.convolverSwapTimer = null;
    }

    this.reverbGainNode.gain.setTargetAtTime(0.0, now, 0.01);

    this.convolverSwapTimer = setTimeout(() => {
      this.convolverSwapTimer = null;
      if (this.convolverNode && this.reverbGainNode && this.audioContext && this.eqFilters.length > 0) {
        const swapTime = this.audioContext.currentTime;
        try {
          eqOutput.disconnect(this.convolverNode);
          this.convolverNode.disconnect();
        } catch (e) {
          console.warn('[AudioEngine] Error disconnecting convolver node:', e);
        }

        const newConvolver = this.audioContext.createConvolver();
        newConvolver.normalize = false;
        newConvolver.buffer = buffer;
        eqOutput.connect(newConvolver);
        newConvolver.connect(this.reverbGainNode);
        this.convolverNode = newConvolver;
        this.reverbGainNode.gain.setTargetAtTime(targetWetGain, swapTime, 0.01);
      }
    }, 30);
  }

  private prefetchNextTrack() {
    const { queue, activeQueueIndex, repeat, streamingQuality } = usePlayerStore.getState();

    if (repeat === 'one') return;

    const nextIndex = activeQueueIndex + 1;
    if (nextIndex >= queue.length) return;
    const nextTrackObj = queue[nextIndex];

    if (!nextTrackObj || this.prefetchedTrackId === nextTrackObj.id) return;

    // Proactively pre-cache upcoming track metadata, stream links, and album art
    singularityEngine.prefetchUpcomingTracks(queue, activeQueueIndex);

    const inactivePlayer = this.activePlayer === 1 ? this.audio2 : this.audio1;
    const targetSrc = this.getStreamUrlWithParams(nextTrackObj.streamUrl, streamingQuality);

    inactivePlayer.src = targetSrc;
    inactivePlayer.preload = 'auto';
    this.prefetchedTrackId = nextTrackObj.id;
  }

  private cancelActiveCrossfade() {
    this.currentCrossfadeId++;
    if (this.crossfadeTimeout) {
      clearTimeout(this.crossfadeTimeout);
      this.crossfadeTimeout = null;
    }
    this.isCrossfading = false;

    if (this.activeFadeOutPlayer && this.activeFadeOutEndedListener) {
      this.activeFadeOutPlayer.removeEventListener('ended', this.activeFadeOutEndedListener);
      this.activeFadeOutPlayer = null;
      this.activeFadeOutEndedListener = null;
    }

    const inactivePlayer = this.activePlayer === 1 ? this.audio2 : this.audio1;
    try {
      inactivePlayer.pause();
      inactivePlayer.src = '';
    } catch (e) {
      console.warn('Error clearing inactive player during crossfade cancel:', e);
    }

    if (this.audioContext) {
      const now = this.audioContext.currentTime;
      const preAmp = this.getPreAmpGain();
      const currentTrack = usePlayerStore.getState().currentTrack;
      const targetGain = preAmp * this.getLoudnessMultiplier(currentTrack);

      if (this.gainNode1 && this.gainNode2) {
        this.gainNode1.gain.cancelScheduledValues(now);
        this.gainNode2.gain.cancelScheduledValues(now);
        this.gainNode1.gain.setValueAtTime(this.activePlayer === 1 ? targetGain : 0.0, now);
        this.gainNode2.gain.setValueAtTime(this.activePlayer === 2 ? targetGain : 0.0, now);
      }
    }
  }

  private async triggerCrossfade() {
    const { queue, activeQueueIndex, streamingQuality, repeat, shuffle, smartShuffle } = usePlayerStore.getState();
    if (repeat === 'one' || (shuffle && !smartShuffle) || queue.length === 0) return;

    let nextIndex = activeQueueIndex + 1;
    if (nextIndex >= queue.length) {
      if (repeat === 'all') nextIndex = 0;
      else return;
    }

    const nextTrackObj = queue[nextIndex];
    this.isCrossfading = true;
    this.currentCrossfadeId++;
    const activeCfId = this.currentCrossfadeId;

    const fadeOutPlayer = this.activePlayer === 1 ? this.audio1 : this.audio2;
    const fadeInPlayer = this.activePlayer === 1 ? this.audio2 : this.audio1;
    const fadeOutGain = this.activePlayer === 1 ? this.gainNode1 : this.gainNode2;
    const fadeInGain = this.activePlayer === 1 ? this.gainNode2 : this.gainNode1;

    if (!fadeOutPlayer || !fadeInPlayer || !fadeOutGain || !fadeInGain || !this.audioContext) {
      this.isCrossfading = false;
      return;
    }

    const targetSrc = this.getStreamUrlWithParams(nextTrackObj.streamUrl, streamingQuality);
    if (this.prefetchedTrackId !== nextTrackObj.id || !fadeInPlayer.src) {
      fadeInPlayer.src = targetSrc;
    }
    fadeInPlayer.playbackRate = this.playbackSpeed;

    try {
      await fadeInPlayer.play();
    } catch (e) {
      console.error('Failed to play crossfaded track:', e);
      this.isCrossfading = false;
      return;
    }

    if (activeCfId !== this.currentCrossfadeId || !this.audioContext) return;

    const now = this.audioContext.currentTime;
    const cfDur = Math.max(0.1, this.cachedCrossfadeDuration);

    const preAmp = this.getPreAmpGain();
    const fadeOutTarget = preAmp * this.getLoudnessMultiplier(usePlayerStore.getState().currentTrack);
    const fadeInTarget = preAmp * this.getLoudnessMultiplier(nextTrackObj);

    fadeOutGain.gain.cancelScheduledValues(now);
    fadeInGain.gain.cancelScheduledValues(now);

    const { fadeOutCurve: baseFadeOut, fadeInCurve: baseFadeIn } = this.getCrossfadeCurves();
    const fadeOutCurve = new Float32Array(baseFadeOut.length);
    const fadeInCurve = new Float32Array(baseFadeIn.length);
    for (let i = 0; i < baseFadeOut.length; i++) {
      fadeOutCurve[i] = baseFadeOut[i] * fadeOutTarget;
      fadeInCurve[i] = baseFadeIn[i] * fadeInTarget;
    }

    fadeOutGain.gain.setValueCurveAtTime(fadeOutCurve, now, cfDur);
    fadeInGain.gain.setValueCurveAtTime(fadeInCurve, now, cfDur);

    this.activePlayer = this.activePlayer === 1 ? 2 : 1;

    const onFadeOutEnded = () => {
      fadeOutPlayer.removeEventListener('ended', onFadeOutEnded);
      if (this.activeFadeOutPlayer === fadeOutPlayer && this.activeFadeOutEndedListener === onFadeOutEnded) {
        this.activeFadeOutPlayer = null;
        this.activeFadeOutEndedListener = null;
      }

      if (activeCfId !== this.currentCrossfadeId) return;

      fadeOutPlayer.pause();
      fadeOutPlayer.src = '';

      this.isPromotingCrossfade = true;
      usePlayerStore.setState({
        currentTrack: nextTrackObj,
        activeQueueIndex: nextIndex,
      });

      this.isCrossfading = false;
      this.prefetchedTrackId = null;
      if (this.crossfadeTimeout) {
        clearTimeout(this.crossfadeTimeout);
        this.crossfadeTimeout = null;
      }

      this.updateMediaSession(nextTrackObj, true);
    };

    this.activeFadeOutPlayer = fadeOutPlayer;
    this.activeFadeOutEndedListener = onFadeOutEnded;
    fadeOutPlayer.addEventListener('ended', onFadeOutEnded);

    if (this.crossfadeTimeout) clearTimeout(this.crossfadeTimeout);
    this.crossfadeTimeout = setTimeout(() => {
      onFadeOutEnded();
    }, (cfDur + 1.0) * 1000);
  }

  private getCrossfadeCurves() {
    if (this.cachedFadeOutCurve && this.cachedFadeInCurve) {
      return { fadeOutCurve: this.cachedFadeOutCurve, fadeInCurve: this.cachedFadeInCurve };
    }
    
    const curveLength = 40;
    const fadeOutCurve = new Float32Array(curveLength);
    const fadeInCurve = new Float32Array(curveLength);
    for (let i = 0; i < curveLength; i++) {
      const t = i / (curveLength - 1);
      fadeOutCurve[i] = Math.cos(t * Math.PI / 2);
      fadeInCurve[i] = Math.sin(t * Math.PI / 2);
    }
    this.cachedFadeOutCurve = fadeOutCurve;
    this.cachedFadeInCurve = fadeInCurve;
    return { fadeOutCurve, fadeInCurve };
  }

  private invalidateCrossfadeCurves() {
    this.cachedFadeOutCurve = null;
    this.cachedFadeInCurve = null;
  }

  private probeSignalMetadata(track: Track, srcUrl: string) {
    const store = useSignalStore.getState();
    if (track.source === 'local') {
      const mime = (track.mimeType || '').toLowerCase();
      const codec = mime.includes('flac') ? 'FLAC' : mime.includes('wav') ? 'WAV' : mime.includes('opus') || mime.includes('webm') ? 'OPUS' : mime.includes('mp4') || mime.includes('aac') ? 'AAC' : 'MP3';
      store.setSignalInfo({
        codec,
        bitrateKbps: track.bitrate || null,
        sampleRate: track.sampleRate || null,
        itag: null,
        cacheStatus: 'LOCAL',
      });
      return;
    }
    if (srcUrl.includes('/api/yt/proxy')) {
      store.setSignalInfo({ codec: 'RELAY', bitrateKbps: null, sampleRate: null, itag: null, cacheStatus: 'RELAY' });
      return;
    }
    store.resetStreamInfo();
    if (srcUrl.includes('/api/yt/stream/')) {
      // Lightweight ranged HEAD probe reads real X-Audio-* headers without extra stream download
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      fetch(srcUrl, { method: 'GET', headers: { Range: 'bytes=0-1' }, signal: controller.signal })
        .then((res) => {
          res.body?.cancel().catch(() => {});
          if (usePlayerStore.getState().currentTrack?.id !== track.id) return;
          const codec = res.headers.get('X-Audio-Codec') || (res.headers.get('Content-Type')?.includes('webm') ? 'OPUS' : res.headers.get('Content-Type')?.includes('mp4') ? 'AAC' : null);
          const br = parseInt(res.headers.get('X-Audio-Bitrate') || '', 10) || null;
          const sr = parseInt(res.headers.get('X-Audio-Sample-Rate') || '', 10) || null;
          const itag = parseInt(res.headers.get('X-Audio-Itag') || '', 10) || null;
          const cacheRaw = res.headers.get('X-Audio-Cache');
          const cacheStatus = cacheRaw === 'HIT' || cacheRaw === 'MISS' ? cacheRaw : null;
          useSignalStore.getState().setSignalInfo({ codec, bitrateKbps: br, sampleRate: sr, itag, cacheStatus });
        })
        .catch(() => {})
        .finally(() => clearTimeout(timer));
    }
  }

  private updateProgressOnce = () => {
    const player = this.activePlayer === 1 ? this.audio1 : this.audio2;
    const current = player.currentTime;
    const total = (Number.isFinite(player.duration) && player.duration > 0)
      ? player.duration
      : this.getCurrentTrackDuration();

    // Seamless A-B section loop enforcement
    const { abLoopStart, abLoopEnd } = usePlayerStore.getState();
    if (abLoopStart != null && abLoopEnd != null && abLoopEnd > abLoopStart + 0.25 && current >= abLoopEnd) {
      player.currentTime = abLoopStart;
      setTimeValues(abLoopStart, total, true);
      return;
    }

    setTimeValues(current, total);

    const cfDur = this.cachedCrossfadeDuration;
    if (
      total > 0 &&
      cfDur > 0 &&
      current >= total - cfDur &&
      !this.isCrossfading
    ) {
      this.triggerCrossfade();
    }

    if (total > 0 && current >= total * 0.6 && !this.prefetchedTrackId) {
      this.prefetchNextTrack();
    }
  };

  private tick = () => {
    this.updateProgressOnce();
    if (!document.hidden) {
      this.rafId = requestAnimationFrame(this.tick);
    } else {
      this.rafId = null;
    }
  };

  private startProgressTimer() {
    this.stopProgressTimer();
    if (document.hidden) {
      this.backgroundTimerId = setInterval(this.updateProgressOnce, 500);
    } else {
      this.rafId = requestAnimationFrame(this.tick);
    }
  }

  private stopProgressTimer() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.backgroundTimerId) {
      clearInterval(this.backgroundTimerId);
      this.backgroundTimerId = null;
    }
  }

  private getCachedImpulseResponse(ctx: AudioContext, roomSize: 'small' | 'medium' | 'large'): AudioBuffer {
    if (this.impulseCache.has(roomSize)) {
      return this.impulseCache.get(roomSize)!;
    }
    let duration = 0.5;
    let decay = 2.0;
    if (roomSize === 'small') {
      duration = 0.5;
      decay = 2.0;
    } else if (roomSize === 'medium') {
      duration = 1.2;
      decay = 1.5;
    } else if (roomSize === 'large') {
      duration = 2.5;
      decay = 1.0;
    }
    const buffer = this.createImpulseResponse(ctx, duration, decay);
    this.impulseCache.set(roomSize, buffer);
    return buffer;
  }

  private createImpulseResponse(ctx: AudioContext, duration: number, decay: number): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.max(1, Math.floor(sampleRate * duration));
    const preDelaySamples = Math.min(Math.floor(sampleRate * 0.014), Math.floor(length * 0.1));
    const impulse = ctx.createBuffer(2, length, sampleRate);
    const left = impulse.getChannelData(0);
    const right = impulse.getChannelData(1);

    // Natural frequency-damped diffuse tail with 14ms pre-delay for vocal clarity
    let lpL = 0;
    let lpR = 0;
    let energySum = 0;
    for (let i = preDelaySamples; i < length; i++) {
      const pct = (i - preDelaySamples) / Math.max(1, length - preDelaySamples);
      const fadeIn = Math.min(1, (i - preDelaySamples) / Math.max(1, sampleRate * 0.008));
      const env = fadeIn * Math.pow(1 - pct, decay);
      // Gradually absorb high frequencies over the tail like physical room walls
      const coeff = 0.35 + pct * 0.52;
      const whiteL = Math.random() * 2 - 1;
      const whiteR = Math.random() * 2 - 1;
      lpL = lpL * coeff + whiteL * (1 - coeff);
      lpR = lpR * coeff + whiteR * (1 - coeff);
      const sampleL = lpL * env;
      const sampleR = lpR * env;
      left[i] = sampleL;
      right[i] = sampleR;
      energySum += sampleL * sampleL + sampleR * sampleR;
    }

    // RMS normalize so switching room sizes stays loudness-balanced
    const norm = energySum > 0 ? 1 / Math.sqrt(energySum / 2) : 1;
    const scale = Math.min(norm * 0.75, 1.5);
    for (let i = preDelaySamples; i < length; i++) {
      left[i] *= scale;
      right[i] *= scale;
    }
    return impulse;
  }

  private updateMediaSession(track: Track | null, isPlaying: boolean) {
    if (!('mediaSession' in navigator)) return;

    if (!track) {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
      return;
    }

    const coverUrl = api.coverUrl(track.coverArtUrl, track.videoId) || '';

    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album || '',
      artwork: coverUrl ? [
        { src: coverUrl, sizes: '96x96', type: 'image/jpeg' },
        { src: coverUrl, sizes: '128x128', type: 'image/jpeg' },
        { src: coverUrl, sizes: '256x256', type: 'image/jpeg' },
        { src: coverUrl, sizes: '512x512', type: 'image/jpeg' }
      ] : [],
    });

    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';

    if ('setPositionState' in navigator.mediaSession && Number.isFinite(track.duration) && track.duration > 0) {
      try {
        const activeAudio = this.activePlayer === 1 ? this.audio1 : this.audio2;
        navigator.mediaSession.setPositionState({
          duration: track.duration,
          playbackRate: this.playbackSpeed,
          position: Math.min(activeAudio.currentTime || 0, track.duration),
        });
      } catch (e) {
        // Ignore transient position state errors
      }
    }

    if (!this.mediaSessionHandlersRegistered) {
      this.mediaSessionHandlersRegistered = true;
      navigator.mediaSession.setActionHandler('play', () => usePlayerStore.getState().setPlaying(true));
      navigator.mediaSession.setActionHandler('pause', () => usePlayerStore.getState().setPlaying(false));
      navigator.mediaSession.setActionHandler('previoustrack', () => usePlayerStore.getState().prevTrack());
      navigator.mediaSession.setActionHandler('nexttrack', () => usePlayerStore.getState().nextTrack());
      navigator.mediaSession.setActionHandler('seekto', (e) => {
        if (e.seekTime != null) this.seek(e.seekTime);
      });
      navigator.mediaSession.setActionHandler('seekbackward', (details) => {
        const activeAudio = this.activePlayer === 1 ? this.audio1 : this.audio2;
        const skipTime = details.seekOffset || 10;
        this.seek(Math.max((activeAudio.currentTime || 0) - skipTime, 0));
      });
      navigator.mediaSession.setActionHandler('seekforward', (details) => {
        const activeAudio = this.activePlayer === 1 ? this.audio1 : this.audio2;
        const skipTime = details.seekOffset || 10;
        const dur = this.getCurrentTrackDuration();
        this.seek(Math.min((activeAudio.currentTime || 0) + skipTime, dur));
      });
    }
  }

  private showToast(message: string, type: 'success' | 'error' | 'info' = 'success') {
    useToastStore.getState().addToast(message, type);
  }

  private async handlePlaybackError(audio: HTMLAudioElement) {
    const err = audio.error;
    console.error('[Audio Engine] Playback error event:', err);
    
    if (err) {
      this.trackFailureCount++;
      
      try {
        if (audio.src && audio.src.includes('/api/yt/proxy')) {
          const urlObj = new URL(audio.src);
          const proxiedUrlStr = urlObj.searchParams.get('url');
          if (proxiedUrlStr) {
            const proxiedUrl = new URL(proxiedUrlStr);
            console.log(`[Audio Engine] Adding failed proxy instance to exclusions: ${proxiedUrl.origin}`);
            this.excludedInstances.add(proxiedUrl.origin);
          }
        }
      } catch (e) {
        console.warn('[Audio Engine] Failed to parse failed instance domain:', e);
      }

      if (this.trackFailureCount >= 3) {
        console.warn(`[Audio Engine] Track failed after 3 attempts. Skipping...`);
        this.trackFailureCount = 0;
        this.excludedInstances.clear();
        usePlayerStore.getState().setBuffering(false);
        usePlayerStore.getState().setPlaying(false);
        audio.pause();
        audio.src = '';
        this.showToast('Playback failed. Skipping to next track...', 'error');
        usePlayerStore.getState().nextTrack();
        return;
      }

      const currentTrack = usePlayerStore.getState().currentTrack;
      if (!currentTrack) return;

      const lastTime = audio.currentTime;
      const retryTrackId = currentTrack.id;
      this.showToast(`Playback interrupted. Retrying (attempt ${this.trackFailureCount + 1}/3)...`, 'info');
      usePlayerStore.getState().setBuffering(true);

      this.clearPendingRetryListener();
      const onCanPlay = async () => {
        if (this.pendingRetryListener?.listener === onCanPlay) {
          this.pendingRetryListener = null;
        }
        audio.removeEventListener('canplay', onCanPlay);
        if (usePlayerStore.getState().currentTrack?.id !== retryTrackId) return;
        try {
          if (lastTime > 0 && Math.abs(audio.currentTime - lastTime) > 1) {
            audio.currentTime = lastTime;
          }
          if (usePlayerStore.getState().isPlaying) {
            await audio.play();
          }
        } catch (playErr) {
          console.error('[Audio Engine] Auto-resume play failed:', playErr);
        } finally {
          usePlayerStore.getState().setBuffering(false);
        }
      };

      this.pendingRetryListener = { audio, listener: onCanPlay };
      audio.addEventListener('canplay', onCanPlay);

      try {
        this.handlePlaybackStateChange(
          currentTrack,
          usePlayerStore.getState().isPlaying,
          usePlayerStore.getState().streamingQuality,
          false, // trackChanged = false
          true,  // qualityChanged = true
          true   // isRetry = true (preserve trackFailureCount & excludedInstances)
        );
      } catch (retryErr) {
        this.clearPendingRetryListener();
        console.error('[Audio Engine] Recovery retry failed:', retryErr);
        usePlayerStore.getState().setPlaying(false);
        usePlayerStore.getState().setBuffering(false);
        this.showToast('Playback failed. Skipping to next track...', 'error');
        usePlayerStore.getState().nextTrack();
      }
    }
  }

  public async destroy() {
    if (this.unsubscribeStore) {
      this.unsubscribeStore();
      this.unsubscribeStore = null;
    }
    this.removeUnlockListeners();
    this.listenersAbortController.abort();

    this.stopProgressTimer();
    this.clearPendingRetryListener();
    if (this.pauseTimer) { clearTimeout(this.pauseTimer); this.pauseTimer = null; }
    if (this.seekTimer) { clearTimeout(this.seekTimer); this.seekTimer = null; }
    if (this.convolverSwapTimer) { clearTimeout(this.convolverSwapTimer); this.convolverSwapTimer = null; }
    this.cancelActiveCrossfade();
    this.disconnectAudioGraphNodes();
    
    if (this.audioContext) {
      try {
        await this.audioContext.close();
      } catch (e) {
        console.warn('Error closing AudioContext:', e);
      }
      this.audioContext = null;
    }
    
    this.audio1.pause();
    this.audio1.src = '';
    
    this.audio2.pause();
    this.audio2.src = '';
    
    this.gainNode1 = null;
    this.gainNode2 = null;
    this.eqFilters = [];
    this.pannerNode = null;
    this.convolverNode = null;
    this.reverbGainNode = null;
    this.dryGainNode = null;
    this.bypassGainNode = null;
    this.analyserNode = null;
    this.mainGainNode = null;
    this.limiterNode = null;
    this.sourceNodesCreated = false;
    this.prefetchedTrackId = null;
    this.impulseCache.clear();
  }

  private disconnectAudioGraphNodes() {
    try {
      if (this.gainNode1) this.gainNode1.disconnect();
      if (this.gainNode2) this.gainNode2.disconnect();
      if (this.eqFilters.length > 0) {
        this.eqFilters.forEach(f => f.disconnect());
      }
      if (this.bypassGainNode) this.bypassGainNode.disconnect();
      if (this.pannerNode) this.pannerNode.disconnect();
      if (this.convolverNode) this.convolverNode.disconnect();
      if (this.reverbGainNode) this.reverbGainNode.disconnect();
      if (this.dryGainNode) this.dryGainNode.disconnect();
      if (this.analyserNode) this.analyserNode.disconnect();
      if (this.mainGainNode) this.mainGainNode.disconnect();
      if (this.limiterNode) this.limiterNode.disconnect();
    } catch (e) {
      console.warn('[AudioEngine] Error disconnecting Web Audio nodes:', e);
    }
  }

  public seek(time: number) {
    const activePlayerInstance = this.activePlayer === 1 ? this.audio1 : this.audio2;
    const rawDuration = (Number.isFinite(activePlayerInstance.duration) && activePlayerInstance.duration > 0)
      ? activePlayerInstance.duration
      : this.getCurrentTrackDuration();
    const clampedTime = rawDuration > 0
      ? Math.max(0, Math.min(time, rawDuration))
      : Math.max(0, time);

    if (this.seekTimer) {
      clearTimeout(this.seekTimer);
      this.seekTimer = null;
    }

    const applySeek = () => {
      activePlayerInstance.currentTime = clampedTime;
      const duration = (Number.isFinite(activePlayerInstance.duration) && activePlayerInstance.duration > 0)
        ? activePlayerInstance.duration
        : this.getCurrentTrackDuration();
      setTimeValues(clampedTime, duration, true);
      if ('mediaSession' in navigator && 'setPositionState' in navigator.mediaSession && duration > 0) {
        try {
          navigator.mediaSession.setPositionState({
            duration,
            playbackRate: this.playbackSpeed,
            position: Math.min(clampedTime, duration),
          });
        } catch {}
      }
      listenTogetherService.broadcastHostState(true);
    };

    if (this.audioContext && this.mainGainNode && !activePlayerInstance.paused) {
      const now = this.audioContext.currentTime;
      const targetVol = usePlayerStore.getState().volume;
      this.mainGainNode.gain.cancelScheduledValues(now);
      this.mainGainNode.gain.setValueAtTime(this.mainGainNode.gain.value, now);
      this.mainGainNode.gain.linearRampToValueAtTime(0.0001, now + 0.025);
      this.seekTimer = setTimeout(() => {
        this.seekTimer = null;
        applySeek();
        if (this.audioContext && this.mainGainNode) {
          const resumeTime = this.audioContext.currentTime;
          this.mainGainNode.gain.cancelScheduledValues(resumeTime);
          this.mainGainNode.gain.setValueAtTime(0.0001, resumeTime);
          this.mainGainNode.gain.linearRampToValueAtTime(targetVol, resumeTime + 0.035);
        }
      }, 25);
    } else {
      applySeek();
    }
  }

  public getAnalyser(): AnalyserNode | null {
    return this.analyserNode;
  }
}

// HMR Cleanup: destroy previous instance if it exists
if ((window as any).__audioEngineInstance__) {
  try {
    (window as any).__audioEngineInstance__.destroy();
  } catch (e) {
    console.warn('Error destroying old audioEngine instance during HMR:', e);
  }
}

export const audioEngine = new AudioEngine();
(window as any).__audioEngineInstance__ = audioEngine;

export const closeAudioEngine = async () => {
  await audioEngine.destroy();
};

export const useAudioEngine = () => {
  const seek = useCallback((time: number) => {
    audioEngine.seek(time);
  }, []);

  const getAnalyser = useCallback((): AnalyserNode | null => {
    return audioEngine.getAnalyser();
  }, []);

  return { seek, getAnalyser };
};
