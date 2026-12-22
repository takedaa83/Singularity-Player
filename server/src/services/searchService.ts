// Aggregated search service pulling from YouTube, Deezer, and iTunes.

import { searchYouTube } from './youtubeService';
import { fetchWithTimeout } from '../utils/http';

export interface ExternalTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  coverArtUrl: string | null;
  previewUrl: string | null;
  streamUrl: string | null;
  source: 'youtube' | 'deezer' | 'itunes';
  quality: string;
  bitrate: number | null;
  videoId?: string;
}

export class SearchService {
  private static cache = new Map<string, { data: ExternalTrack[]; expiry: number }>();
  private static inFlightSearches = new Map<string, Promise<ExternalTrack[]>>();
  private static CACHE_TTL = 15 * 60 * 1000;
  private static CACHE_MAX_SIZE = 200;

  private static suggestionsCache = new Map<string, { data: string[]; expiry: number }>();
  private static inFlightSuggestions = new Map<string, Promise<string[]>>();
  private static SUGGESTIONS_CACHE_TTL = 2 * 60 * 1000;
  private static MAX_SUGGESTIONS_CACHE = 200;

  private static MAX_QUERY_COUNTS = 500;
  private static cachedTrending: string[] | null = null;
  private static trendingDirty = true;

  public static clearSearchCache(): void {
    this.cache.clear();
    this.suggestionsCache.clear();
  }

  private static normalizeString(str: string): string {
    return (str || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '')
      .trim();
  }

  private static pruneCache(): void {
    const now = Date.now();
    for (const [key, value] of this.cache) {
      if (value.expiry <= now) {
        this.cache.delete(key);
      }
    }
    if (this.cache.size > this.CACHE_MAX_SIZE) {
      const entries = Array.from(this.cache.entries()).sort((a, b) => a[1].expiry - b[1].expiry);
      const toRemove = this.cache.size - this.CACHE_MAX_SIZE;
      for (let i = 0; i < toRemove; i++) {
        this.cache.delete(entries[i][0]);
      }
    }
  }

  private static queryCounts = new Map<string, number>([
    ['pop', 12],
    ['rock', 10],
    ['electronic', 8],
    ['lo-fi', 7],
    ['ed sheeran', 6],
    ['chill', 5],
    ['workout', 4],
    ['taylor swift', 3],
  ]);

  private static recordQuery(raw: string): void {
    const trimmed = raw.trim();
    if (trimmed.length < 2) return;
    const lower = trimmed.toLowerCase().slice(0, 100);
    if (!this.queryCounts.has(lower) && this.queryCounts.size >= this.MAX_QUERY_COUNTS) {
      // Evict the lowest-count entry to keep memory bounded
      let minKey: string | null = null;
      let minCount = Infinity;
      for (const [k, v] of this.queryCounts.entries()) {
        if (v < minCount) {
          minCount = v;
          minKey = k;
        }
      }
      if (minKey !== null) this.queryCounts.delete(minKey);
    }
    this.queryCounts.set(lower, (this.queryCounts.get(lower) || 0) + 1);
    this.trendingDirty = true;
  }

  public static getTrendingSearches(): string[] {
    if (!this.trendingDirty && this.cachedTrending) {
      return this.cachedTrending;
    }
    this.cachedTrending = Array.from(this.queryCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([query]) => query)
      .slice(0, 8);
    this.trendingDirty = false;
    return this.cachedTrending;
  }

  public static async search(query: string): Promise<ExternalTrack[]> {
    this.recordQuery(query);

    const cacheKey = this.normalizeString(query);
    if (!cacheKey) return [];

    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiry > Date.now()) {
      return cached.data;
    }

    const pending = this.inFlightSearches.get(cacheKey);
    if (pending) return pending;

    const promise = (async () => {
      try {
        const settled = await Promise.allSettled([
          this.fetchYouTube(query),
          this.fetchDeezer(query),
          this.fetchITunes(query),
        ]);

        const youtubeResults = settled[0].status === 'fulfilled' ? settled[0].value : [];
        const deezerResults = settled[1].status === 'fulfilled' ? settled[1].value : [];
        const itunesResults = settled[2].status === 'fulfilled' ? settled[2].value : [];

        const aggregated = this.mergeAndDeduplicate(youtubeResults, deezerResults, itunesResults);

        this.pruneCache();
        this.cache.set(cacheKey, {
          data: aggregated,
          expiry: Date.now() + this.CACHE_TTL,
        });

        return aggregated;
      } catch (error) {
        console.error('Error executing aggregated search:', error);
        return [];
      } finally {
        this.inFlightSearches.delete(cacheKey);
      }
    })();

    this.inFlightSearches.set(cacheKey, promise);
    return promise;
  }

  public static async getSuggestions(query: string): Promise<string[]> {
    if (!query || query.trim().length < 2) return [];

    const cacheKey = this.normalizeString(query);
    if (!cacheKey) return [];

    const cached = this.suggestionsCache.get(cacheKey);
    if (cached && cached.expiry > Date.now()) {
      return cached.data;
    }

    const pending = this.inFlightSuggestions.get(cacheKey);
    if (pending) return pending;

    const promise = (async () => {
      try {
        const res = await fetchWithTimeout(
          `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=5`,
          {},
          5000
        );
        if (!res.ok) return [];
        const json = (await res.json()) as any;
        if (json && Array.isArray(json.data)) {
          const suggestions = new Set<string>();
          for (const item of json.data) {
            if (typeof item?.title === 'string' && item.title.trim()) {
              suggestions.add(item.title);
            }
            if (suggestions.size >= 5) break;
          }
          const result = Array.from(suggestions);
          if (this.suggestionsCache.size >= this.MAX_SUGGESTIONS_CACHE) {
            const oldest = this.suggestionsCache.keys().next().value;
            if (oldest !== undefined) this.suggestionsCache.delete(oldest);
          }
          this.suggestionsCache.set(cacheKey, {
            data: result,
            expiry: Date.now() + this.SUGGESTIONS_CACHE_TTL,
          });
          return result;
        }
      } catch (e: any) {
        if (e?.name !== 'AbortError' && e?.name !== 'TimeoutError') {
          console.error('Error fetching suggestions:', e);
        }
      } finally {
        this.inFlightSuggestions.delete(cacheKey);
      }
      return [];
    })();

    this.inFlightSuggestions.set(cacheKey, promise);
    return promise;
  }

  private static async fetchYouTube(query: string): Promise<ExternalTrack[]> {
    try {
      const results = await searchYouTube(query);
      return results.map((item) => ({
        id: `yt-${item.videoId}`,
        title: item.title,
        artist: item.artist,
        album: item.album,
        duration: item.duration,
        coverArtUrl: item.coverArtUrl,
        previewUrl: null,
        streamUrl: `/api/yt/stream/${item.videoId}`,
        source: 'youtube' as const,
        quality: 'YouTube Audio (Full)',
        bitrate: null,
        videoId: item.videoId,
      }));
    } catch (e) {
      console.error('YouTube search error:', e);
      return [];
    }
  }

  private static async fetchDeezer(query: string): Promise<ExternalTrack[]> {
    try {
      const url = `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=15`;
      const res = await fetchWithTimeout(url, {}, 7000);
      if (!res.ok) return [];
      const json = (await res.json()) as any;
      if (!json || !Array.isArray(json.data)) return [];

      return json.data.map((item: any) => ({
        id: `deezer-${item.id}`,
        title: item.title,
        artist: item.artist?.name || 'Unknown Artist',
        album: item.album?.title || 'Single',
        duration: item.duration || 0,
        coverArtUrl: item.album?.cover_medium || item.album?.cover_big || null,
        previewUrl: item.preview || null,
        streamUrl: item.preview || null,
        source: 'deezer' as const,
        quality: '128kbps MP3 (30s Preview)',
        bitrate: 128,
      }));
    } catch (e) {
      console.error('Deezer search error:', e);
      return [];
    }
  }

  private static async fetchITunes(query: string): Promise<ExternalTrack[]> {
    try {
      const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&limit=15`;
      const res = await fetchWithTimeout(url, {}, 7000);
      if (!res.ok) return [];
      const json = (await res.json()) as any;
      if (!json || !Array.isArray(json.results)) return [];

      return json.results.map((item: any) => {
        let artwork = item.artworkUrl100 || null;
        if (artwork) {
          artwork = artwork.replace('100x100bb.jpg', '1000x1000bb.jpg');
        }

        return {
          id: `itunes-${item.trackId}`,
          title: item.trackName,
          artist: item.artistName,
          album: item.collectionName || 'Single',
          duration: Math.round((item.trackTimeMillis || 0) / 1000),
          coverArtUrl: artwork,
          previewUrl: item.previewUrl || null,
          streamUrl: item.previewUrl || null,
          source: 'itunes' as const,
          quality: 'AAC 256kbps (30s Preview)',
          bitrate: 256,
        };
      });
    } catch (e) {
      console.error('iTunes search error:', e);
      return [];
    }
  }

  private static mergeAndDeduplicate(
    youtube: ExternalTrack[],
    deezer: ExternalTrack[],
    itunes: ExternalTrack[]
  ): ExternalTrack[] {
    const list = [...youtube, ...deezer, ...itunes];
    const seen = new Map<string, number>();
    const results: ExternalTrack[] = [];

    for (const track of list) {
      const normTitle = this.normalizeString(track.title);
      const normArtist = this.normalizeString(track.artist);
      const key = `${normTitle}_${normArtist}`;

      const existingIdx = seen.get(key);
      if (existingIdx === undefined) {
        seen.set(key, results.length);
        results.push(track);
      } else if (track.source === 'youtube' && results[existingIdx].source !== 'youtube') {
        results[existingIdx] = track;
      }
    }

    return results;
  }
}
