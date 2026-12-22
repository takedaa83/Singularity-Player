import { useEffect } from 'react';
import { usePlayerStore } from '../stores/playerStore';
import { timeStore } from './useAudioEngine';

export interface ShortcutActions {
  onOpenCommandPalette?: () => void;
  onToggleLyrics?: () => void;
  onToggleQueue?: () => void;
  onToggleEqualizer?: () => void;
  onToggleFavorite?: () => void;
  onToggleShortcuts?: () => void;
}

/**
 * Global keyboard shortcuts. Reads currentTime/duration from the external
 * time store (ref-based), so the listener registers ONCE and never re-registers.
 */
export const useKeyboardShortcuts = (
  seek: (time: number) => void,
  actions?: ShortcutActions | (() => void)
) => {
  useEffect(() => {
    const resolved: ShortcutActions =
      typeof actions === 'function' ? { onOpenCommandPalette: actions } : (actions || {});

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;

      const isEditable =
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable;

      // Cmd+K / Ctrl+K or '/' to open Command Palette
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !isEditable)) {
        e.preventDefault();
        if (resolved.onOpenCommandPalette) {
          resolved.onOpenCommandPalette();
        } else {
          const searchInput = document.querySelector('input[type="search"], input[placeholder*="Search"]') as HTMLInputElement;
          if (searchInput) {
            searchInput.focus();
            searchInput.select();
          }
        }
        return;
      }

      if (isEditable) {
        return;
      }

      if (e.key === '?' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        resolved.onToggleShortcuts?.();
        return;
      }

      const state = usePlayerStore.getState();
      const { currentTime, duration } = timeStore.getSnapshot();
      const step = e.shiftKey ? 10 : 5;

      switch (e.code) {
        case 'Space':
          e.preventDefault();
          if (state.currentTrack) {
            state.setPlaying(!state.isPlaying);
          }
          break;
        case 'ArrowLeft':
          e.preventDefault();
          seek(Math.max(0, currentTime - step));
          break;
        case 'ArrowRight':
          e.preventDefault();
          seek(Math.min(duration, currentTime + step));
          break;
        case 'Home':
          if (state.currentTrack) {
            e.preventDefault();
            seek(0);
          }
          break;
        case 'End':
          if (state.currentTrack && duration > 1) {
            e.preventDefault();
            seek(Math.max(0, duration - 1));
          }
          break;
        case 'ArrowUp':
          e.preventDefault();
          state.setVolume(Math.min(1, state.volume + 0.05));
          break;
        case 'ArrowDown':
          e.preventDefault();
          state.setVolume(Math.max(0, state.volume - 0.05));
          break;
        case 'KeyN':
          if (!e.ctrlKey && !e.metaKey) state.nextTrack(true);
          break;
        case 'KeyP':
          if (!e.ctrlKey && !e.metaKey) state.prevTrack();
          break;
        case 'KeyM':
          if (!e.ctrlKey && !e.metaKey) state.toggleMute();
          break;
        case 'KeyS':
          if (!e.ctrlKey && !e.metaKey) state.toggleShuffle();
          break;
        case 'KeyR':
          if (!e.ctrlKey && !e.metaKey) {
            const modes: Array<'off' | 'one' | 'all'> = ['off', 'one', 'all'];
            const nextIdx = (modes.indexOf(state.repeat) + 1) % modes.length;
            state.setRepeat(modes[nextIdx]);
          }
          break;
        case 'KeyL':
          if (!e.ctrlKey && !e.metaKey) resolved.onToggleLyrics?.();
          break;
        case 'KeyQ':
          if (!e.ctrlKey && !e.metaKey) resolved.onToggleQueue?.();
          break;
        case 'KeyE':
          if (!e.ctrlKey && !e.metaKey) resolved.onToggleEqualizer?.();
          break;
        case 'KeyF':
          if (!e.ctrlKey && !e.metaKey) resolved.onToggleFavorite?.();
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [seek, actions]);
};
