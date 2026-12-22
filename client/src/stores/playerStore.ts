import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { Track, SpatialAudioConfig, DEFAULT_USER_SETTINGS } from '../types';
import { initDB } from '../lib/db';
import { api } from '../utils/api';
import { isDuplicateTrack } from '../utils/trackUtils';
import { createDebouncedStorage } from '../utils/debouncedStorage';

const debouncedPlayerStorage = createJSONStorage(() => createDebouncedStorage(250));
let smartShuffleRequestSeq = 0;

const triggerPrefetch = (track: Track | null) => {
  if (!track || track.source !== 'youtube' || !track.videoId) return;
  api.ytPrefetch([track.videoId]).catch(() => {});
};

const prefetchNextQueuedTrack = (queue: Track[], activeQueueIndex: number, shuffle: boolean, repeat: 'off' | 'one' | 'all') => {
  if (queue.length === 0) return;
  let nextIndex = activeQueueIndex + 1;
  if (nextIndex >= queue.length) {
    if (repeat === 'all') nextIndex = 0;
    else return;
  }
  const nextTrack = queue[nextIndex];
  triggerPrefetch(nextTrack);
};

interface PlayerState {
  currentTrack: Track | null;
  isPlaying: boolean;
  queue: Track[];
  originalQueue: Track[]; // preserved order for un-shuffle
  activeQueueIndex: number;
  volume: number;
  shuffle: boolean;
  smartShuffle: boolean;
  repeat: 'off' | 'one' | 'all';
  playbackSpeed: number;
  crossfadeDuration: number;
  equalizerBands: number[]; // 10 ISO band gains
  visualizerStyle: 'bars' | 'wave' | 'circular';
  isMuted: boolean;
  prevVolume: number;
  spatialAudioEnabled: boolean;
  spatialAudioConfig: SpatialAudioConfig;
  favorites: string[]; // Track IDs of favorited tracks
  isBuffering: boolean;
  streamingQuality: 'high' | 'medium' | 'low';
  measuredAudioLatency: number;
  autoplay: boolean;
  sleepTimerMinutes: number | null;
  sleepTimerEndTimestamp: number | null;
  reverbPreset: 'off' | 'cathedral' | 'arena' | 'studio' | 'lofi';
  karaokeMode: 'off' | 'vocal_cut' | 'vocal_boost';
  vibeMatrixCoords: { x: number; y: number } | null;
  activeVisualizer: 'off' | 'bars' | 'wave' | 'circular' | '3d_tunnel' | '3d_blob' | '3d_spectrum';
  abLoopStart: number | null;
  abLoopEnd: number | null;
  
  // Actions
  setAbLoopStart: (t: number | null) => void;
  setAbLoopEnd: (t: number | null) => void;
  clearAbLoop: () => void;
  setReverbPreset: (preset: 'off' | 'cathedral' | 'arena' | 'studio' | 'lofi') => void;
  setKaraokeMode: (mode: 'off' | 'vocal_cut' | 'vocal_boost') => void;
  setVibeMatrixCoords: (coords: { x: number; y: number } | null) => void;
  setActiveVisualizer: (visualizer: 'off' | 'bars' | 'wave' | 'circular' | '3d_tunnel' | '3d_blob' | '3d_spectrum') => void;
  setSleepTimer: (minutes: number | null) => void;
  setPlaying: (playing: boolean) => void;
  setAutoplay: (autoplay: boolean) => void;
  playTrack: (track: Track, newQueue?: Track[]) => void;
  addToQueue: (track: Track) => void;
  playNext: (track: Track) => void;
  setQueue: (queue: Track[], startIndex?: number) => void;
  nextTrack: (force?: boolean) => void;
  prevTrack: () => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  toggleSmartShuffle: () => void;
  setRepeat: (repeat: 'off' | 'one' | 'all') => void;
  setPlaybackSpeed: (speed: number) => void;
  setCrossfadeDuration: (duration: number) => void;
  setEqualizerBands: (bands: number[]) => void;
  setVisualizerStyle: (style: 'bars' | 'wave' | 'circular') => void;
  setSpatialAudioEnabled: (enabled: boolean) => void;
  setSpatialAudioConfig: (config: SpatialAudioConfig) => void;
  clearQueue: () => void;
  removeFromQueue: (index: number) => void;
  reorderQueue: (newQueue: Track[]) => void;
  loadFavorites: () => Promise<void>;
  setBuffering: (buffering: boolean) => void;
  setStreamingQuality: (quality: 'high' | 'medium' | 'low') => void;
}

// Helper to shuffle queue using Fisher-Yates
const shuffleArray = <T>(array: T[]): T[] => {
  const newArray = [...array];
  for (let i = newArray.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [newArray[i], newArray[j]] = [newArray[j], newArray[i]];
  }
  return newArray;
};

// Helper for Smart Shuffle (balanced interleave by artist)
const smartShuffleArray = (array: Track[], currentTrack: Track | null): Track[] => {
  if (array.length <= 1) return array;
  
  // Separate current track to keep it first
  const remaining = array.filter(t => !currentTrack || t.id !== currentTrack.id);
  
  // Group by artist
  const groups: Record<string, Track[]> = {};
  for (const track of remaining) {
    const artist = (track.artist || 'Unknown').toLowerCase().trim();
    if (!groups[artist]) groups[artist] = [];
    groups[artist].push(track);
  }
  
  // Shuffle each artist group individually
  for (const artist in groups) {
    groups[artist] = shuffleArray(groups[artist]);
  }
  
  // Interleave the groups (distribute them evenly)
  const groupLists = Object.values(groups).sort((a, b) => b.length - a.length);
  const result: Track[] = [];
  
  while (groupLists.length > 0) {
    for (let i = 0; i < groupLists.length; i++) {
      const item = groupLists[i].pop();
      if (item) {
        result.push(item);
      }
    }
    // Remove empty groups
    for (let i = groupLists.length - 1; i >= 0; i--) {
      if (groupLists[i].length === 0) {
        groupLists.splice(i, 1);
      }
    }
  }
  
  return currentTrack ? [currentTrack, ...result] : result;
};

export const usePlayerStore = create<PlayerState>()(
  persist(
    (set, get) => ({
      currentTrack: null,
      isPlaying: false,
      queue: [],
      originalQueue: [],
      activeQueueIndex: -1,
      spatialAudioEnabled: false,
      spatialAudioConfig: DEFAULT_USER_SETTINGS.spatialAudioConfig,
      volume: DEFAULT_USER_SETTINGS.volume,
      shuffle: DEFAULT_USER_SETTINGS.shuffle,
      smartShuffle: false,
      repeat: DEFAULT_USER_SETTINGS.repeat,
      playbackSpeed: DEFAULT_USER_SETTINGS.playbackSpeed,
      crossfadeDuration: DEFAULT_USER_SETTINGS.crossfadeDuration,
      equalizerBands: [...DEFAULT_USER_SETTINGS.eqBands],
      visualizerStyle: 'bars',
      isMuted: false,
      prevVolume: DEFAULT_USER_SETTINGS.volume,
      favorites: [],
      isBuffering: false,
      streamingQuality: 'high',
      measuredAudioLatency: 0,
      autoplay: true,
      sleepTimerMinutes: null,
      sleepTimerEndTimestamp: null,
      reverbPreset: 'off',
      karaokeMode: 'off',
      vibeMatrixCoords: null,
      activeVisualizer: 'off',
      abLoopStart: null,
      abLoopEnd: null,

      setAbLoopStart: (t) => set({ abLoopStart: t }),
      setAbLoopEnd: (t) => set({ abLoopEnd: t }),
      clearAbLoop: () => set({ abLoopStart: null, abLoopEnd: null }),

      setReverbPreset: (preset) => set({ reverbPreset: preset }),
      setKaraokeMode: (mode) => set({ karaokeMode: mode }),
      setVibeMatrixCoords: (coords) => set({ vibeMatrixCoords: coords }),
      setActiveVisualizer: (visualizer) => set({ activeVisualizer: visualizer }),

      setSleepTimer: (minutes) => {
        if (!minutes || minutes <= 0) {
          set({ sleepTimerMinutes: null, sleepTimerEndTimestamp: null });
        } else {
          set({
            sleepTimerMinutes: minutes,
            sleepTimerEndTimestamp: Date.now() + minutes * 60 * 1000
          });
        }
      },

      setPlaying: (playing) => set({ isPlaying: playing }),
      setAutoplay: (autoplay) => set({ autoplay }),
      setBuffering: (buffering) => set({ isBuffering: buffering }),
      setStreamingQuality: (quality) => set({ streamingQuality: quality }),

      playTrack: (track, newQueue) => {
        const { queue } = get();
        let updatedQueue = newQueue || [...queue];
        
        // If not in the queue, prepend or insert next
        let index = updatedQueue.findIndex(t => t.id === track.id);
        if (index === -1) {
          updatedQueue = [track, ...updatedQueue];
          index = 0;
        }

        set({
          currentTrack: track,
          queue: updatedQueue,
          activeQueueIndex: index,
          isPlaying: true,
          abLoopStart: null,
          abLoopEnd: null,
        });
        prefetchNextQueuedTrack(updatedQueue, index, get().shuffle, get().repeat);

        // Auto-queue similar recommendations if ending
        const remaining = updatedQueue.length - 1 - index;
        if (remaining <= 2 && get().autoplay) {
          import('../services/smartQueueService')
            .then(({ SmartQueueService }) => SmartQueueService.triggerAutoQueue(track))
            .catch(() => {});
        }
      },

      addToQueue: (track) => {
        const { queue, currentTrack, activeQueueIndex, autoplay } = get();
        const userTrack: Track = { ...track, isAutoQueued: false, queuedBy: 'user' };

        if (!currentTrack) {
          set({
            queue: [userTrack],
            currentTrack: userTrack,
            activeQueueIndex: 0,
            isPlaying: false
          });
          return;
        }

        // Prevent duplicate of current or already manually queued tracks
        if (queue.some(t => (!t.isAutoQueued && t.queuedBy !== 'auto') && (t.id === track.id || isDuplicateTrack(t, track)))) {
          return;
        }

        // Keep played tracks & current track intact
        const head = queue.slice(0, activeQueueIndex + 1);
        // Retain only previous manual user tracks in upcoming, evicting stale auto-queue items
        const upcomingManual = queue.slice(activeQueueIndex + 1).filter(t => 
          !t.isAutoQueued && t.queuedBy !== 'auto' && t.id !== userTrack.id && !isDuplicateTrack(t, userTrack)
        );

        const newQueue = [...head, ...upcomingManual, userTrack];
        set({ queue: newQueue });
        prefetchNextQueuedTrack(newQueue, activeQueueIndex, get().shuffle, get().repeat);

        // Regenerate fresh recommendations based on the new user track
        if (autoplay) {
          import('../services/smartQueueService')
            .then(({ SmartQueueService }) => SmartQueueService.triggerAutoQueue(userTrack, { forceReanchor: true }))
            .catch(() => {});
        }
      },

      playNext: (track) => {
        const { queue, currentTrack, activeQueueIndex, autoplay } = get();
        const userTrack: Track = { ...track, isAutoQueued: false, queuedBy: 'user' };

        if (!currentTrack) {
          set({
            queue: [userTrack],
            currentTrack: userTrack,
            activeQueueIndex: 0,
            isPlaying: true
          });
          prefetchNextQueuedTrack([userTrack], 0, get().shuffle, get().repeat);
          return;
        }

        // Keep played tracks & current track intact
        const head = queue.slice(0, activeQueueIndex + 1);
        // Retain only manual user tracks in upcoming, evicting stale auto-queue items
        const upcomingManual = queue.slice(activeQueueIndex + 1).filter(t => 
          !t.isAutoQueued && t.queuedBy !== 'auto' && t.id !== userTrack.id && !isDuplicateTrack(t, userTrack)
        );

        // Insert user track immediately next
        const newQueue = [...head, userTrack, ...upcomingManual];
        set({ queue: newQueue });
        prefetchNextQueuedTrack(newQueue, activeQueueIndex, get().shuffle, get().repeat);

        // Regenerate fresh recommendations based on the new user track
        if (autoplay) {
          import('../services/smartQueueService')
            .then(({ SmartQueueService }) => SmartQueueService.triggerAutoQueue(userTrack, { forceReanchor: true }))
            .catch(() => {});
        }
      },

      setQueue: (newQueue, startIndex = 0) => {
        if (newQueue.length === 0) {
          set({
            queue: [],
            originalQueue: [],
            currentTrack: null,
            activeQueueIndex: -1,
            isPlaying: false
          });
          return;
        }
        
        const index = Math.max(0, Math.min(startIndex, newQueue.length - 1));
        const track = newQueue[index];
        set({
          queue: newQueue,
          originalQueue: [],
          activeQueueIndex: index,
          currentTrack: track,
          isPlaying: true
        });
        prefetchNextQueuedTrack(newQueue, index, get().shuffle, get().repeat);

        // Auto-queue similar recommendations if ending
        const remaining = newQueue.length - 1 - index;
        if (remaining <= 2 && get().autoplay) {
          import('../services/smartQueueService')
            .then(({ SmartQueueService }) => SmartQueueService.triggerAutoQueue(track))
            .catch(() => {});
        }
      },

      nextTrack: (force = false) => {
        const { queue, activeQueueIndex, repeat, shuffle, smartShuffle } = get();
        if (queue.length === 0) return;

        // Handle repeat one (unless skipped manually)
        if (repeat === 'one' && !force) {
          // Keep playing the same track
          set({ isPlaying: true });
          return;
        }

        let nextIndex: number;

        if (shuffle && !smartShuffle) {
          if (queue.length === 1) {
            nextIndex = 0;
          } else {
            // Avoid immediately repeating the current track when alternatives exist
            let candidate = Math.floor(Math.random() * (queue.length - 1));
            if (candidate >= activeQueueIndex) candidate++;
            nextIndex = candidate;
          }
        } else {
          nextIndex = activeQueueIndex + 1;
          if (nextIndex >= queue.length) {
            if (repeat === 'all') {
              nextIndex = 0;
            } else {
              // End of queue, stop playback
              set({ isPlaying: false });
              return;
            }
          }
        }

        const nextTrack = queue[nextIndex];
        set({
          activeQueueIndex: nextIndex,
          currentTrack: nextTrack,
          isPlaying: true
        });
        prefetchNextQueuedTrack(queue, nextIndex, shuffle, repeat);

        // Auto-queue similar recommendations if ending
        const remaining = queue.length - 1 - nextIndex;
        if (remaining <= 2 && get().autoplay) {
          import('../services/smartQueueService')
            .then(({ SmartQueueService }) => SmartQueueService.triggerAutoQueue(nextTrack))
            .catch(() => {});
        }
      },

      prevTrack: () => {
        const { queue, activeQueueIndex, repeat } = get();
        if (queue.length === 0) return;

        let prevIndex = activeQueueIndex - 1;
        if (prevIndex < 0) {
          if (repeat === 'all') {
            prevIndex = queue.length - 1;
          } else {
            // Stay on first track
            prevIndex = 0;
          }
        }

        set({
          activeQueueIndex: prevIndex,
          currentTrack: queue[prevIndex],
          isPlaying: true
        });
        prefetchNextQueuedTrack(queue, prevIndex, get().shuffle, repeat);
      },

      setVolume: (vol) => {
        const volume = Math.max(0, Math.min(vol, 1));
        set({ volume, isMuted: volume === 0 });
      },

      toggleMute: () => {
        const { isMuted, volume, prevVolume } = get();
        if (isMuted) {
          set({ isMuted: false, volume: prevVolume });
        } else {
          set({ isMuted: true, prevVolume: volume, volume: 0 });
        }
      },

      toggleShuffle: () => {
        const { shuffle, smartShuffle, queue, originalQueue, currentTrack } = get();
        
        // Cycle: Off (shuffle=false, smart=false) -> On (shuffle=true, smart=false) -> Smart (shuffle=false, smart=true) -> Off
        if (!shuffle && !smartShuffle) {
          // Turn on Standard Shuffle
          if (queue.length > 0 && currentTrack) {
            const remaining = queue.filter(t => t.id !== currentTrack.id);
            const shuffled = [currentTrack, ...shuffleArray(remaining)];
            set({
              shuffle: true,
              smartShuffle: false,
              originalQueue: [...queue],
              queue: shuffled,
              activeQueueIndex: 0
            });
            prefetchNextQueuedTrack(shuffled, 0, true, get().repeat);
          } else {
            set({ shuffle: true, smartShuffle: false });
          }
        } else if (shuffle && !smartShuffle) {
          // Turn on Smart Shuffle (cycle from standard to smart)
          get().toggleSmartShuffle();
        } else {
          // Turn off all shuffle
          if (originalQueue.length > 0 && currentTrack) {
            const restoredIndex = originalQueue.findIndex(t => t.id === currentTrack.id);
            set({
              shuffle: false,
              smartShuffle: false,
              queue: [...originalQueue],
              activeQueueIndex: restoredIndex >= 0 ? restoredIndex : 0,
            });
            prefetchNextQueuedTrack(originalQueue, restoredIndex >= 0 ? restoredIndex : 0, false, get().repeat);
          } else {
            set({ shuffle: false, smartShuffle: false });
          }
        }
      },

      toggleSmartShuffle: async () => {
        const reqSeq = ++smartShuffleRequestSeq;
        const { shuffle, smartShuffle, queue, originalQueue, currentTrack } = get();
        const nextSmartShuffle = !smartShuffle;
        
        if (nextSmartShuffle && queue.length > 0 && currentTrack) {
          const remaining = queue.filter(t => t.id !== currentTrack.id);
          const queueIdSet = new Set(queue.map(q => q.id));
          
          let smartRecommendations: Track[] = [];
          try {
            const db = await initDB();
            const localTracks = await db.getAll('tracks');
            if (reqSeq !== smartShuffleRequestSeq) return;

            const filteredLocal = localTracks.filter(t =>
              t.id !== currentTrack.id && !queueIdSet.has(t.id)
            );
            
            const currArtist = (currentTrack.artist || '').toLowerCase().trim();
            const currGenre = (currentTrack.genre || '').toLowerCase().trim();
            
            const related = filteredLocal.filter(t => {
              const art = (t.artist || '').toLowerCase().trim();
              const gen = (t.genre || '').toLowerCase().trim();
              return (currArtist && art === currArtist) || (currGenre && gen === currGenre);
            });
            
            const pool = related.length > 0 ? related : filteredLocal;
            smartRecommendations = shuffleArray(pool).slice(0, 3);
          } catch (e) {
            console.error('[PlayerStore] Smart Shuffle recommendation fetch failed:', e);
          }

          if (reqSeq !== smartShuffleRequestSeq) return;
          const combinedRemaining = [...remaining, ...smartRecommendations];
          const shuffled = smartShuffleArray(combinedRemaining, currentTrack);
          
          set({
            shuffle: false,
            smartShuffle: true,
            originalQueue: (shuffle || smartShuffle) ? originalQueue : [...queue],
            queue: shuffled,
            activeQueueIndex: 0
          });
          prefetchNextQueuedTrack(shuffled, 0, false, get().repeat);
        } else if (!nextSmartShuffle && originalQueue.length > 0 && currentTrack) {
          const restoredIndex = originalQueue.findIndex(t => t.id === currentTrack.id);
          set({
            shuffle: false,
            smartShuffle: false,
            queue: [...originalQueue],
            activeQueueIndex: restoredIndex >= 0 ? restoredIndex : 0,
          });
          prefetchNextQueuedTrack(originalQueue, restoredIndex >= 0 ? restoredIndex : 0, false, get().repeat);
        } else {
          set({ shuffle: false, smartShuffle: nextSmartShuffle });
        }
      },

      setRepeat: (repeat) => set({ repeat }),
      setPlaybackSpeed: (speed) => set({ playbackSpeed: speed }),
      setCrossfadeDuration: (duration) => set({ crossfadeDuration: duration }),
      setEqualizerBands: (bands) => set({ equalizerBands: bands }),
      setVisualizerStyle: (style) => set({ visualizerStyle: style }),
      setSpatialAudioEnabled: (enabled) => set({ spatialAudioEnabled: enabled }),
      setSpatialAudioConfig: (config) => set({ spatialAudioConfig: config }),

      clearQueue: () => {
        const { currentTrack, isPlaying } = get();
        if (currentTrack) {
          // Keep current track playing uninterrupted at index 0, clearing all other items
          set({
            queue: [currentTrack],
            activeQueueIndex: 0,
            originalQueue: [currentTrack],
          });
        } else {
          set({
            queue: [],
            activeQueueIndex: -1,
            originalQueue: [],
            currentTrack: null,
            isPlaying: false
          });
        }
      },

      removeFromQueue: (index) => {
        const { queue, activeQueueIndex } = get();
        if (index < 0 || index >= queue.length) return;

        const newQueue = queue.filter((_, idx) => idx !== index);
        let newActiveIndex = activeQueueIndex;

        if (newQueue.length === 0) {
          set({
            queue: [],
            currentTrack: null,
            activeQueueIndex: -1,
            isPlaying: false
          });
          return;
        }

        if (index === activeQueueIndex) {
          // Removing currently playing track
          newActiveIndex = index >= newQueue.length ? 0 : index;
          set({
            queue: newQueue,
            activeQueueIndex: newActiveIndex,
            currentTrack: newQueue[newActiveIndex]
          });
        } else {
          if (index < activeQueueIndex) {
            newActiveIndex = activeQueueIndex - 1;
          }
          set({
            queue: newQueue,
            activeQueueIndex: newActiveIndex
          });
        }
      },

      reorderQueue: (newQueue) => {
        const { currentTrack } = get();
        let newIndex = -1;
        if (currentTrack) {
          newIndex = newQueue.findIndex(t => t.id === currentTrack.id);
        }
        set({
          queue: newQueue,
          activeQueueIndex: newIndex
        });
      },

      loadFavorites: async () => {
        try {
          const db = await initDB();
          const favs = await db.getAll('favorites');
          const sortedIds = favs.sort((a, b) => b.addedAt - a.addedAt).map(f => f.trackId);
          set({ favorites: sortedIds });
        } catch (err) {
          console.error('Failed to load favorites in playerStore:', err);
        }
      }
    }),
    {
      name: 'singularity-player-settings',
      storage: debouncedPlayerStorage,
      partialize: (state) => ({
        volume: state.volume,
        isMuted: state.isMuted,
        prevVolume: state.prevVolume,
        playbackSpeed: state.playbackSpeed,
        crossfadeDuration: state.crossfadeDuration,
        equalizerBands: state.equalizerBands,
        visualizerStyle: state.visualizerStyle,
        spatialAudioEnabled: state.spatialAudioEnabled,
        spatialAudioConfig: state.spatialAudioConfig,
        streamingQuality: state.streamingQuality,
        autoplay: state.autoplay,
        shuffle: state.shuffle,
        smartShuffle: state.smartShuffle,
        repeat: state.repeat,
      }),
    }
  )
);
