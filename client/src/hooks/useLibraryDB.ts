import { initDB } from '../lib/db';
import { Track, Playlist, UserSettings, HistoryEntry, PlaySession, SearchHistoryEntry } from '../types';
import { usePlayerStore } from '../stores/playerStore';

let demoCleanupChecked = false;

const saveTrack = async (track: Track): Promise<void> => {
  const db = await initDB();
  await db.put('tracks', track);
};

const saveTracksBulk = async (tracks: Track[]): Promise<void> => {
  if (tracks.length === 0) return;
  const db = await initDB();
  const tx = db.transaction('tracks', 'readwrite');
  const store = tx.objectStore('tracks');
  await Promise.all(tracks.map((track) => store.put(track)));
  await tx.done;
};

const getAllTracks = async (): Promise<Track[]> => {
  const db = await initDB();

  if (!demoCleanupChecked) {
    demoCleanupChecked = true;
    const demoLoaded = await db.get('settings', 'demo_loaded');
    if (!demoLoaded || demoLoaded.value !== true) {
      const tx = db.transaction(['tracks', 'settings'], 'readwrite');
      await Promise.all([
        tx.objectStore('tracks').delete('demo-song-1'),
        tx.objectStore('tracks').delete('demo-song-2'),
        tx.objectStore('tracks').delete('demo-song-3'),
        tx.objectStore('settings').put({ key: 'demo_loaded', value: true }),
      ]);
      await tx.done;
    }
  }

  const tracks = await db.getAll('tracks');
  const filteredTracks = tracks.filter((t) => !t.id.startsWith('demo-song-') && t.artist !== 'SoundHelix');
  return filteredTracks.sort((a, b) => b.addedAt - a.addedAt);
};

const deleteTrack = async (trackId: string): Promise<void> => {
  const db = await initDB();
  const tx = db.transaction(['tracks', 'playlists', 'favorites'], 'readwrite');
  const playlistStore = tx.objectStore('playlists');
  const playlists = await playlistStore.getAll();

  await Promise.all([
    tx.objectStore('tracks').delete(trackId),
    tx.objectStore('favorites').delete(trackId),
    ...playlists
      .filter((playlist) => playlist.trackIds.includes(trackId))
      .map((playlist) =>
        playlistStore.put({
          ...playlist,
          trackIds: playlist.trackIds.filter((id) => id !== trackId),
          updatedAt: Date.now(),
        })
      ),
  ]);
  await tx.done;
};

const getTrackCount = async (): Promise<number> => {
  const db = await initDB();
  return db.count('tracks');
};

const getTracksByArtist = async (artist: string): Promise<Track[]> => {
  const db = await initDB();
  const tracks = await db.getAllFromIndex('tracks', 'artist', artist);
  return tracks.sort((a, b) => b.addedAt - a.addedAt);
};

const getTracksByAlbum = async (album: string): Promise<Track[]> => {
  const db = await initDB();
  const tracks = await db.getAllFromIndex('tracks', 'album', album);
  return tracks.sort((a, b) => (a.trackNumber || 0) - (b.trackNumber || 0));
};

const getRecentTracksPaginated = async (limit = 50, offset = 0): Promise<Track[]> => {
  const db = await initDB();
  const tx = db.transaction('tracks', 'readonly');
  const index = tx.store.index('addedAt');
  let cursor = await index.openCursor(null, 'prev');
  const results: Track[] = [];
  let skipped = 0;

  while (cursor && results.length < limit) {
    if (skipped >= offset) {
      results.push(cursor.value);
    } else {
      skipped++;
    }
    cursor = await cursor.continue();
  }
  return results;
};

const savePlaylist = async (playlist: Playlist): Promise<void> => {
  const db = await initDB();
  await db.put('playlists', { ...playlist, updatedAt: Date.now() });
};

const getAllPlaylists = async (): Promise<Playlist[]> => {
  const db = await initDB();
  return db.getAll('playlists');
};

const deletePlaylist = async (playlistId: string): Promise<void> => {
  const db = await initDB();
  await db.delete('playlists', playlistId);
};

const addTrackToPlaylist = async (playlistId: string, trackId: string): Promise<void> => {
  const db = await initDB();
  const tx = db.transaction('playlists', 'readwrite');
  const playlist = await tx.store.get(playlistId);
  if (playlist && !playlist.trackIds.includes(trackId)) {
    playlist.trackIds.push(trackId);
    playlist.updatedAt = Date.now();
    await tx.store.put(playlist);
  }
  await tx.done;
};

const removeTrackFromPlaylist = async (playlistId: string, trackId: string): Promise<void> => {
  const db = await initDB();
  const tx = db.transaction('playlists', 'readwrite');
  const playlist = await tx.store.get(playlistId);
  if (playlist) {
    playlist.trackIds = playlist.trackIds.filter((id) => id !== trackId);
    playlist.updatedAt = Date.now();
    await tx.store.put(playlist);
  }
  await tx.done;
};

const toggleFavorite = async (trackId: string): Promise<boolean> => {
  const prevFavorites = usePlayerStore.getState().favorites || [];
  const isCurrentlyFav = prevFavorites.includes(trackId);
  const nextIsFav = !isCurrentlyFav;

  const optimisticFavorites = nextIsFav
    ? [...prevFavorites, trackId]
    : prevFavorites.filter((id) => id !== trackId);
  usePlayerStore.setState({ favorites: optimisticFavorites });

  try {
    const db = await initDB();
    if (nextIsFav) {
      await db.put('favorites', { trackId, addedAt: Date.now() });
    } else {
      await db.delete('favorites', trackId);
    }

    import('../services/recommendationEngine')
      .then(({ recommendationEngine }) => recommendationEngine.invalidateCache())
      .catch(() => {});

    return nextIsFav;
  } catch (err) {
    usePlayerStore.setState({ favorites: prevFavorites });
    console.error('Failed to toggle favorite in database, rolling back:', err);
    throw err;
  }
};

const isFavorite = async (trackId: string): Promise<boolean> => {
  const db = await initDB();
  const val = await db.get('favorites', trackId);
  return !!val;
};

const getAllFavorites = async (): Promise<string[]> => {
  const db = await initDB();
  try {
    const favs = await db.getAllFromIndex('favorites', 'addedAt');
    return favs.reverse().map((f) => f.trackId);
  } catch {
    const favs = await db.getAll('favorites');
    return favs.sort((a, b) => b.addedAt - a.addedAt).map((f) => f.trackId);
  }
};

const getFavoriteCount = async (): Promise<number> => {
  const db = await initDB();
  return db.count('favorites');
};

const addHistoryEntry = async (trackId: string): Promise<void> => {
  const db = await initDB();
  const tx = db.transaction('history', 'readwrite');
  const store = tx.objectStore('history');
  await store.add({ trackId, playedAt: Date.now() });

  const count = await store.count();
  if (count > 200) {
    let cursor = await store.index('playedAt').openCursor();
    let toRemove = count - 200;
    while (cursor && toRemove > 0) {
      await cursor.delete();
      toRemove--;
      cursor = await cursor.continue();
    }
  }
  await tx.done;
};

const getPlaybackHistory = async (limit?: number): Promise<HistoryEntry[]> => {
  const db = await initDB();
  if (!limit) {
    const entries = await db.getAllFromIndex('history', 'playedAt');
    return entries.reverse();
  }
  const tx = db.transaction('history', 'readonly');
  let cursor = await tx.store.index('playedAt').openCursor(null, 'prev');
  const results: HistoryEntry[] = [];
  while (cursor && results.length < limit) {
    results.push(cursor.value);
    cursor = await cursor.continue();
  }
  return results;
};

const clearPlaybackHistory = async (): Promise<void> => {
  const db = await initDB();
  await db.clear('history');
};

const clearPlaySessions = async (): Promise<void> => {
  const db = await initDB();
  await db.clear('playSessions');
};

const recordPlaySession = async (session: Omit<PlaySession, 'id'>): Promise<void> => {
  const db = await initDB();
  await db.add('playSessions', session as PlaySession);
};

const getPlaySessionsForTrack = async (trackId: string): Promise<PlaySession[]> => {
  const db = await initDB();
  return db.getAllFromIndex('playSessions', 'trackId', trackId);
};

const getTotalListeningTime = async (): Promise<number> => {
  const db = await initDB();
  let total = 0;
  let cursor = await db.transaction('playSessions', 'readonly').store.openCursor();
  while (cursor) {
    total += cursor.value.duration || 0;
    cursor = await cursor.continue();
  }
  return total;
};

const getTopTracks = async (limit = 10): Promise<Array<{ trackId: string; playCount: number; totalDuration: number }>> => {
  const db = await initDB();
  const statsMap = new Map<string, { playCount: number; totalDuration: number }>();
  let cursor = await db.transaction('playSessions', 'readonly').store.openCursor();
  while (cursor) {
    const s = cursor.value;
    const existing = statsMap.get(s.trackId) || { playCount: 0, totalDuration: 0 };
    existing.playCount++;
    existing.totalDuration += s.duration || 0;
    statsMap.set(s.trackId, existing);
    cursor = await cursor.continue();
  }

  return Array.from(statsMap.entries())
    .map(([trackId, stats]) => ({ trackId, ...stats }))
    .sort((a, b) => b.playCount - a.playCount)
    .slice(0, limit);
};

const addSearchHistoryEntry = async (query: string, resultCount?: number): Promise<void> => {
  const db = await initDB();
  const tx = db.transaction('searchHistory', 'readwrite');
  const store = tx.objectStore('searchHistory');
  await store.add({ query, timestamp: Date.now(), resultCount } as SearchHistoryEntry);

  const count = await store.count();
  if (count > 50) {
    let cursor = await store.index('timestamp').openCursor();
    let toRemove = count - 50;
    while (cursor && toRemove > 0) {
      await cursor.delete();
      toRemove--;
      cursor = await cursor.continue();
    }
  }
  await tx.done;
};

const getSearchHistory = async (limit = 10): Promise<SearchHistoryEntry[]> => {
  const db = await initDB();
  const tx = db.transaction('searchHistory', 'readonly');
  let cursor = await tx.store.index('timestamp').openCursor(null, 'prev');
  const seen = new Map<string, SearchHistoryEntry>();
  while (cursor && seen.size < limit) {
    const key = cursor.value.query.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, cursor.value);
    }
    cursor = await cursor.continue();
  }
  return Array.from(seen.values());
};

const clearSearchHistory = async (): Promise<void> => {
  const db = await initDB();
  await db.clear('searchHistory');
};

const saveUserSettings = async (settings: UserSettings): Promise<void> => {
  const db = await initDB();
  await db.put('settings', { key: 'user_settings', value: settings });
};

const getOnRepeatTracks = async (limit = 20): Promise<Track[]> => {
  const db = await initDB();
  const tx = db.transaction('tracks', 'readonly');
  const index = tx.store.index('playCount');
  let cursor = await index.openCursor(IDBKeyRange.lowerBound(3), 'prev');
  const candidates: Track[] = [];
  const cap = limit * 3;
  while (cursor && candidates.length < cap) {
    candidates.push(cursor.value);
    cursor = await cursor.continue();
  }
  return candidates
    .sort((a, b) => {
      const scoreA = (a.playCount || 0) / ((a.skipCount || 0) + 1);
      const scoreB = (b.playCount || 0) / ((b.skipCount || 0) + 1);
      return scoreB - scoreA;
    })
    .slice(0, limit);
};

const getForgottenGems = async (limit = 20): Promise<Track[]> => {
  const db = await initDB();
  const tx = db.transaction(['favorites', 'tracks'], 'readonly');
  const favorites = await tx.objectStore('favorites').getAll();
  const trackStore = tx.objectStore('tracks');
  const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;

  const matchedTracks = await Promise.all(favorites.map((f) => trackStore.get(f.trackId)));
  return matchedTracks
    .filter((t): t is Track => Boolean(t && (!t.lastPlayedAt || t.lastPlayedAt < thirtyDaysAgo)))
    .sort((a, b) => (a.lastPlayedAt || 0) - (b.lastPlayedAt || 0))
    .slice(0, limit);
};

const getHeavyRotationTracks = async (limit = 20): Promise<Track[]> => {
  const db = await initDB();
  const tx = db.transaction('tracks', 'readonly');
  const index = tx.store.index('totalListenDuration');
  let cursor = await index.openCursor(IDBKeyRange.lowerBound(1), 'prev');
  const results: Track[] = [];
  while (cursor && results.length < limit) {
    results.push(cursor.value);
    cursor = await cursor.continue();
  }
  return results;
};

const getUserSettings = async (): Promise<UserSettings | null> => {
  const db = await initDB();
  const entry = await db.get('settings', 'user_settings');
  return entry ? entry.value : null;
};

const STABLE_LIBRARY_DB_API = {
  saveTrack,
  saveTracksBulk,
  getAllTracks,
  deleteTrack,
  getTrackCount,
  getTracksByArtist,
  getTracksByAlbum,
  getRecentTracksPaginated,
  savePlaylist,
  getAllPlaylists,
  deletePlaylist,
  addTrackToPlaylist,
  removeTrackFromPlaylist,
  toggleFavorite,
  isFavorite,
  getAllFavorites,
  getFavoriteCount,
  addHistoryEntry,
  getPlaybackHistory,
  clearPlaybackHistory,
  recordPlaySession,
  getPlaySessionsForTrack,
  getTotalListeningTime,
  getTopTracks,
  clearPlaySessions,
  getOnRepeatTracks,
  getForgottenGems,
  getHeavyRotationTracks,
  addSearchHistoryEntry,
  getSearchHistory,
  clearSearchHistory,
  saveUserSettings,
  getUserSettings,
};

export const useLibraryDB = () => STABLE_LIBRARY_DB_API;
