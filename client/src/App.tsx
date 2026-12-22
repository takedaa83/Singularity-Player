import React, { useState, useCallback, lazy, Suspense, useEffect, useRef } from 'react';
import { Routes, Route, useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Sidebar } from './components/layout/Sidebar';
import { TopBar } from './components/layout/TopBar';
import { PlayerBar } from './components/layout/PlayerBar';
import { UploadZone } from './components/upload/UploadZone';
import { QueuePanel } from './components/player/QueuePanel';
import { Equalizer } from './components/player/Equalizer';
import { ToastContainer } from './components/ui/Toast';
import { useAudioEngine, timeStore } from './hooks/useAudioEngine';
import { useAmbientColor } from './hooks/useAmbientColor';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { useTabPresence } from './hooks/useTabPresence';
import { GlobalDropOverlay } from './components/upload/GlobalDropOverlay';
import { KeyboardShortcutsModal } from './components/common/KeyboardShortcutsModal';
import { usePlayerStore } from './stores/playerStore';
import { useLibraryDB } from './hooks/useLibraryDB';
import { X } from 'lucide-react';
import { LoadingSkeleton } from './components/ui/LoadingSkeleton';
import { MobileNav } from './components/layout/MobileNav';
import { PlaybackAnalyticsTracker } from './components/analytics/PlaybackAnalyticsTracker';
import { useSettingsStore } from './stores/settingsStore';
import { api } from './utils/api';
import { initDB } from './lib/db';
import { ErrorBoundary } from './components/ui/ErrorBoundary';

// Lazy-load heavy pages for code splitting
const HomePage = lazy(() => import('./components/home/HomePage').then(m => ({ default: m.HomePage })));
const SearchResults = lazy(() => import('./components/search/SearchResults').then(m => ({ default: m.SearchResults })));
const LibraryView = lazy(() => import('./components/library/LibraryView').then(m => ({ default: m.LibraryView })));
const ArtistsView = lazy(() => import('./components/library/ArtistsView').then(m => ({ default: m.ArtistsView })));
const FavoritesView = lazy(() => import('./components/library/FavoritesView').then(m => ({ default: m.FavoritesView })));
const HistoryView = lazy(() => import('./components/library/HistoryView').then(m => ({ default: m.HistoryView })));
const PlaylistView = lazy(() => import('./components/library/PlaylistView').then(m => ({ default: m.PlaylistView })));
const DownloadManagerPanel = lazy(() => import('./components/downloads/DownloadManagerPanel').then(m => ({ default: m.DownloadManagerPanel })));
const SettingsPage = lazy(() => import('./components/settings/SettingsPage').then(m => ({ default: m.SettingsPage })));
const ListeningInsightsPage = lazy(() => import('./components/analytics/ListeningInsightsPage').then(m => ({ default: m.ListeningInsightsPage })));
const ArtistPage = lazy(() => import('./components/discovery/ArtistPage').then(m => ({ default: m.ArtistPage })));
const AlbumPage = lazy(() => import('./components/discovery/AlbumPage').then(m => ({ default: m.AlbumPage })));
const BatchDownloadsPage = lazy(() => import('./components/downloads/BatchDownloadsPage').then(m => ({ default: m.BatchDownloadsPage })));
const SpotifyImportModal = lazy(() => import('./components/library/SpotifyImportModal').then(m => ({ default: m.SpotifyImportModal })));
const TimeCapsuleView = lazy(() => import('./components/stats/TimeCapsuleView').then(m => ({ default: m.TimeCapsuleView })));

const LyricsPanel = lazy(() => import('./components/player/LyricsPanel').then(m => ({ default: m.LyricsPanel })));
const Visualizer3D = lazy(() => import('./components/visualizer/Visualizer3D').then(m => ({ default: m.Visualizer3D })));
const VibeMatrixModal = lazy(() => import('./components/discovery/VibeMatrixModal').then(m => ({ default: m.VibeMatrixModal })));
const LocalFolderScannerModal = lazy(() => import('./components/library/LocalFolderScannerModal').then(m => ({ default: m.LocalFolderScannerModal })));
const FocusModeModal = lazy(() => import('./components/player/FocusModeModal').then(m => ({ default: m.FocusModeModal })));
const MusicalDnaModal = lazy(() => import('./components/analytics/MusicalDnaModal').then(m => ({ default: m.MusicalDnaModal })));
const MusicQuizModal = lazy(() => import('./components/stats/MusicQuizModal').then(m => ({ default: m.MusicQuizModal })));
const MetadataRepairModal = lazy(() => import('./components/library/MetadataRepairModal').then(m => ({ default: m.MetadataRepairModal })));
const StemSeparatorModal = lazy(() => import('./components/player/StemSeparatorModal').then(m => ({ default: m.StemSeparatorModal })));
const PitchHarmonizerModal = lazy(() => import('./components/player/PitchHarmonizerModal').then(m => ({ default: m.PitchHarmonizerModal })));
const AiMasteringModal = lazy(() => import('./components/player/AiMasteringModal').then(m => ({ default: m.AiMasteringModal })));
const AiSimilarityModal = lazy(() => import('./components/discovery/AiSimilarityModal').then(m => ({ default: m.AiSimilarityModal })));
const AiSongSuggestionsModal = lazy(() => import('./components/discovery/AiSongSuggestionsModal').then(m => ({ default: m.AiSongSuggestionsModal })));
const AiPlaylistStudioModal = lazy(() => import('./components/discovery/AiPlaylistStudioModal').then(m => ({ default: m.AiPlaylistStudioModal })));
const SimilarityGraphModal = lazy(() => import('./components/discovery/SimilarityGraphModal').then(m => ({ default: m.SimilarityGraphModal })));
const CommandPaletteModal = lazy(() => import('./components/common/CommandPaletteModal').then(m => ({ default: m.CommandPaletteModal })));
const ListenTogetherModal = lazy(() => import('./components/social/ListenTogetherModal').then(m => ({ default: m.ListenTogetherModal })));
import { singularityEngine } from './services/singularityEngine';

// Page transition variants - Snappy, fluid transitions
const pageVariants = {
  initial: { opacity: 0, y: 6 },
  animate: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.18,
      ease: [0.22, 1, 0.36, 1],
    },
  },
  exit: {
    opacity: 0,
    y: -4,
    transition: {
      duration: 0.12,
      ease: [0.4, 0, 1, 1],
    },
  },
};

// Helper to calculate lighter/darker accent shades for hover/active states
const adjustHexColor = (hex: string, percent: number) => {
  try {
    const cleanHex = hex.replace('#', '');
    const num = parseInt(cleanHex, 16);
    let r = (num >> 16) + Math.round(2.55 * percent);
    let g = ((num >> 8) & 0x00ff) + Math.round(2.55 * percent);
    let b = (num & 0x0000ff) + Math.round(2.55 * percent);

    r = Math.min(255, Math.max(0, r));
    g = Math.min(255, Math.max(0, g));
    b = Math.min(255, Math.max(0, b));

    return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
  } catch {
    return hex;
  }
};

const PageWrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <motion.div {...pageVariants}>{children}</motion.div>
);

const LazyFallback = () => (
  <div className="p-6"><LoadingSkeleton count={8} /></div>
);

export const App: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const location = useLocation();

  const [showQueue, setShowQueue] = useState(false);
  const [showLyrics, setShowLyrics] = useState(false);
  const [showEqualizer, setShowEqualizer] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [showSpotifyImport, setShowSpotifyImport] = useState(false);
  const [showVibeMatrix, setShowVibeMatrix] = useState(false);
  const [showFolderScanner, setShowFolderScanner] = useState(false);
  const [showFocusMode, setShowFocusMode] = useState(false);
  const [showMusicalDna, setShowMusicalDna] = useState(false);
  const [showMusicQuiz, setShowMusicQuiz] = useState(false);
  const [showMetadataRepair, setShowMetadataRepair] = useState(false);
  const [showStemSeparator, setShowStemSeparator] = useState(false);
  const [showPitchHarmonizer, setShowPitchHarmonizer] = useState(false);
  const [showAiMastering, setShowAiMastering] = useState(false);
  const [showAiSimilarity, setShowAiSimilarity] = useState(false);
  const [showAiSuggestions, setShowAiSuggestions] = useState(false);
  const [showAiPlaylistStudio, setShowAiPlaylistStudio] = useState(false);
  const [showSimilarityGraph, setShowSimilarityGraph] = useState(false);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [showListenTogether, setShowListenTogether] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  // Multi-select state for library
  const [isMultiSelectMode, setIsMultiSelectMode] = useState(false);
  const [selectedTrackIds, setSelectedTrackIds] = useState<Set<string>>(new Set());

  // Synchronize theme, accent color, and compact mode with HTML document element classes and variables
  const theme = useSettingsStore((s) => s.settings.theme);
  const accentColor = useSettingsStore((s) => s.settings.accentColor);
  const compactMode = useSettingsStore((s) => s.settings.compactMode);
  const lowPowerMode = useSettingsStore((s) => s.settings.lowPowerMode);

  useEffect(() => {
    const root = document.documentElement;
    
    // 1. Sync theme class
    if (theme === 'light') {
      root.classList.add('light');
      root.classList.remove('dark');
    } else {
      root.classList.add('dark');
      root.classList.remove('light');
    }

    // 2. Sync compact mode class
    if (compactMode) {
      root.classList.add('compact');
    } else {
      root.classList.remove('compact');
    }

    // 3. Sync low power mode class (with battery listeners & cleanup)
    let cancelled = false;
    let batteryObj: any = null;
    const updateFromBattery = () => {
      if (cancelled || !batteryObj) return;
      if (!batteryObj.charging && batteryObj.level < 0.2) {
        root.classList.add('low-power');
      } else {
        root.classList.remove('low-power');
      }
    };
    const applyLowPower = async () => {
      if (lowPowerMode === 'on') {
        root.classList.add('low-power');
      } else if (lowPowerMode === 'off') {
        root.classList.remove('low-power');
      } else if ('getBattery' in navigator) {
        try {
          batteryObj = await (navigator as any).getBattery();
          if (cancelled) return;
          updateFromBattery();
          batteryObj.addEventListener?.('chargingchange', updateFromBattery);
          batteryObj.addEventListener?.('levelchange', updateFromBattery);
        } catch {
          if (!cancelled) root.classList.remove('low-power');
        }
      } else {
        root.classList.remove('low-power');
      }
    };
    applyLowPower();

    // 4. Sync dynamic accent properties
    root.style.setProperty('--primary-color', accentColor);
    root.style.setProperty('--primary-light-color', adjustHexColor(accentColor, 15));
    root.style.setProperty('--primary-dark-color', adjustHexColor(accentColor, -15));
    try {
      const cleanHex = accentColor.replace('#', '');
      const num = parseInt(cleanHex, 16);
      const r = (num >> 16) & 255;
      const g = (num >> 8) & 255;
      const b = num & 255;
      root.style.setProperty('--primary-rgb', `${r}, ${g}, ${b}`);
    } catch {}

    return () => {
      cancelled = true;
      if (batteryObj) {
        batteryObj.removeEventListener?.('chargingchange', updateFromBattery);
        batteryObj.removeEventListener?.('levelchange', updateFromBattery);
      }
    };
  }, [theme, accentColor, compactMode, lowPowerMode]);

  // Boot SingularityEngine once on mount
  useEffect(() => {
    singularityEngine.initialize();
  }, []);

  // Audio engine (no longer returns currentTime/duration — uses external store)
  const { seek, getAnalyser } = useAudioEngine();

  // Ambient color engine — extracts dominant colors from album art for dynamic backgrounds
  useAmbientColor();
  useTabPresence();
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const { addHistoryEntry, toggleFavorite } = useLibraryDB();

  // Keyboard shortcuts — power-user bindings
  const shortcutActions = React.useMemo(() => ({
    onOpenCommandPalette: () => setShowCommandPalette(true),
    onToggleLyrics: () => setShowLyrics((v) => !v),
    onToggleQueue: () => setShowQueue((v) => !v),
    onToggleEqualizer: () => setShowEqualizer((v) => !v),
    onToggleFavorite: () => {
      const track = usePlayerStore.getState().currentTrack;
      if (track) toggleFavorite(track.id).catch(() => {});
    },
    onToggleShortcuts: () => setShowShortcuts((v) => !v),
  }), [toggleFavorite]);
  useKeyboardShortcuts(seek, shortcutActions);

  // Escape key closes transient drawers/modals
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showEqualizer) setShowEqualizer(false);
      else if (showShortcuts) setShowShortcuts(false);
      else if (mobileSidebarOpen) setMobileSidebarOpen(false);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [showEqualizer, showShortcuts, mobileSidebarOpen]);

  // Gentle Exponential Decibel Fade-Out Sleep Timer Engine
  const sleepTimerEndTimestamp = usePlayerStore((s) => s.sleepTimerEndTimestamp);
  const setPlaying = usePlayerStore((s) => s.setPlaying);
  const setSleepTimer = usePlayerStore((s) => s.setSleepTimer);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const initialVolumeRef = useRef<number | null>(null);

  useEffect(() => {
    if (!sleepTimerEndTimestamp) {
      if (initialVolumeRef.current !== null) {
        setVolume(initialVolumeRef.current);
        initialVolumeRef.current = null;
      }
      return;
    }

    if (initialVolumeRef.current === null) {
      initialVolumeRef.current = usePlayerStore.getState().volume;
    }

    const interval = setInterval(() => {
      const now = Date.now();
      const remainingMs = sleepTimerEndTimestamp - now;

      if (remainingMs <= 0) {
        setPlaying(false);
        if (initialVolumeRef.current !== null) {
          setVolume(initialVolumeRef.current);
          initialVolumeRef.current = null;
        }
        setSleepTimer(null);
      } else if (remainingMs <= 20000 && initialVolumeRef.current !== null) {
        // Smooth exponential decibel fade-out during final 20 seconds
        const ratio = Math.max(0, remainingMs / 20000);
        const fadedVolume = initialVolumeRef.current * Math.pow(ratio, 1.5);
        setVolume(Math.max(0.01, fadedVolume));
      }
    }, 500);

    return () => clearInterval(interval);
  }, [sleepTimerEndTimestamp, setPlaying, setSleepTimer, setVolume]);

  // ─── Electron Desktop IPC Synchronization ────────────────────────────
  const isPlaying = usePlayerStore((s) => s.isPlaying);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.electronAPI) return;

    // 1. Listen for hardware/global media keys & tray control events
    const unsubscribeMedia = window.electronAPI.onMediaControl((action) => {
      const state = usePlayerStore.getState();
      switch (action) {
        case 'play-pause':
          state.setPlaying(!state.isPlaying);
          break;
        case 'next':
          state.nextTrack();
          break;
        case 'previous':
          state.prevTrack();
          break;
        case 'toggle-miniplayer':
          window.electronAPI?.toggleMiniPlayer();
          break;
      }
    });

    return unsubscribeMedia;
  }, []);

  // 2. Broadcast playback changes to Electron (Taskbar, Tray, Discord RPC, OBS)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.electronAPI) return;

    const dur = currentTrack?.duration || timeStore.getDuration() || 0;
    const curTime = timeStore.getCurrentTime() || 0;

    window.electronAPI.sendPlayerState({
      title: currentTrack?.title || '',
      artist: currentTrack?.artist || '',
      album: currentTrack?.album || '',
      coverUrl: currentTrack?.coverArtUrl || currentTrack?.coverUrl || null,
      isPlaying,
      progress: curTime,
      duration: dur
    });
  }, [currentTrack, isPlaying]);



  // Playback session analytics tracking
  // handled via <PlaybackAnalyticsTracker /> in render

  // Load favorites and synchronize settings store into player store on mount
  useEffect(() => {
    usePlayerStore.getState().loadFavorites().catch(console.error);

    const playerState = usePlayerStore.getState();
    const settingsState = useSettingsStore.getState().settings;

    // Sync settings values into the player store
    playerState.setVolume(settingsState.volume);
    usePlayerStore.setState({ shuffle: settingsState.shuffle });
    playerState.setRepeat(settingsState.repeat);
    playerState.setCrossfadeDuration(settingsState.crossfadeDuration);
    playerState.setPlaybackSpeed(settingsState.playbackSpeed);
    playerState.setEqualizerBands(settingsState.eqBands);
    playerState.setSpatialAudioEnabled(settingsState.spatialAudioEnabled);
    playerState.setSpatialAudioConfig(settingsState.spatialAudioConfig);
  }, []);

  // History tracking
  const lastRecordedTrackRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (currentTrack && currentTrack.id !== lastRecordedTrackRef.current) {
      lastRecordedTrackRef.current = currentTrack.id;
      addHistoryEntry(currentTrack.id).catch(() => {});
    }
  }, [currentTrack, addHistoryEntry]);

  // ─── Auto-Sync Engine ─────────────────────────────────────────────────
  const autoSync = useSettingsStore((s) => s.settings.autoSync);

  const performPushSync = useCallback(async (isUnload = false) => {
    try {
      const db = await initDB();
      const [tracks, playlists, favorites, history, playSessions, searchHistory, settings] = await Promise.all([
        db.getAll('tracks'),
        db.getAll('playlists'),
        db.getAll('favorites'),
        db.getAll('history'),
        db.getAll('playSessions'),
        db.getAll('searchHistory'),
        db.getAll('settings'),
      ]);
      const exportData = {
        tracks,
        playlists,
        favorites,
        history,
        playSessions,
        searchHistory,
        settings,
        settingsStore: useSettingsStore.getState().settings,
        version: import.meta.env.VITE_APP_VERSION || '3.0.0',
        exportedAt: Date.now(),
      };
      if (isUnload) {
        const payload = JSON.stringify(exportData);
        if (payload.length <= 60 * 1024 && typeof fetch !== 'undefined') {
          fetch(`${api.baseUrl}/api/sync/push`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payload,
            keepalive: true,
          }).catch(() => {});
        }
        return;
      }
      const pushResult = await api.pushSync(exportData);
      useSettingsStore.getState().updateSetting('lastSyncTimestamp', pushResult.syncedAt);
      console.log('[AutoSync] Background push completed at:', new Date(pushResult.syncedAt).toLocaleTimeString());
    } catch (err) {
      console.error('[AutoSync] Background push failed:', err);
    }
  }, []);

  useEffect(() => {
    if (!autoSync) return;

    let cancelled = false;

    const runStartupSync = async () => {
      try {
        const status = await api.getSyncStatus();
        if (cancelled) return;
        if (status.exists && status.syncedAt) {
          const localLastSync = useSettingsStore.getState().settings.lastSyncTimestamp || 0;
          
          if (status.syncedAt > localLastSync) {
            const data = await api.pullSync();
            if (cancelled) return;
            if (data && typeof data === 'object') {
              const db = await initDB();
              const stores = ['tracks', 'playlists', 'favorites', 'history', 'playSessions', 'searchHistory', 'settings'] as const;
              
              // Single atomic readwrite transaction: if any put fails, clear is rolled back
              const tx = db.transaction(stores, 'readwrite');
              for (const storeName of stores) {
                await tx.objectStore(storeName).clear();
              }
              if (Array.isArray(data.tracks)) {
                const store = tx.objectStore('tracks');
                for (const track of data.tracks) await store.put(track);
              }
              if (Array.isArray(data.playlists)) {
                const store = tx.objectStore('playlists');
                for (const playlist of data.playlists) await store.put(playlist);
              }
              if (Array.isArray(data.favorites)) {
                const store = tx.objectStore('favorites');
                for (const trackId of data.favorites) await store.put(trackId);
              }
              if (Array.isArray(data.history)) {
                const store = tx.objectStore('history');
                for (const item of data.history) await store.put(item);
              }
              if (Array.isArray(data.playSessions)) {
                const store = tx.objectStore('playSessions');
                for (const session of data.playSessions) await store.put(session);
              }
              if (Array.isArray(data.searchHistory)) {
                const store = tx.objectStore('searchHistory');
                for (const query of data.searchHistory) await store.put(query);
              }
              if (Array.isArray(data.settings)) {
                const store = tx.objectStore('settings');
                for (const set of data.settings) await store.put(set);
              }
              await tx.done;

              if (data.settingsStore) {
                const store = useSettingsStore.getState();
                Object.entries(data.settingsStore).forEach(([key, val]) => {
                  if (key !== 'autoSync' && key !== 'lastSyncTimestamp') {
                    store.updateSetting(key as any, val);
                  }
                });
              }

              useSettingsStore.getState().updateSetting('lastSyncTimestamp', status.syncedAt);
              usePlayerStore.getState().loadFavorites().catch(console.error);
              setRefreshTrigger((prev) => prev + 1);
              console.log('[AutoSync] Pulled library updates from server on startup');
            }
          } else if (localLastSync > status.syncedAt) {
            await performPushSync();
          }
        } else {
          await performPushSync();
        }
      } catch (err) {
        console.error('[AutoSync] Startup sync check failed:', err);
      }
    };

    runStartupSync();

    const intervalId = setInterval(() => {
      performPushSync();
    }, 3 * 60 * 1000);

    const handlePageHide = () => {
      performPushSync(true);
    };
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [autoSync, performPushSync]);

  const triggerRefresh = useCallback(() => {
    setRefreshTrigger((prev) => prev + 1);
  }, []);

  const handleSearchSubmit = useCallback((query: string) => {
    if (query) {
      navigate(`/search?q=${encodeURIComponent(query)}`);
    } else {
      navigate('/');
    }
    setMobileSidebarOpen(false);
  }, [navigate]);

  const handleNavigate = useCallback((view: string) => {
    const routes: Record<string, string> = {
      home: '/',
      search: '/search',
      library: '/library',
      artists: '/artists',
      favorites: '/favorites',
      history: '/history',
      downloads: '/downloads',
      settings: '/settings',
      insights: '/insights',
      capsule: '/capsule',
      'batch-download': '/batch-download',
    };
    navigate(routes[view] || '/');
    setMobileSidebarOpen(false);
  }, [navigate]);

  const handlePlaylistNavigate = useCallback((id: string | null) => {
    if (id) {
      navigate(`/playlist/${id}`);
    }
    setMobileSidebarOpen(false);
  }, [navigate]);

  const searchQuery = searchParams.get('q') || '';
  const playlistMatch = location.pathname.match(/\/playlist\/([^/]+)/);
  const selectedPlaylistId = playlistMatch ? playlistMatch[1] : null;

  return (
    <ErrorBoundary>
      <div className="w-screen h-screen flex flex-col bg-bg-primary overflow-hidden font-sans relative">
      <PlaybackAnalyticsTracker />
      {/* Main Layout Container */}
      <div className="flex-1 flex overflow-hidden relative z-10">

        {/* Mobile Sidebar Overlay */}
        <AnimatePresence>
          {mobileSidebarOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 bg-black/60 backdrop-blur-sm z-40 lg:hidden"
              onClick={() => setMobileSidebarOpen(false)}
            />
          )}
        </AnimatePresence>

        {/* Sidebar Nav */}
        <div className={`
          fixed lg:relative inset-y-0 left-0 z-50 lg:z-20
          transform transition-transform duration-300 ease-out
          ${mobileSidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
        `}>
          <Sidebar
            activeView={location.pathname}
            setActiveView={handleNavigate}
            selectedPlaylistId={selectedPlaylistId}
            setSelectedPlaylistId={handlePlaylistNavigate}
            showEqualizer={showEqualizer}
            setShowEqualizer={setShowEqualizer}
            refreshTrigger={refreshTrigger}
            triggerRefresh={triggerRefresh}
            onUploadClick={() => {
              setShowUpload(true);
              setMobileSidebarOpen(false);
            }}
            onOpenSpotifyImport={() => {
              setShowSpotifyImport(true);
              setMobileSidebarOpen(false);
            }}
            onOpenFocusMode={() => {
              setShowFocusMode(true);
              setMobileSidebarOpen(false);
            }}
            onOpenMusicalDna={() => {
              setShowMusicalDna(true);
              setMobileSidebarOpen(false);
            }}
            onOpenMusicQuiz={() => {
              setShowMusicQuiz(true);
              setMobileSidebarOpen(false);
            }}
            onOpenMetadataRepair={() => {
              setShowMetadataRepair(true);
              setMobileSidebarOpen(false);
            }}
            onOpenStemSeparator={() => {
              setShowStemSeparator(true);
              setMobileSidebarOpen(false);
            }}
            onOpenPitchHarmonizer={() => {
              setShowPitchHarmonizer(true);
              setMobileSidebarOpen(false);
            }}
            onOpenAiMastering={() => {
              setShowAiMastering(true);
              setMobileSidebarOpen(false);
            }}
            onOpenAiSimilarity={() => {
              setShowAiSimilarity(true);
              setMobileSidebarOpen(false);
            }}
            onOpenAiPlaylistStudio={() => {
              setShowAiPlaylistStudio(true);
              setMobileSidebarOpen(false);
            }}
            onOpenListenTogether={() => {
              setShowListenTogether(true);
              setMobileSidebarOpen(false);
            }}
          />
        </div>

        {/* Central Dashboard Panel */}
        <main className="flex-1 flex flex-col overflow-hidden bg-bg-primary relative">
          {/* Dynamic Living Aura Lighting Engine (lightweight radial gradients, no giant CSS blurs) */}
          <div className="absolute inset-0 pointer-events-none overflow-hidden z-0 select-none">
            <div
              className="absolute -top-[20%] -left-[15%] w-[60vw] h-[60vw] rounded-full opacity-45"
              style={{
                background: 'radial-gradient(circle, var(--ambient-primary, rgba(250,45,85,0.16)) 0%, transparent 65%)',
              }}
            />
            <div
              className="absolute top-[25%] -right-[20%] w-[55vw] h-[55vw] rounded-full opacity-35"
              style={{
                background: 'radial-gradient(circle, var(--ambient-secondary, rgba(139,92,246,0.14)) 0%, transparent 65%)',
              }}
            />
          </div>

          <TopBar
            onSearch={handleSearchSubmit}
            searchQuery={searchQuery}
            onUploadClick={() => setShowUpload(true)}
            onMenuClick={() => setMobileSidebarOpen(!mobileSidebarOpen)}
            onOpenSpotifyImport={() => setShowSpotifyImport(true)}
            onOpenCommandPalette={() => setShowCommandPalette(true)}
          />

          <div className="flex-1 overflow-y-auto overscroll-x-none overscroll-y-contain px-4 sm:px-6 lg:px-8 py-6 pb-44 sm:pb-32 relative z-10">
            <Suspense fallback={<LazyFallback />}>
              <AnimatePresence mode="wait">
                <Routes location={location} key={location.pathname}>
                  <Route path="/" element={
                    <PageWrapper>
                      <HomePage
                        onNavigate={handleNavigate}
                        onSearchFocus={() => navigate('/search')}
                        onUploadClick={() => setShowUpload(true)}
                        onShowEqualizer={() => setShowEqualizer(true)}
                        onSearch={handleSearchSubmit}
                        onOpenSpotifyImport={() => setShowSpotifyImport(true)}
                      />
                    </PageWrapper>
                  } />
                  <Route path="/search" element={
                    <PageWrapper>
                      <SearchResults query={searchQuery} refreshTrigger={triggerRefresh} />
                    </PageWrapper>
                  } />
                  <Route path="/library" element={
                    <PageWrapper>
                      <LibraryView
                        refreshTrigger={refreshTrigger}
                        triggerRefresh={triggerRefresh}
                        isMultiSelectMode={isMultiSelectMode}
                        setIsMultiSelectMode={setIsMultiSelectMode}
                        selectedTrackIds={selectedTrackIds}
                        setSelectedTrackIds={setSelectedTrackIds}
                        onOpenSpotifyImport={() => setShowSpotifyImport(true)}
                      />
                    </PageWrapper>
                  } />
                  <Route path="/artists" element={
                    <PageWrapper>
                      <ArtistsView refreshTrigger={refreshTrigger} triggerRefresh={triggerRefresh} />
                    </PageWrapper>
                  } />
                  <Route path="/favorites" element={
                    <PageWrapper>
                      <FavoritesView refreshTrigger={refreshTrigger} triggerRefresh={triggerRefresh} />
                    </PageWrapper>
                  } />
                  <Route path="/history" element={
                    <PageWrapper>
                      <HistoryView refreshTrigger={refreshTrigger} triggerRefresh={triggerRefresh} />
                    </PageWrapper>
                  } />
                  <Route path="/playlist/:id" element={
                    <PageWrapper>
                      <PlaylistView
                        refreshTrigger={refreshTrigger}
                        triggerRefresh={triggerRefresh}
                      />
                    </PageWrapper>
                  } />
                  <Route path="/downloads" element={
                    <PageWrapper><DownloadManagerPanel /></PageWrapper>
                  } />
                  <Route path="/batch-download" element={
                    <PageWrapper><BatchDownloadsPage /></PageWrapper>
                  } />
                  <Route path="/settings" element={
                    <PageWrapper><SettingsPage /></PageWrapper>
                  } />
                  <Route path="/insights" element={
                    <PageWrapper><ListeningInsightsPage /></PageWrapper>
                  } />
                  <Route path="/capsule" element={
                    <PageWrapper><TimeCapsuleView /></PageWrapper>
                  } />
                  <Route path="/artist/:name" element={
                    <PageWrapper><ArtistPage /></PageWrapper>
                  } />
                  <Route path="/album/:name" element={
                    <PageWrapper><AlbumPage /></PageWrapper>
                  } />
                  {/* Fallback to home */}
                  <Route path="*" element={
                    <PageWrapper>
                      <HomePage
                        onNavigate={handleNavigate}
                        onSearchFocus={() => navigate('/search')}
                        onUploadClick={() => setShowUpload(true)}
                        onShowEqualizer={() => setShowEqualizer(true)}
                        onSearch={handleSearchSubmit}
                        onOpenSpotifyImport={() => setShowSpotifyImport(true)}
                      />
                    </PageWrapper>
                  } />
                </Routes>
              </AnimatePresence>
            </Suspense>
          </div>
        </main>

        {/* Equalizer Overlay */}
        <AnimatePresence>
          {showEqualizer && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4"
              onClick={() => setShowEqualizer(false)}
            >
              <motion.div
                initial={{ scale: 0.96, opacity: 0, y: 12 }}
                animate={{ scale: 1, opacity: 1, y: 0 }}
                exit={{ scale: 0.96, opacity: 0, y: 12 }}
                transition={{ duration: 0.44, ease: [0.16, 1, 0.3, 1] }}
                onClick={(e) => e.stopPropagation()}
                className="relative"
              >
                <Equalizer />
                <button
                  onClick={() => setShowEqualizer(false)}
                  className="absolute top-4 right-4 p-1.5 rounded-lg hover:bg-white/10 text-neutral-400 hover:text-white transition-colors"
                  aria-label="Close equalizer"
                >
                  <X className="w-4 h-4" />
                </button>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Right side slide-out drawers */}
        <AnimatePresence>
          {showQueue && <QueuePanel onClose={() => setShowQueue(false)} triggerRefresh={triggerRefresh} />}
        </AnimatePresence>
        <AnimatePresence>
          {showLyrics && (
            <Suspense fallback={null}>
              <LyricsPanel onClose={() => setShowLyrics(false)} />
            </Suspense>
          )}
        </AnimatePresence>
      </div>

      {/* Upload Dialog */}
      <AnimatePresence>
        {showUpload && (
          <UploadZone
            onClose={() => setShowUpload(false)}
            triggerRefresh={triggerRefresh}
          />
        )}
      </AnimatePresence>

      {/* Spotify Import Modal */}
      <AnimatePresence>
        {showSpotifyImport && (
          <SpotifyImportModal
            isOpen={showSpotifyImport}
            onClose={() => setShowSpotifyImport(false)}
            onSuccess={triggerRefresh}
          />
        )}
      </AnimatePresence>

      {/* Lazy-loaded Modals & Visualizer */}
      <Suspense fallback={null}>
        <Visualizer3D />

        {showVibeMatrix && (
          <VibeMatrixModal
            isOpen={showVibeMatrix}
            onClose={() => setShowVibeMatrix(false)}
          />
        )}

        {showFolderScanner && (
          <LocalFolderScannerModal
            isOpen={showFolderScanner}
            onClose={() => setShowFolderScanner(false)}
            onScanComplete={triggerRefresh}
          />
        )}

        {showFocusMode && <FocusModeModal onClose={() => setShowFocusMode(false)} />}

        {showMusicalDna && <MusicalDnaModal onClose={() => setShowMusicalDna(false)} />}

        {showMusicQuiz && <MusicQuizModal onClose={() => setShowMusicQuiz(false)} />}

        {showMetadataRepair && <MetadataRepairModal onClose={() => setShowMetadataRepair(false)} />}

        {showStemSeparator && <StemSeparatorModal onClose={() => setShowStemSeparator(false)} />}

        {showPitchHarmonizer && <PitchHarmonizerModal onClose={() => setShowPitchHarmonizer(false)} />}

        {showAiMastering && <AiMasteringModal onClose={() => setShowAiMastering(false)} />}

        {showAiSimilarity && <AiSimilarityModal onClose={() => setShowAiSimilarity(false)} />}

        {showAiSuggestions && <AiSongSuggestionsModal onClose={() => setShowAiSuggestions(false)} />}

        {showAiPlaylistStudio && (
          <AiPlaylistStudioModal
            onClose={() => setShowAiPlaylistStudio(false)}
            onPlaylistSaved={() => setRefreshTrigger((prev) => prev + 1)}
            onOpenSimilarityGraph={() => setShowSimilarityGraph(true)}
          />
        )}

        {showSimilarityGraph && <SimilarityGraphModal onClose={() => setShowSimilarityGraph(false)} />}

        {showCommandPalette && (
          <CommandPaletteModal
            onClose={() => setShowCommandPalette(false)}
            onOpenStemSeparator={() => setShowStemSeparator(true)}
            onOpenPitchHarmonizer={() => setShowPitchHarmonizer(true)}
            onOpenAiMastering={() => setShowAiMastering(true)}
            onOpenFocusMode={() => setShowFocusMode(true)}
            onOpenMusicalDna={() => setShowMusicalDna(true)}
            onOpenAiSuggestions={() => setShowAiSuggestions(true)}
            onOpenAiPlaylistStudio={() => setShowAiPlaylistStudio(true)}
            onOpenEqualizer={() => setShowEqualizer(true)}
            onOpenShortcuts={() => setShowShortcuts(true)}
          />
        )}

        {showListenTogether && (
          <ListenTogetherModal
            isOpen={showListenTogether}
            onClose={() => setShowListenTogether(false)}
          />
        )}
      </Suspense>

      {/* Global Drag-and-Drop Upload & Playlist Import */}
      <GlobalDropOverlay onImported={triggerRefresh} />

      {/* Keyboard Shortcuts Guide */}
      <AnimatePresence>
        {showShortcuts && <KeyboardShortcutsModal onClose={() => setShowShortcuts(false)} />}
      </AnimatePresence>

      {/* Toast Notifications */}
      <ToastContainer />

      {/* Mobile Navigation Bottom Tabs */}
      <MobileNav />

      {/* Player Bar — no longer passes currentTime/duration */}
      <PlayerBar
        seek={seek}
        showQueue={showQueue}
        setShowQueue={setShowQueue}
        showLyrics={showLyrics}
        setShowLyrics={setShowLyrics}
        showEqualizer={showEqualizer}
        setShowEqualizer={setShowEqualizer}
      />
      </div>
    </ErrorBoundary>
  );
};
export default App;
