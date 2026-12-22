/**
 * Raycast / Linear-Style Command Palette Modal
 * Fast, keyboard-first command launcher with live search across
 * tracks, playlists, artists, routes, AI studio tools, audio FX, and theme toggles.
 */

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search, Play, Mic, Sparkles, Sliders, Moon, Sun, Flame, Radio, Music,
  CornerDownLeft, Headphones, Tv, Trash2, ListMusic, User, Compass, Clock,
  Heart, Settings, Download, BarChart3, Keyboard, FolderHeart
} from 'lucide-react';
import { usePlayerStore } from '../../stores/playerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useLibraryDB } from '../../hooks/useLibraryDB';
import { togglePictureInPictureMiniPlayer } from '../../utils/miniPlayerPiP';
import { Track, Playlist } from '../../types';

interface CommandPaletteModalProps {
  onClose: () => void;
  onOpenStemSeparator: () => void;
  onOpenPitchHarmonizer: () => void;
  onOpenAiMastering: () => void;
  onOpenFocusMode: () => void;
  onOpenMusicalDna: () => void;
  onOpenAiSuggestions: () => void;
  onOpenAiPlaylistStudio: () => void;
  onOpenEqualizer?: () => void;
  onOpenShortcuts?: () => void;
}

interface CommandItem {
  id: string;
  title: string;
  subtitle?: string;
  category: 'Tracks' | 'Playlists' | 'Artists' | 'Navigation' | 'Actions' | 'AI Studio' | 'Audio FX';
  icon: React.ReactNode;
  action: () => void;
  shortcut?: string;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  onClose,
  onOpenStemSeparator,
  onOpenPitchHarmonizer,
  onOpenAiMastering,
  onOpenFocusMode,
  onOpenMusicalDna,
  onOpenAiSuggestions,
  onOpenAiPlaylistStudio,
  onOpenEqualizer,
  onOpenShortcuts,
}) => {
  const navigate = useNavigate();
  const { getAllTracks, getAllPlaylists } = useLibraryDB();

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [libraryTracks, setLibraryTracks] = useState<Track[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const playTrack = usePlayerStore((s) => s.playTrack);
  const setPlaying = usePlayerStore((s) => s.setPlaying);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const setSleepTimer = usePlayerStore((s) => s.setSleepTimer);
  const spatialAudioEnabled = usePlayerStore((s) => s.spatialAudioEnabled);
  const setSpatialAudioEnabled = usePlayerStore((s) => s.setSpatialAudioEnabled);
  const smartShuffle = usePlayerStore((s) => s.smartShuffle || false);
  const toggleSmartShuffle = usePlayerStore((s) => s.toggleSmartShuffle);
  const clearQueue = usePlayerStore((s) => s.clearQueue);
  const clearAbLoop = usePlayerStore((s) => s.clearAbLoop);
  const theme = useSettingsStore((s) => s.settings.theme);
  const updateSetting = useSettingsStore((s) => s.updateSetting);

  useEffect(() => {
    inputRef.current?.focus();
    let cancelled = false;
    Promise.all([getAllTracks().catch(() => []), getAllPlaylists().catch(() => [])]).then(([t, p]) => {
      if (cancelled) return;
      setLibraryTracks(t);
      setPlaylists(p);
    });
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onGlobalKey);
    };
  }, [onClose, getAllTracks, getAllPlaylists]);

  const staticCommands: CommandItem[] = useMemo(() => [
    {
      id: 'toggle-play',
      title: isPlaying ? 'Pause Playback' : 'Play Audio',
      category: 'Actions',
      icon: <Play className="w-4 h-4 text-[var(--primary)]" />,
      action: () => { setPlaying(!isPlaying); onClose(); },
      shortcut: 'Space',
    },
    {
      id: 'next-track',
      title: 'Skip to Next Track',
      category: 'Actions',
      icon: <Flame className="w-4 h-4 text-[var(--primary)]" />,
      action: () => { nextTrack(true); onClose(); },
      shortcut: 'N',
    },
    {
      id: 'prev-track',
      title: 'Previous Track',
      category: 'Actions',
      icon: <Flame className="w-4 h-4 text-[var(--primary)] rotate-180" />,
      action: () => { prevTrack(); onClose(); },
      shortcut: 'P',
    },
    {
      id: 'toggle-mute',
      title: 'Toggle Mute',
      category: 'Actions',
      icon: <Sliders className="w-4 h-4 text-[var(--primary)]" />,
      action: () => { toggleMute(); onClose(); },
      shortcut: 'M',
    },
    {
      id: 'open-equalizer',
      title: 'Equalizer & AutoEQ Headphone Profiles',
      category: 'Audio FX',
      icon: <Sliders className="w-4 h-4 text-emerald-400" />,
      action: () => { onOpenEqualizer?.(); onClose(); },
      shortcut: 'E',
    },
    {
      id: 'toggle-spatial',
      title: `${spatialAudioEnabled ? 'Disable' : 'Enable'} Spatial HRTF Audio`,
      category: 'Audio FX',
      icon: <Headphones className="w-4 h-4 text-indigo-400" />,
      action: () => { setSpatialAudioEnabled(!spatialAudioEnabled); onClose(); },
    },
    {
      id: 'clear-ab-loop',
      title: 'Clear A-B Section Loop',
      category: 'Audio FX',
      icon: <Radio className="w-4 h-4 text-sky-400" />,
      action: () => { clearAbLoop(); onClose(); },
    },
    {
      id: 'sleep-15',
      title: 'Sleep Timer: 15 minutes',
      category: 'Actions',
      icon: <Moon className="w-4 h-4 text-slate-300" />,
      action: () => { setSleepTimer(15); onClose(); },
    },
    {
      id: 'sleep-30',
      title: 'Sleep Timer: 30 minutes',
      category: 'Actions',
      icon: <Moon className="w-4 h-4 text-slate-300" />,
      action: () => { setSleepTimer(30); onClose(); },
    },
    {
      id: 'sleep-cancel',
      title: 'Cancel Sleep Timer',
      category: 'Actions',
      icon: <Moon className="w-4 h-4 text-neutral-500" />,
      action: () => { setSleepTimer(null); onClose(); },
    },
    {
      id: 'toggle-pip',
      title: 'Toggle Picture-in-Picture Mini Player',
      category: 'Actions',
      icon: <Tv className="w-4 h-4 text-cyan-400" />,
      action: () => { togglePictureInPictureMiniPlayer(usePlayerStore.getState().currentTrack, isPlaying); onClose(); },
    },
    {
      id: 'toggle-smart-shuffle',
      title: `${smartShuffle ? 'Disable' : 'Enable'} Smart Artist Shuffle`,
      category: 'Actions',
      icon: <Sparkles className="w-4 h-4 text-[var(--primary)]" />,
      action: () => { toggleSmartShuffle(); onClose(); },
    },
    {
      id: 'clear-queue',
      title: 'Clear Playback Queue',
      category: 'Actions',
      icon: <Trash2 className="w-4 h-4 text-red-400" />,
      action: () => { clearQueue(); onClose(); },
    },
    {
      id: 'toggle-theme',
      title: `Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Mode`,
      category: 'Actions',
      icon: theme === 'dark' ? <Sun className="w-4 h-4 text-amber-300" /> : <Moon className="w-4 h-4 text-indigo-400" />,
      action: () => { updateSetting('theme', theme === 'dark' ? 'light' : 'dark'); onClose(); },
    },
    {
      id: 'shortcuts-help',
      title: 'Keyboard Shortcuts Guide',
      category: 'Actions',
      icon: <Keyboard className="w-4 h-4 text-slate-300" />,
      action: () => { onOpenShortcuts?.(); onClose(); },
      shortcut: '?',
    },
    // Navigation
    { id: 'nav-home', title: 'Go to Home', category: 'Navigation', icon: <Compass className="w-4 h-4 text-slate-300" />, action: () => { navigate('/'); onClose(); } },
    { id: 'nav-search', title: 'Go to Search & Discover', category: 'Navigation', icon: <Search className="w-4 h-4 text-slate-300" />, action: () => { navigate('/search'); onClose(); } },
    { id: 'nav-library', title: 'Go to Library', category: 'Navigation', icon: <FolderHeart className="w-4 h-4 text-slate-300" />, action: () => { navigate('/library'); onClose(); } },
    { id: 'nav-favorites', title: 'Go to Favorites', category: 'Navigation', icon: <Heart className="w-4 h-4 text-[var(--primary)]" />, action: () => { navigate('/favorites'); onClose(); } },
    { id: 'nav-history', title: 'Go to Listening History', category: 'Navigation', icon: <Clock className="w-4 h-4 text-slate-300" />, action: () => { navigate('/history'); onClose(); } },
    { id: 'nav-insights', title: 'Go to Listening Insights', category: 'Navigation', icon: <BarChart3 className="w-4 h-4 text-emerald-400" />, action: () => { navigate('/insights'); onClose(); } },
    { id: 'nav-capsule', title: 'Go to Time Capsule', category: 'Navigation', icon: <Sparkles className="w-4 h-4 text-[var(--primary)]" />, action: () => { navigate('/capsule'); onClose(); } },
    { id: 'nav-downloads', title: 'Go to Downloads', category: 'Navigation', icon: <Download className="w-4 h-4 text-slate-300" />, action: () => { navigate('/downloads'); onClose(); } },
    { id: 'nav-settings', title: 'Go to Settings', category: 'Navigation', icon: <Settings className="w-4 h-4 text-slate-300" />, action: () => { navigate('/settings'); onClose(); } },
    // AI Studio
    { id: 'ai-stems', title: 'AI Stem Separator (Vocals, Drums, Bass)', category: 'AI Studio', icon: <Sparkles className="w-4 h-4 text-cyan-400" />, action: () => { onOpenStemSeparator(); onClose(); } },
    { id: 'ai-autotune', title: 'AI Pitch Harmonizer & Auto-Tune', category: 'AI Studio', icon: <Mic className="w-4 h-4 text-pink-400" />, action: () => { onOpenPitchHarmonizer(); onClose(); } },
    { id: 'ai-mastering', title: 'AI Smart Auto-Mastering EQ Curves', category: 'AI Studio', icon: <Sliders className="w-4 h-4 text-indigo-400" />, action: () => { onOpenAiMastering(); onClose(); } },
    { id: 'ai-suggestions', title: 'AI Song Suggestions', category: 'AI Studio', icon: <Radio className="w-4 h-4 text-purple-400" />, action: () => { onOpenAiSuggestions(); onClose(); } },
    { id: 'ai-playlist-studio', title: 'AI Playlist Studio', category: 'AI Studio', icon: <Sparkles className="w-4 h-4 text-[var(--primary)]" />, action: () => { onOpenAiPlaylistStudio(); onClose(); } },
    { id: 'focus-mode', title: 'Focus Mode & Soundscapes', category: 'Navigation', icon: <Music className="w-4 h-4 text-emerald-400" />, action: () => { onOpenFocusMode(); onClose(); } },
    { id: 'musical-dna', title: 'Musical DNA Analytics', category: 'Navigation', icon: <Sparkles className="w-4 h-4 text-[var(--primary)]" />, action: () => { onOpenMusicalDna(); onClose(); } },
  ], [
    isPlaying, spatialAudioEnabled, smartShuffle, theme, navigate,
    setPlaying, nextTrack, prevTrack, toggleMute, setSleepTimer,
    setSpatialAudioEnabled, toggleSmartShuffle, clearQueue, clearAbLoop, updateSetting,
    onClose, onOpenStemSeparator, onOpenPitchHarmonizer, onOpenAiMastering,
    onOpenFocusMode, onOpenMusicalDna, onOpenAiSuggestions, onOpenAiPlaylistStudio,
    onOpenEqualizer, onOpenShortcuts,
  ]);

  const artistNames = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const t of libraryTracks) {
      if (t.artist && !seen.has(t.artist.toLowerCase())) {
        seen.add(t.artist.toLowerCase());
        list.push(t.artist);
      }
    }
    return list;
  }, [libraryTracks]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchedCommands = q
      ? staticCommands.filter(
          (cmd) => cmd.title.toLowerCase().includes(q) || cmd.category.toLowerCase().includes(q)
        )
      : staticCommands;

    if (!q) {
      // Show compact library quick picks at the bottom when query is empty
      const recentTracks: CommandItem[] = libraryTracks.slice(0, 4).map((t) => ({
        id: `track-${t.id}`,
        title: t.title,
        subtitle: t.artist,
        category: 'Tracks',
        icon: <Music className="w-4 h-4 text-[var(--primary)]" />,
        action: () => { playTrack(t); onClose(); },
      }));
      return [...matchedCommands, ...recentTracks];
    }

    const trackMatches: CommandItem[] = libraryTracks
      .filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.artist.toLowerCase().includes(q) ||
          (t.album || '').toLowerCase().includes(q)
      )
      .slice(0, 8)
      .map((t) => ({
        id: `track-${t.id}`,
        title: t.title,
        subtitle: `${t.artist}${t.album ? ` · ${t.album}` : ''}`,
        category: 'Tracks',
        icon: <Play className="w-4 h-4 text-[var(--primary)]" />,
        action: () => { playTrack(t); onClose(); },
      }));

    const playlistMatches: CommandItem[] = playlists
      .filter((p) => p.name.toLowerCase().includes(q))
      .slice(0, 5)
      .map((p) => ({
        id: `pl-${p.id}`,
        title: p.name,
        subtitle: `${p.trackIds.length} tracks`,
        category: 'Playlists',
        icon: <ListMusic className="w-4 h-4 text-sky-400" />,
        action: () => { navigate(`/playlist/${p.id}`); onClose(); },
      }));

    const artistMatches: CommandItem[] = artistNames
      .filter((a) => a.toLowerCase().includes(q))
      .slice(0, 5)
      .map((a) => ({
        id: `artist-${a}`,
        title: a,
        category: 'Artists',
        icon: <User className="w-4 h-4 text-emerald-400" />,
        action: () => { navigate(`/artist/${encodeURIComponent(a)}`); onClose(); },
      }));

    const onlineSearchItem: CommandItem = {
      id: 'search-online',
      title: `Search online for "${query.trim()}"`,
      subtitle: 'YouTube, Deezer & iTunes',
      category: 'Navigation',
      icon: <Search className="w-4 h-4 text-[var(--primary)]" />,
      action: () => { navigate(`/search?q=${encodeURIComponent(query.trim())}`); onClose(); },
    };

    return [...trackMatches, ...playlistMatches, ...artistMatches, ...matchedCommands, onlineSearchItem];
  }, [staticCommands, libraryTracks, playlists, artistNames, query, playTrack, navigate, onClose]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % (filtered.length || 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + filtered.length) % (filtered.length || 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filtered[selectedIndex]) {
        filtered[selectedIndex].action();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-start justify-center pt-16 sm:pt-24 bg-black/75 backdrop-blur-md p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-xl rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-primary)] text-[var(--text-primary)] shadow-2xl overflow-hidden flex flex-col"
        onKeyDown={handleKeyDown}
      >
        {/* Search Input Field */}
        <div className="flex items-center px-4 py-3.5 border-b border-[var(--border-primary)] gap-3">
          <Search className="w-5 h-5 text-[var(--text-tertiary)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setSelectedIndex(0); }}
            placeholder="Search tracks, playlists, artists, or commands…"
            className="w-full bg-transparent text-sm text-[var(--text-primary)] placeholder-[var(--text-tertiary)] focus:outline-none"
          />
          <span className="text-[10px] font-mono text-[var(--text-tertiary)] bg-[var(--bg-tertiary)] px-2 py-0.5 rounded border border-[var(--border-primary)]">
            ESC
          </span>
        </div>

        {/* Results List */}
        <div className="max-h-[380px] overflow-y-auto p-2 flex flex-col gap-0.5">
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--text-tertiary)]">
              No matching results for "{query}"
            </div>
          ) : (
            filtered.map((cmd, idx) => {
              const isSelected = idx === selectedIndex;
              return (
                <button
                  key={cmd.id}
                  onClick={cmd.action}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  className={`w-full px-3 py-2 rounded-xl flex items-center justify-between text-left transition-colors ${
                    isSelected
                      ? 'bg-[var(--primary)]/15 border border-[var(--primary)]/40 text-[var(--text-primary)]'
                      : 'border border-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="p-1.5 rounded-lg bg-[var(--bg-tertiary)] border border-[var(--border-primary)] shrink-0">
                      {cmd.icon}
                    </div>
                    <div className="flex flex-col min-w-0">
                      <span className="text-xs font-semibold truncate">{cmd.title}</span>
                      <span className="text-[10px] text-[var(--text-tertiary)] truncate">
                        {cmd.subtitle ? `${cmd.category} · ${cmd.subtitle}` : cmd.category}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 ml-2">
                    {cmd.shortcut && (
                      <span className="text-[10px] font-mono text-[var(--text-tertiary)] bg-[var(--bg-tertiary)] px-2 py-0.5 rounded border border-[var(--border-primary)]">
                        {cmd.shortcut}
                      </span>
                    )}
                    {isSelected && <CornerDownLeft className="w-3.5 h-3.5 text-[var(--primary)]" />}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer Shortcut Bar */}
        <div className="px-4 py-2 bg-[var(--bg-primary)]/60 border-t border-[var(--border-primary)] flex items-center justify-between text-[10px] text-[var(--text-tertiary)] font-mono">
          <div className="flex items-center gap-3">
            <span>↑↓ Navigate</span>
            <span>↵ Select</span>
            <span>{libraryTracks.length} tracks indexed</span>
          </div>
          <span>Singularity 3.0</span>
        </div>
      </div>
    </div>
  );
};
