import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { UserSettings, DEFAULT_USER_SETTINGS } from '../types';
import { usePlayerStore } from './playerStore';
import { createDebouncedStorage } from '../utils/debouncedStorage';

const debouncedStorage = createJSONStorage(() => createDebouncedStorage(250));

interface SettingsStore {
  settings: UserSettings;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  updateSetting: <K extends keyof UserSettings>(key: K, value: UserSettings[K]) => void;
  resetSettings: () => void;
}

export const useSettingsStore = create<SettingsStore>()(
  persist(
    (set) => ({
      settings: { ...DEFAULT_USER_SETTINGS },
      sidebarCollapsed: false,
      setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),

      updateSetting: (key, value) => {
        set((state) => ({
          settings: { ...state.settings, [key]: value },
        }));

        // Propagate updates to playerStore for matching keys
        const playerState = usePlayerStore.getState();
        if (key === 'volume') {
          playerState.setVolume(value as number);
        } else if (key === 'shuffle') {
          usePlayerStore.setState({ shuffle: value as boolean });
        } else if (key === 'repeat') {
          playerState.setRepeat(value as any);
        } else if (key === 'crossfadeDuration') {
          playerState.setCrossfadeDuration(value as number);
        } else if (key === 'playbackSpeed') {
          playerState.setPlaybackSpeed(value as number);
        } else if (key === 'eqBands') {
          playerState.setEqualizerBands(value as number[]);
        } else if (key === 'spatialAudioEnabled') {
          playerState.setSpatialAudioEnabled(value as boolean);
        } else if (key === 'spatialAudioConfig') {
          playerState.setSpatialAudioConfig(value as any);
        }
      },

      resetSettings: () => {
        set({ settings: { ...DEFAULT_USER_SETTINGS } });

        // Batch all playerStore resets into a single state update
        usePlayerStore.setState({
          volume: DEFAULT_USER_SETTINGS.volume,
          isMuted: DEFAULT_USER_SETTINGS.volume === 0,
          shuffle: DEFAULT_USER_SETTINGS.shuffle,
          repeat: DEFAULT_USER_SETTINGS.repeat,
          crossfadeDuration: DEFAULT_USER_SETTINGS.crossfadeDuration,
          playbackSpeed: DEFAULT_USER_SETTINGS.playbackSpeed,
          equalizerBands: [...DEFAULT_USER_SETTINGS.eqBands],
          spatialAudioEnabled: DEFAULT_USER_SETTINGS.spatialAudioEnabled,
          spatialAudioConfig: { ...DEFAULT_USER_SETTINGS.spatialAudioConfig },
          streamingQuality: 'high',
        });
      },
    }),
    {
      name: 'singularity-settings',
      storage: debouncedStorage,
    }
  )
);
