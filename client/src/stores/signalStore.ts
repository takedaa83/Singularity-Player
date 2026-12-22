import { create } from 'zustand';

export interface StreamSignalInfo {
  codec: string | null;
  bitrateKbps: number | null;
  sampleRate: number | null;
  itag: number | null;
  cacheStatus: 'HIT' | 'MISS' | 'LOCAL' | 'RELAY' | null;
  contextSampleRate: number | null;
  eqHeadroomDb: number;
  limiterThresholdDb: number;
}

interface SignalStoreState extends StreamSignalInfo {
  setSignalInfo: (partial: Partial<StreamSignalInfo>) => void;
  resetStreamInfo: () => void;
}

export const useSignalStore = create<SignalStoreState>((set) => ({
  codec: null,
  bitrateKbps: null,
  sampleRate: null,
  itag: null,
  cacheStatus: null,
  contextSampleRate: null,
  eqHeadroomDb: 0,
  limiterThresholdDb: -1.0,
  setSignalInfo: (partial) => set((s) => ({ ...s, ...partial })),
  resetStreamInfo: () =>
    set((s) => ({
      ...s,
      codec: null,
      bitrateKbps: null,
      sampleRate: null,
      itag: null,
      cacheStatus: null,
    })),
}));
