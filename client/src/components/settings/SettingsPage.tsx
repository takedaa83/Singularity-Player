import React, { useState, useEffect, useCallback } from 'react';
import {
  Box,
  Typography,
  Card,
  CardContent,
  Switch,
  Slider,
  Select,
  MenuItem,
  Button,
  Divider,
  FormControl,
  SelectChangeEvent,
} from '@mui/material';
import {
  Settings,
  Palette,
  PlayCircle,
  Headphones,
  Download,
  HardDrive,
  Info,
  Trash2,
  Database,
  Upload,
  FolderDown,
  RotateCcw,
  Cloud,
  RefreshCw,
  Server,
  Cpu,
  Activity,
  Zap,
  AlertTriangle,
  Terminal,
} from 'lucide-react';
import { tokens } from '../../theme/muiTheme';
import { EQ_PRESETS, UserSettings } from '../../types';
import { useSettingsStore } from '../../stores/settingsStore';
import { usePlayerStore } from '../../stores/playerStore';
import { ViewHeader } from '../ui/ViewHeader';
import { useLibraryDB } from '../../hooks/useLibraryDB';
import { useToast } from '../../hooks/useToast';
import { api, getApiBaseUrl, setApiBaseUrl } from '../../utils/api';
import { initDB } from '../../lib/db';
import { singularityEngine, EngineTelemetry } from '../../services/singularityEngine';
import { SystemConsole } from './SystemConsole';
import { UpdateManager } from './UpdateManager';

// ─── Accent Color Palette ────────────────────────────────────────────

const ACCENT_COLORS = [
  { name: 'Radiant Rose', color: '#fa2d55' },
  { name: 'Electric Iris', color: '#8b5cf6' },
  { name: 'Cyber Cyan', color: '#06b6d4' },
  { name: 'Emerald', color: '#10b981' },
  { name: 'Amber Gold', color: '#f59e0b' },
  { name: 'Cobalt Blue', color: '#3b82f6' },
];

// ─── Settings Section Wrapper ────────────────────────────────────────

interface SettingSectionProps {
  icon: React.ElementType;
  title: string;
  iconColor: string;
  children: React.ReactNode;
}

const SettingSection: React.FC<SettingSectionProps> = ({
  icon: Icon,
  title,
  iconColor,
  children,
}) => (
  <Card
    sx={{
      mb: 2,
      backgroundColor: tokens.colors.surfaceVariant,
      border: `1px solid ${tokens.colors.surfaceBorder}`,
      borderRadius: `${tokens.radius.xl}px`,
      backgroundImage: 'none',
    }}
  >
    <CardContent sx={{ p: 3, '&:last-child': { pb: 3 } }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 2.5 }}>
        <Box
          sx={{
            p: 1,
            borderRadius: `${tokens.radius.md}px`,
            background: `linear-gradient(135deg, ${iconColor}30, ${iconColor}10)`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Icon size={18} color={iconColor} />
        </Box>
        <Typography
          variant="subtitle1"
          sx={{ fontWeight: 600, color: tokens.colors.textPrimary }}
        >
          {title}
        </Typography>
      </Box>
      {children}
    </CardContent>
  </Card>
);

// ─── Individual Setting Row ──────────────────────────────────────────

interface SettingRowProps {
  label: string;
  description?: string;
  children: React.ReactNode;
  noDivider?: boolean;
}

const SettingRow: React.FC<SettingRowProps> = ({
  label,
  description,
  children,
  noDivider,
}) => (
  <>
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        py: 1.5,
        gap: 3,
      }}
    >
      <Box sx={{ flex: 1 }}>
        <Typography
          variant="body1"
          sx={{ color: tokens.colors.textPrimary, fontWeight: 500 }}
        >
          {label}
        </Typography>
        {description && (
          <Typography variant="caption" sx={{ color: tokens.colors.textTertiary }}>
            {description}
          </Typography>
        )}
      </Box>
      <Box sx={{ flexShrink: 0 }}>{children}</Box>
    </Box>
    {!noDivider && <Divider sx={{ borderColor: tokens.colors.surfaceBorder }} />}
  </>
);

// ─── Settings Page ───────────────────────────────────────────────────

export const SettingsPage: React.FC = () => {
  const settings = useSettingsStore((s) => s.settings);
  const updateSetting = useSettingsStore((s) => s.updateSetting);
  const streamingQuality = usePlayerStore(state => state.streamingQuality);
  const setStreamingQuality = usePlayerStore(state => state.setStreamingQuality);
  const {
    clearPlaybackHistory,
    clearSearchHistory,
    clearPlaySessions
  } = useLibraryDB();
  const { toast } = useToast();

  const [telemetry, setTelemetry] = useState<EngineTelemetry>(() => singularityEngine.getEngineDiagnostics());

  useEffect(() => {
    const releaseTelemetry = singularityEngine.retainTelemetry();
    const timer = setInterval(() => {
      if (!document.hidden) {
        setTelemetry(singularityEngine.getEngineDiagnostics());
      }
    }, 2000);
    return () => {
      clearInterval(timer);
      releaseTelemetry();
    };
  }, []);

  const handleThemeChange = useCallback(
    (theme: UserSettings['theme']) => updateSetting('theme', theme),
    [updateSetting]
  );

  const handleEqChange = useCallback(
    (event: SelectChangeEvent<string>) => {
      const preset = EQ_PRESETS.find((p) => p.name === event.target.value);
      if (preset) {
        updateSetting('eqPreset', preset.name);
        updateSetting('eqBands', preset.bands);
      }
    },
    [updateSetting]
  );

  const handleClearHistory = useCallback(async () => {
    if (window.confirm('Are you sure you want to clear your playback history, search history, and listening stats? This action cannot be undone.')) {
      try {
        await clearPlaybackHistory();
        await clearSearchHistory();
        await clearPlaySessions();
        toast('History and analytics cleared successfully', 'success');
      } catch (err) {
        toast('Failed to clear history: ' + (err as Error).message, 'error');
      }
    }
  }, [clearPlaybackHistory, clearSearchHistory, clearPlaySessions, toast]);

  const handleClearCache = useCallback(async () => {
    if (window.confirm('Are you sure you want to clear all server-side lyrics, metadata, and search result caches?')) {
      try {
        await api.post('/api/lyrics/clear');
        toast('Caches cleared successfully', 'success');
      } catch (err) {
        toast('Failed to clear caches: ' + (err as Error).message, 'error');
      }
    }
  }, [toast]);

  const handleExportLibrary = useCallback(async () => {
    try {
      const db = await initDB();
      const exportData = {
        tracks: await db.getAll('tracks'),
        playlists: await db.getAll('playlists'),
        favorites: await db.getAll('favorites'),
        history: await db.getAll('history'),
        playSessions: await db.getAll('playSessions'),
        searchHistory: await db.getAll('searchHistory'),
        settings: await db.getAll('settings'),
        settingsStore: useSettingsStore.getState().settings,
        version: '2.0.0',
        exportedAt: Date.now(),
      };
      
      const jsonString = JSON.stringify(exportData, null, 2);
      const blob = new Blob([jsonString], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `singularity_library_export_${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      
      toast('Library exported successfully', 'success');
    } catch (err) {
      toast('Failed to export library: ' + (err as Error).message, 'error');
    }
  }, [toast]);

  const handleImportLibrary = useCallback(async () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        
        if (!data || typeof data !== 'object') {
          throw new Error('Invalid backup file');
        }

        const db = await initDB();

        // Transaction to restore data
        const tx = db.transaction(
          ['tracks', 'playlists', 'favorites', 'history', 'playSessions', 'searchHistory', 'settings'],
          'readwrite'
        );

        if (Array.isArray(data.tracks)) {
          const store = tx.objectStore('tracks');
          for (const track of data.tracks) {
            await store.put(track);
          }
        }

        if (Array.isArray(data.playlists)) {
          const store = tx.objectStore('playlists');
          for (const pl of data.playlists) {
            await store.put(pl);
          }
        }

        if (Array.isArray(data.favorites)) {
          const store = tx.objectStore('favorites');
          for (const fav of data.favorites) {
            await store.put(fav);
          }
        }

        if (Array.isArray(data.history)) {
          const store = tx.objectStore('history');
          for (const hist of data.history) {
            await store.put(hist);
          }
        }

        if (Array.isArray(data.playSessions)) {
          const store = tx.objectStore('playSessions');
          for (const sess of data.playSessions) {
            await store.put(sess);
          }
        }

        if (Array.isArray(data.searchHistory)) {
          const store = tx.objectStore('searchHistory');
          for (const sh of data.searchHistory) {
            await store.put(sh);
          }
        }

        if (Array.isArray(data.settings)) {
          const store = tx.objectStore('settings');
          for (const set of data.settings) {
            await store.put(set);
          }
        }

        await tx.done;

        // Restore Zustand settings store
        if (data.settingsStore) {
          const store = useSettingsStore.getState();
          Object.entries(data.settingsStore).forEach(([key, val]) => {
            store.updateSetting(key as any, val);
          });
        }

        toast('Library imported successfully! Refreshing...', 'success');
        setTimeout(() => window.location.reload(), 1500);
      } catch (err) {
        toast('Failed to import library: ' + (err as Error).message, 'error');
      }
    };
    input.click();
  }, [toast]);

  const handleResetSettings = useCallback(async () => {
    if (window.confirm('Are you sure you want to reset all user settings to default?')) {
      try {
        useSettingsStore.getState().resetSettings();
        
        // Also clear IndexedDB settings store
        const db = await initDB();
        await db.clear('settings');
        
        toast('Settings reset to default', 'success');
      } catch (err) {
        toast('Failed to reset settings: ' + (err as Error).message, 'error');
      }
    }
  }, [toast]);

  const handleResetAllUserData = useCallback(async () => {
    const confirmed = window.confirm(
      '⚠️ FACTORY RESET ENTIRE USER DATA ⚠️\n\n' +
      'This action will permanently delete:\n' +
      '• All downloaded and imported local library tracks\n' +
      '• All custom playlists and favorite songs\n' +
      '• Entire listening history, play sessions, and analytics\n' +
      '• Search history and recommendation profile\n' +
      '• Custom themes, equalizers, and user settings\n\n' +
      'Are you completely sure you want to reset everything and start as a fresh user?'
    );

    if (!confirmed) return;

    try {
      // 1. Stop audio playback and clear queue
      const playerStore = usePlayerStore.getState();
      playerStore.setPlaying(false);
      playerStore.clearQueue();

      // 2. Clear all object stores in IndexedDB
      try {
        const db = await initDB();
        const storeNames = ['tracks', 'playlists', 'favorites', 'history', 'playSessions', 'searchHistory', 'settings'] as const;
        const tx = db.transaction(storeNames, 'readwrite');
        for (const s of storeNames) {
          await tx.objectStore(s).clear();
        }
        await tx.done;
      } catch (idbErr) {
        console.warn('[Reset] IndexedDB transaction clear failed, deleting database directly:', idbErr);
        indexedDB.deleteDatabase('professional_music_downloader_db');
      }

      // 3. Clear all browser storage
      try {
        localStorage.clear();
        sessionStorage.clear();
      } catch (storageErr) {
        console.warn('[Reset] Storage clear error:', storageErr);
      }

      // 4. Clear browser Cache Storage if available
      if ('caches' in window) {
        try {
          const cacheKeys = await caches.keys();
          for (const key of cacheKeys) {
            await caches.delete(key);
          }
        } catch (cacheErr) {
          console.warn('[Reset] Cache storage clear error:', cacheErr);
        }
      }

      toast('All user data wiped! Starting as a fresh user...', 'success');

      // 5. Clean redirect & reload to root
      setTimeout(() => {
        window.location.href = '/';
      }, 1000);
    } catch (err) {
      toast('Failed to reset user data: ' + (err as Error).message, 'error');
    }
  }, [toast]);

  // ─── Server Library Sync Handlers ─────────────────────────────────────
  const [syncStatus, setSyncStatus] = React.useState<{
    exists: boolean;
    syncedAt?: number;
    sizeBytes?: number;
    trackCount?: number;
    playlistCount?: number;
  } | null>(null);
  const [syncLoading, setSyncLoading] = React.useState(false);

  const fetchSyncStatus = useCallback(async () => {
    try {
      const status = await api.getSyncStatus();
      setSyncStatus(status);
    } catch (err) {
      console.error('Failed to fetch library sync status:', err);
    }
  }, []);

  React.useEffect(() => {
    fetchSyncStatus();
  }, [fetchSyncStatus]);

  const handlePushSync = useCallback(async () => {
    try {
      setSyncLoading(true);
      const db = await initDB();
      const exportData = {
        tracks: await db.getAll('tracks'),
        playlists: await db.getAll('playlists'),
        favorites: await db.getAll('favorites'),
        history: await db.getAll('history'),
        playSessions: await db.getAll('playSessions'),
        searchHistory: await db.getAll('searchHistory'),
        settings: await db.getAll('settings'),
        settingsStore: useSettingsStore.getState().settings,
        version: '2.0.0',
        exportedAt: Date.now(),
      };
      
      const res = await api.pushSync(exportData);
      updateSetting('lastSyncTimestamp', res.syncedAt);
      toast('Library backed up to server successfully!', 'success');
      await fetchSyncStatus();
    } catch (err) {
      toast('Failed to push sync backup: ' + (err as Error).message, 'error');
    } finally {
      setSyncLoading(false);
    }
  }, [toast, fetchSyncStatus, updateSetting]);

  const handlePullSync = useCallback(async () => {
    if (!window.confirm('Are you sure you want to pull library data from the server? This will overwrite your current local database and refresh the page.')) {
      return;
    }
    try {
      setSyncLoading(true);
      const data = await api.pullSync();
      if (!data || typeof data !== 'object') {
        throw new Error('Invalid library data from server');
      }

      const db = await initDB();

      // Clear local IndexedDB
      const stores = ['tracks', 'playlists', 'favorites', 'history', 'playSessions', 'searchHistory', 'settings'] as const;
      const txClear = db.transaction(stores, 'readwrite');
      for (const store of stores) {
        await txClear.objectStore(store).clear();
      }
      await txClear.done;

      // Restore data
      const txRestore = db.transaction(stores, 'readwrite');
      if (Array.isArray(data.tracks)) {
        const store = txRestore.objectStore('tracks');
        for (const track of data.tracks) await store.put(track);
      }
      if (Array.isArray(data.playlists)) {
        const store = txRestore.objectStore('playlists');
        for (const playlist of data.playlists) await store.put(playlist);
      }
      if (Array.isArray(data.favorites)) {
        const store = txRestore.objectStore('favorites');
        for (const trackId of data.favorites) await store.put(trackId);
      }
      if (Array.isArray(data.history)) {
        const store = txRestore.objectStore('history');
        for (const item of data.history) await store.put(item);
      }
      if (Array.isArray(data.playSessions)) {
        const store = txRestore.objectStore('playSessions');
        for (const session of data.playSessions) await store.put(session);
      }
      if (Array.isArray(data.searchHistory)) {
        const store = txRestore.objectStore('searchHistory');
        for (const query of data.searchHistory) await store.put(query);
      }
      if (Array.isArray(data.settings)) {
        const store = txRestore.objectStore('settings');
        for (const set of data.settings) await store.put(set);
      }
      await txRestore.done;

      // Restore Zustand store settings
      if (data.settingsStore) {
        const store = useSettingsStore.getState();
        Object.entries(data.settingsStore).forEach(([key, val]) => {
          if (key !== 'autoSync' && key !== 'lastSyncTimestamp') {
            store.updateSetting(key as any, val);
          }
        });
      }

      if (syncStatus?.syncedAt) {
        updateSetting('lastSyncTimestamp', syncStatus.syncedAt);
      }

      toast('Library pulled from server successfully! Page is reloading...', 'success');
      setTimeout(() => window.location.reload(), 1500);
    } catch (err) {
      toast('Failed to pull sync: ' + (err as Error).message, 'error');
    } finally {
      setSyncLoading(false);
    }
  }, [toast, syncStatus, updateSetting]);

  return (
    <Box sx={{ maxWidth: 720, mx: 'auto' }}>
      <ViewHeader
        icon={Settings}
        title="Settings"
        subtitle="Customize your experience"
        iconColor={tokens.colors.accent.violet}
      />

      {/* ── Software Updates & Version Control ────────────────────── */}
      <Box sx={{ mb: 3 }}>
        <UpdateManager />
      </Box>

      {/* ── Appearance ──────────────────────────────────────────── */}
      <SettingSection
        icon={Palette}
        title="Appearance"
        iconColor={tokens.colors.accent.pink}
      >
        <SettingRow label="Theme" description="Choose your preferred visual theme">
          <Box sx={{ display: 'flex', gap: 0.5 }}>
            {(['dark', 'light'] as const).map((theme) => (
              <Button
                key={theme}
                size="small"
                variant={settings.theme === theme ? 'contained' : 'outlined'}
                onClick={() => handleThemeChange(theme)}
                sx={{
                  textTransform: 'capitalize',
                  minWidth: 72,
                  borderRadius: `${tokens.radius.md}px`,
                  borderColor: tokens.colors.surfaceBorder,
                  ...(settings.theme !== theme && {
                    color: tokens.colors.textSecondary,
                  }),
                }}
              >
                {theme}
              </Button>
            ))}
          </Box>
        </SettingRow>

        <SettingRow label="Accent Color" description="Primary color used across the app">
          <Box sx={{ display: 'flex', gap: 1.5 }}>
            {ACCENT_COLORS.map(({ name, color }) => (
              <Box
                key={name}
                role="button"
                tabIndex={0}
                aria-label={`Set accent color to ${name}`}
                onClick={() => updateSetting('accentColor', color)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    updateSetting('accentColor', color);
                  }
                }}
                sx={{
                  width: 28,
                  height: 28,
                  borderRadius: '50%',
                  backgroundColor: color,
                  cursor: 'pointer',
                  transition: tokens.transitions.fast,
                  border:
                    settings.accentColor === color
                      ? `3px solid ${tokens.colors.textPrimary}`
                      : '3px solid transparent',
                  outline:
                    settings.accentColor === color
                      ? `2px solid ${color}`
                      : '2px solid transparent',
                  '&:hover': {
                    transform: 'scale(1.15)',
                  },
                  '&:focus-visible': {
                    outline: `2px solid ${color}`,
                    outlineOffset: 2,
                  },
                }}
              />
            ))}
          </Box>
        </SettingRow>

        <SettingRow label="Compact Mode" description="Reduce spacing for denser layout">
          <Switch
            checked={settings.compactMode}
            onChange={(_, checked) => updateSetting('compactMode', checked)}
            slotProps={{ input: { 'aria-label': 'Toggle compact mode' } }}
          />
        </SettingRow>

        <SettingRow 
          label="Battery Saver & Performance Mode" 
          description="Optimizes blur shaders and reduces FFT analysis to save 70%+ battery" 
          noDivider
        >
          <Box sx={{ display: 'flex', gap: 0.5 }}>
            {(['auto', 'on', 'off'] as const).map((mode) => (
              <Button
                key={mode}
                size="small"
                variant={(settings.lowPowerMode || 'auto') === mode ? 'contained' : 'outlined'}
                onClick={() => updateSetting('lowPowerMode', mode)}
                sx={{
                  textTransform: 'capitalize',
                  minWidth: 54,
                  fontSize: 11,
                  borderRadius: `${tokens.radius.md}px`,
                  borderColor: tokens.colors.surfaceBorder,
                  ...((settings.lowPowerMode || 'auto') !== mode && {
                    color: tokens.colors.textSecondary,
                  }),
                }}
              >
                {mode}
              </Button>
            ))}
          </Box>
        </SettingRow>
      </SettingSection>

      {/* ── Playback ────────────────────────────────────────────── */}
      <SettingSection
        icon={PlayCircle}
        title="Playback"
        iconColor={tokens.colors.accent.cyan}
      >
        <SettingRow
          label="Crossfade Duration"
          description={`${settings.crossfadeDuration}s transition between tracks`}
        >
          <Slider
            value={settings.crossfadeDuration}
            min={0}
            max={10}
            step={1}
            onChange={(_, val) => updateSetting('crossfadeDuration', val as number)}
            valueLabelDisplay="auto"
            valueLabelFormat={(v) => `${v}s`}
            sx={{ width: 160 }}
            aria-label="Crossfade duration"
          />
        </SettingRow>

        <SettingRow
          label="Playback Speed"
          description={`${settings.playbackSpeed.toFixed(1)}x speed`}
        >
          <Slider
            value={settings.playbackSpeed}
            min={0.5}
            max={2}
            step={0.1}
            onChange={(_, val) => updateSetting('playbackSpeed', val as number)}
            valueLabelDisplay="auto"
            valueLabelFormat={(v) => `${v}x`}
            sx={{ width: 160 }}
            aria-label="Playback speed"
          />
        </SettingRow>

        <SettingRow label="Auto-play Next" description="Automatically play the next track">
          <Switch
            checked={settings.autoPlayNext}
            onChange={(_, checked) => updateSetting('autoPlayNext', checked)}
            slotProps={{ input: { 'aria-label': 'Toggle auto-play next' } }}
          />
        </SettingRow>

        <SettingRow label="Autoplay Recommendations" description="Auto-add similar songs when queue is ending" noDivider>
          <Switch
            checked={settings.enableRecommendations}
            onChange={(_, checked) => updateSetting('enableRecommendations', checked)}
            slotProps={{ input: { 'aria-label': 'Toggle autoplay recommendations' } }}
          />
        </SettingRow>
      </SettingSection>

      {/* ── Audio ───────────────────────────────────────────────── */}
      <SettingSection
        icon={Headphones}
        title="Audio"
        iconColor={tokens.colors.accent.amber}
      >
        <SettingRow label="EQ Preset" description="Choose an equalizer profile">
          <FormControl size="small" sx={{ minWidth: 140 }}>
            <Select
              value={settings.eqPreset}
              onChange={handleEqChange}
              sx={{
                borderRadius: `${tokens.radius.md}px`,
                fontSize: tokens.typography.body2.size,
                backgroundColor: tokens.colors.surface,
                '& .MuiOutlinedInput-notchedOutline': {
                  borderColor: tokens.colors.surfaceBorder,
                },
              }}
              inputProps={{ 'aria-label': 'EQ preset' }}
            >
              {EQ_PRESETS.map((preset) => (
                <MenuItem key={preset.name} value={preset.name}>
                  {preset.label}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        </SettingRow>

        <SettingRow label="Streaming Quality" description="Select preferred audio stream quality">
          <FormControl size="small" sx={{ minWidth: 140 }}>
            <Select
              value={streamingQuality}
              onChange={(e) => setStreamingQuality(e.target.value as 'high' | 'medium' | 'low')}
              sx={{
                borderRadius: `${tokens.radius.md}px`,
                fontSize: tokens.typography.body2.size,
                backgroundColor: tokens.colors.surface,
                '& .MuiOutlinedInput-notchedOutline': {
                  borderColor: tokens.colors.surfaceBorder,
                },
              }}
              inputProps={{ 'aria-label': 'Streaming Quality' }}
            >
              <MenuItem value="high">High (Opus 256kbps)</MenuItem>
              <MenuItem value="medium">Medium (AAC 128kbps)</MenuItem>
              <MenuItem value="low">Low (Saver 50-70kbps)</MenuItem>
            </Select>
          </FormControl>
        </SettingRow>

        <SettingRow label="Spatial Audio" description="Immersive 3D audio experience" noDivider>
          <Switch
            checked={settings.spatialAudioEnabled}
            onChange={(_, checked) => updateSetting('spatialAudioEnabled', checked)}
            slotProps={{ input: { 'aria-label': 'Toggle spatial audio' } }}
          />
        </SettingRow>
      </SettingSection>

      {/* ── Downloads ───────────────────────────────────────────── */}
      <SettingSection
        icon={Download}
        title="Downloads"
        iconColor={tokens.colors.accent.emerald}
      >
        <SettingRow
          label="Concurrent Downloads"
          description={`Up to ${settings.concurrentDownloads} simultaneous downloads`}
        >
          <Slider
            value={settings.concurrentDownloads}
            min={1}
            max={5}
            step={1}
            marks
            onChange={(_, val) => updateSetting('concurrentDownloads', val as number)}
            valueLabelDisplay="auto"
            sx={{ width: 160 }}
            aria-label="Concurrent downloads"
          />
        </SettingRow>

        <SettingRow
          label="Auto-download Favorites"
          description="Automatically download favorited tracks"
          noDivider
        >
          <Switch
            checked={settings.autoDownloadFavorites}
            onChange={(_, checked) => updateSetting('autoDownloadFavorites', checked)}
            slotProps={{ input: { 'aria-label': 'Toggle auto-download favorites' } }}
          />
        </SettingRow>
      </SettingSection>

      {/* ── Storage ─────────────────────────────────────────────── */}
      <SettingSection
        icon={HardDrive}
        title="Storage"
        iconColor={tokens.colors.accent.red}
      >
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: 'repeat(2, 1fr)',
            gap: 1.5,
          }}
        >
          <Button
            variant="outlined"
            startIcon={<Trash2 size={16} />}
            onClick={handleClearHistory}
            sx={{
              borderColor: tokens.colors.surfaceBorder,
              color: tokens.colors.textSecondary,
              borderRadius: `${tokens.radius.lg}px`,
              py: 1.5,
              justifyContent: 'flex-start',
              '&:hover': {
                borderColor: tokens.colors.error,
                color: tokens.colors.error,
                backgroundColor: `${tokens.colors.error}08`,
              },
            }}
          >
            Clear History
          </Button>
          <Button
            variant="outlined"
            startIcon={<Database size={16} />}
            onClick={handleClearCache}
            sx={{
              borderColor: tokens.colors.surfaceBorder,
              color: tokens.colors.textSecondary,
              borderRadius: `${tokens.radius.lg}px`,
              py: 1.5,
              justifyContent: 'flex-start',
              '&:hover': {
                borderColor: tokens.colors.warning,
                color: tokens.colors.warning,
                backgroundColor: `${tokens.colors.warning}08`,
              },
            }}
          >
            Clear Cache
          </Button>
          <Button
            variant="outlined"
            startIcon={<Upload size={16} />}
            onClick={handleExportLibrary}
            sx={{
              borderColor: tokens.colors.surfaceBorder,
              color: tokens.colors.textSecondary,
              borderRadius: `${tokens.radius.lg}px`,
              py: 1.5,
              justifyContent: 'flex-start',
              '&:hover': {
                borderColor: tokens.colors.primary,
                color: tokens.colors.primary,
                backgroundColor: `${tokens.colors.primary}08`,
              },
            }}
          >
            Export Library
          </Button>
          <Button
            variant="outlined"
            startIcon={<FolderDown size={16} />}
            onClick={handleImportLibrary}
            sx={{
              borderColor: tokens.colors.surfaceBorder,
              color: tokens.colors.textSecondary,
              borderRadius: `${tokens.radius.lg}px`,
              py: 1.5,
              justifyContent: 'flex-start',
              '&:hover': {
                borderColor: tokens.colors.accent.cyan,
                color: tokens.colors.accent.cyan,
                backgroundColor: `${tokens.colors.accent.cyan}08`,
              },
            }}
          >
            Import Library
          </Button>
          <Button
            variant="outlined"
            startIcon={<RotateCcw size={16} />}
            onClick={handleResetAllUserData}
            sx={{
              gridColumn: { xs: 'span 1', sm: 'span 2' },
              borderColor: `${tokens.colors.error}60`,
              color: tokens.colors.error,
              borderRadius: `${tokens.radius.lg}px`,
              py: 1.5,
              fontWeight: 600,
              justifyContent: 'flex-start',
              backgroundColor: `${tokens.colors.error}0a`,
              '&:hover': {
                borderColor: tokens.colors.error,
                color: '#fff',
                backgroundColor: tokens.colors.error,
              },
            }}
          >
            Reset Entire User Data (Fresh Start)
          </Button>
        </Box>
      </SettingSection>

      {/* ── Library Synchronization ────────────────────────────────────── */}
      <SettingSection
        icon={Cloud}
        title="Library Synchronization"
        iconColor={tokens.colors.accent.blue}
      >
        <SettingRow
          label="Auto-Sync to Server"
          description="Automatically synchronize history, playlists, and settings with the server in the background"
          noDivider
        >
          <Switch
            checked={settings.autoSync}
            onChange={(_, checked) => {
              updateSetting('autoSync', checked);
              if (checked) {
                handlePushSync();
              }
            }}
            slotProps={{ input: { 'aria-label': 'Toggle library auto-sync' } }}
          />
        </SettingRow>

        {syncStatus?.exists && (
          <Box sx={{ mb: 2, p: 2, borderRadius: `${tokens.radius.md}px`, backgroundColor: `${tokens.colors.surfaceVariant}50`, border: `1px solid ${tokens.colors.surfaceBorder}` }}>
            <Typography variant="caption" sx={{ display: 'block', color: tokens.colors.textSecondary, mb: 1, fontWeight: 600 }}>
              SERVER BACKUP STATUS:
            </Typography>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 1 }}>
              <Typography variant="caption" sx={{ color: tokens.colors.textSecondary }}>
                Last Synced: <span style={{ color: tokens.colors.textPrimary, fontWeight: 500 }}>{syncStatus.syncedAt ? new Date(syncStatus.syncedAt).toLocaleString() : 'Never'}</span>
              </Typography>
              <Typography variant="caption" sx={{ color: tokens.colors.textSecondary }}>
                Backup Size: <span style={{ color: tokens.colors.textPrimary, fontWeight: 500 }}>{(syncStatus.sizeBytes! / 1024).toFixed(1)} KB</span>
              </Typography>
              <Typography variant="caption" sx={{ color: tokens.colors.textSecondary }}>
                Tracks Count: <span style={{ color: tokens.colors.textPrimary, fontWeight: 500 }}>{syncStatus.trackCount}</span>
              </Typography>
              <Typography variant="caption" sx={{ color: tokens.colors.textSecondary }}>
                Playlists Count: <span style={{ color: tokens.colors.textPrimary, fontWeight: 500 }}>{syncStatus.playlistCount}</span>
              </Typography>
            </Box>
          </Box>
        )}

        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: 'repeat(2, 1fr)',
            gap: 1.5,
            mt: 1
          }}
        >
          <Button
            variant="outlined"
            startIcon={<Upload size={16} />}
            onClick={handlePushSync}
            disabled={syncLoading}
            sx={{
              borderColor: tokens.colors.surfaceBorder,
              color: tokens.colors.textSecondary,
              borderRadius: `${tokens.radius.lg}px`,
              py: 1.5,
              justifyContent: 'flex-start',
              '&:hover': {
                borderColor: tokens.colors.accent.blue,
                color: tokens.colors.accent.blue,
                backgroundColor: `${tokens.colors.accent.blue}08`,
              },
            }}
          >
            Push to Server
          </Button>
          <Button
            variant="outlined"
            startIcon={<FolderDown size={16} />}
            onClick={handlePullSync}
            disabled={syncLoading || !syncStatus?.exists}
            sx={{
              borderColor: tokens.colors.surfaceBorder,
              color: tokens.colors.textSecondary,
              borderRadius: `${tokens.radius.lg}px`,
              py: 1.5,
              justifyContent: 'flex-start',
              '&:hover': {
                borderColor: tokens.colors.accent.pink,
                color: tokens.colors.accent.pink,
                backgroundColor: `${tokens.colors.accent.pink}08`,
              },
            }}
          >
            Pull from Server
          </Button>
        </Box>
      </SettingSection>

      {/* ── Server Connection ─────────────────────────────────────── */}
      <SettingSection
        icon={Server}
        title="Server Connection"
        iconColor={tokens.colors.accent.emerald}
      >
        <Box sx={{ mb: 1.5 }}>
          <Typography variant="body2" sx={{ color: tokens.colors.textSecondary, mb: 1.5 }}>
            Connected Backend: <strong>{getApiBaseUrl()}</strong>
          </Typography>
          <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap' }}>
            <Button
              variant={getApiBaseUrl() === 'http://localhost:3001' ? 'contained' : 'outlined'}
              size="small"
              onClick={() => {
                setApiBaseUrl('http://localhost:3001');
                toast('Switched to Local Server (http://localhost:3001)', 'info');
                setTimeout(() => window.location.reload(), 600);
              }}
              sx={{ borderRadius: `${tokens.radius.lg}px`, textTransform: 'none' }}
            >
              Use Local Server (http://localhost:3001)
            </Button>
            <Button
              variant="contained"
              size="small"
              onClick={() => {
                setApiBaseUrl('http://localhost:8000');
                toast('Switched to Default Local Server (http://localhost:8000)', 'info');
                setTimeout(() => window.location.reload(), 600);
              }}
              sx={{ borderRadius: `${tokens.radius.lg}px`, textTransform: 'none' }}
            >
              Use Default Server (http://localhost:8000)
            </Button>
          </Box>
        </Box>
      </SettingSection>

      {/* ── Singularity Engine Telemetry ──────────────────────── */}
      <SettingSection
        icon={Cpu}
        title="Singularity Master Engine (v3.0 PRO)"
        iconColor={tokens.colors.primary}
      >
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Box
                sx={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  bgcolor: telemetry.status === 'ONLINE' ? '#10b981' : '#f59e0b',
                  boxShadow: telemetry.status === 'ONLINE' ? '0 0 10px #10b981' : 'none',
                }}
              />
              <Typography variant="body2" sx={{ fontWeight: 700, color: tokens.colors.textPrimary }}>
                {telemetry.status} • DSP Ring Buffers Active
              </Typography>
            </Box>
            <Typography variant="caption" sx={{ fontFamily: 'monospace', color: tokens.colors.textTertiary }}>
              Engine {telemetry.version}
            </Typography>
          </Box>

          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: '1fr 1fr 1fr 1fr' }, gap: 1.5 }}>
            <Box sx={{ p: 1.5, borderRadius: `${tokens.radius.md}px`, bgcolor: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
              <Typography variant="caption" sx={{ color: tokens.colors.textTertiary, display: 'block' }}>Sample Rate</Typography>
              <Typography variant="body2" sx={{ fontWeight: 700, color: tokens.colors.textPrimary }}>{telemetry.sampleRate / 1000} kHz</Typography>
            </Box>
            <Box sx={{ p: 1.5, borderRadius: `${tokens.radius.md}px`, bgcolor: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
              <Typography variant="caption" sx={{ color: tokens.colors.textTertiary, display: 'block' }}>Render FPS</Typography>
              <Typography variant="body2" sx={{ fontWeight: 700, color: tokens.colors.textPrimary }}>{telemetry.measuredFps} FPS</Typography>
            </Box>
            <Box sx={{ p: 1.5, borderRadius: `${tokens.radius.md}px`, bgcolor: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
              <Typography variant="caption" sx={{ color: tokens.colors.textTertiary, display: 'block' }}>Integrated LUFS</Typography>
              <Typography variant="body2" sx={{ fontWeight: 700, color: tokens.colors.textPrimary }}>{telemetry.estimatedLufs} LUFS</Typography>
            </Box>
            <Box sx={{ p: 1.5, borderRadius: `${tokens.radius.md}px`, bgcolor: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
              <Typography variant="caption" sx={{ color: tokens.colors.textTertiary, display: 'block' }}>Neural Cache</Typography>
              <Typography variant="body2" sx={{ fontWeight: 700, color: tokens.colors.textPrimary }}>{telemetry.prefetchedTrackCount} Pre-Cached</Typography>
            </Box>
          </Box>
        </Box>
      </SettingSection>

      {/* ── Developer & System Diagnostic Console ─────────────────── */}
      <SettingSection
        icon={Terminal}
        title="Live Developer & Diagnostic Console"
        iconColor={tokens.colors.accent.cyan}
      >
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Typography variant="body2" sx={{ color: tokens.colors.textSecondary }}>
            Real-time live system output, audio engine telemetry, network diagnostics, and background events. Useful for debugging streams, YouTube resolvers, and Discord RPC.
          </Typography>
          <SystemConsole />
        </Box>
      </SettingSection>

      {/* ── Danger Zone: Reset Profile ─────────────────────────────── */}
      <SettingSection
        icon={AlertTriangle}
        title="Danger Zone • Reset Entire User Data"
        iconColor={tokens.colors.error}
      >
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Typography variant="body2" sx={{ color: tokens.colors.textSecondary }}>
            Permanently delete all downloaded tracks, playlists, favorites, listening history, play analytics, search history, custom equalizers, and user settings to make you a completely fresh user.
          </Typography>
          <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
            <Button
              variant="contained"
              startIcon={<Trash2 size={16} />}
              onClick={handleResetAllUserData}
              sx={{
                bgcolor: tokens.colors.error,
                color: '#fff',
                fontWeight: 700,
                borderRadius: `${tokens.radius.lg}px`,
                px: 3,
                py: 1.2,
                boxShadow: `0 4px 14px ${tokens.colors.error}40`,
                '&:hover': {
                  bgcolor: '#dc2626',
                },
              }}
            >
              Reset Entire User Data (Fresh Start)
            </Button>
            <Button
              variant="outlined"
              startIcon={<RotateCcw size={16} />}
              onClick={handleResetSettings}
              sx={{
                borderColor: tokens.colors.surfaceBorder,
                color: tokens.colors.textSecondary,
                borderRadius: `${tokens.radius.lg}px`,
                px: 2.5,
                py: 1.2,
                '&:hover': {
                  borderColor: tokens.colors.warning,
                  color: tokens.colors.warning,
                },
              }}
            >
              Reset Settings Only
            </Button>
          </Box>
        </Box>
      </SettingSection>

      {/* ── About ───────────────────────────────────────────────── */}
      <SettingSection
        icon={Info}
        title="About"
        iconColor={tokens.colors.accent.blue}
      >
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <Box>
            <Typography
              variant="h6"
              sx={{
                color: tokens.colors.textPrimary,
                fontWeight: 700,
                background: `linear-gradient(135deg, ${tokens.colors.primary}, ${tokens.colors.accent.pink})`,
                WebkitBackgroundClip: 'text',
                WebkitTextFillColor: 'transparent',
              }}
            >
              Singularity Player
            </Typography>
            <Typography variant="caption" sx={{ color: tokens.colors.textTertiary }}>
              Version {import.meta.env.VITE_APP_VERSION || '3.0.0'} • Music Platform
            </Typography>
          </Box>
          <Button
            size="small"
            startIcon={<RotateCcw size={14} />}
            onClick={handleResetSettings}
            sx={{
              color: tokens.colors.textTertiary,
              '&:hover': { color: tokens.colors.warning },
            }}
          >
            Reset All Settings
          </Button>
        </Box>
      </SettingSection>
    </Box>
  );
};
