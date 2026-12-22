import * as crypto from 'crypto';
import * as path from 'path';
import * as fsPromises from 'fs/promises';
import { getYouTubeTranscript, searchYouTube } from './youtubeService';
import { fetchWithTimeout } from '../utils/http';

export interface LyricsResult {
  syncedLyrics: string | null;  // LRC or TTML format with timestamps
  plainLyrics: string | null;   // Plain text lyrics
  ttml?: string | null;         // Full Timed Text Markup Language XML with syllable spans
  isSyllableSynced?: boolean;   // True if syllable/word precision is present
  isWordSynced?: boolean;       // True if word precision is present
  provider?: string;            // Provider identifier
  cacheVersion?: number;        // Schema version to invalidate poisoned legacy cache entries
  translations?: Record<string, string> | null; // Multi-language translations
  romanization?: string | null; // Romaji / Pinyin transliterated text
  trackName: string;
  artistName: string;
  albumName: string;
  duration: number;
}

import { getLyricsDir } from '../utils/paths';

const LYRICS_DIR = getLyricsDir();
const CACHE_VERSION = 4; // v4 strips leadingSilence offset from boidu TTML for exact vocal sync
const DISK_HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const DISK_MISS_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_DISK_CACHE_FILES = 1000;
const inFlightLyrics = new Map<string, Promise<LyricsResult | null>>();

function normalizeMatchText(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getPrimaryArtist(artist: string): string {
  return artist
    .split(/\s*(?:,|&|\/|\bx\b|\bfeat\.?\b|\bft\.?\b|\bwith\b)\s*/i)[0]
    ?.trim() || artist.trim();
}

function isGoodTrackMatch(
  reqTrack: string,
  reqArtist: string,
  candTrack?: string,
  candArtist?: string
): boolean {
  if (!candTrack || !candArtist) return false;
  const rt = normalizeMatchText(cleanSearchString(reqTrack) || reqTrack);
  const ct = normalizeMatchText(cleanSearchString(candTrack) || candTrack);
  if (!rt || !ct) return false;

  const titleMatch =
    rt === ct ||
    ct.includes(rt) ||
    rt.includes(ct) ||
    (() => {
      const rWords = rt.split(' ').filter((w) => w.length > 1);
      const cWords = new Set(ct.split(' ').filter((w) => w.length > 1));
      if (rWords.length === 0 || cWords.size === 0) return false;
      const overlap = rWords.filter((w) => cWords.has(w)).length;
      return overlap / rWords.length >= 0.6;
    })();
  if (!titleMatch) return false;

  const ra = normalizeMatchText(getPrimaryArtist(cleanSearchString(reqArtist) || reqArtist));
  const ca = normalizeMatchText(candArtist);
  if (!ra || !ca) return false;
  if (ca.includes(ra) || ra.includes(ca)) return true;

  const raTokens = ra.split(' ').filter((w) => w.length > 1);
  if (raTokens.length === 0) return false;
  const caSet = new Set(ca.split(' ').filter((w) => w.length > 1));
  const artistOverlap = raTokens.filter((w) => caSet.has(w)).length;
  return artistOverlap / raTokens.length >= 0.5;
}

function parseTtmlTimeSec(ts: string): number {
  const s = ts.trim();
  if (s.endsWith('ms')) return parseFloat(s.slice(0, -2)) / 1000;
  if (s.endsWith('s') && !s.includes(':')) return parseFloat(s.slice(0, -1));
  const parts = s.split(':').map(Number);
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
}

function formatTtmlTimeSec(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  const sStr = s.toFixed(3).padStart(6, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${sStr}`;
  if (m > 0) return `${m}:${sStr}`;
  return s.toFixed(3);
}

/**
 * Apple Music / Better Lyrics TTML occasionally includes a non-zero `leadingSilence`
 * attribute (e.g. `leadingSilence="1.560"`), which shifts `<p>`/`<span>` timestamps
 * ahead of standard audio. Subtract it safely when present and positive.
 */
function normalizeTtmlLeadingSilence(ttml: string): string {
  const lsMatch = ttml.match(/\bleadingSilence="([^"]+)"/i);
  if (!lsMatch) return ttml;
  const leadingSec = parseFloat(lsMatch[1]);
  if (!Number.isFinite(leadingSec) || leadingSec <= 0.05 || leadingSec > 15) return ttml;

  const adjusted = ttml
    .replace(/\b(begin|end)="([^"]+)"/gi, (_full, attr: string, val: string) => {
      const sec = parseTtmlTimeSec(val);
      return `${attr}="${formatTtmlTimeSec(sec - leadingSec)}"`;
    })
    .replace(/\bleadingSilence="[^"]+"/i, 'leadingSilence="0"');
  return adjusted;
}

function ttmlToLrcAndPlain(ttml: string): { lrc: string | null; plain: string | null } {
  const lrcLines: string[] = [];
  const plainLines: string[] = [];
  const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let match: RegExpExecArray | null;
  while ((match = pRegex.exec(ttml)) !== null) {
    const attrs = match[1];
    const inner = match[2];
    const beginMatch = attrs.match(/\bbegin="([^"]+)"/i);
    const text = inner
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    plainLines.push(text);
    if (beginMatch) {
      const sec = parseTtmlTimeSec(beginMatch[1]);
      lrcLines.push(`[${formatLrcMs(Math.round(sec * 1000))}]${text}`);
    }
  }
  return {
    lrc: lrcLines.length > 0 ? lrcLines.join('\n') : null,
    plain: plainLines.length > 0 ? plainLines.join('\n') : null,
  };
}

function isLatinText(text: string | null | undefined): boolean {
  if (!text) return false;
  const cleaned = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[\d+:\d+(?:[.:]\d+)?\]/g, ' ')
    .replace(/\[[a-z]+:[^\]]*\]/gi, ' ');
  const allLetters = cleaned.match(/\p{L}/gu);
  if (!allLetters || allLetters.length < 6) return false;
  const latinLetters = cleaned.match(/[A-Za-z]/g);
  return (latinLetters ? latinLetters.length : 0) / allLetters.length >= 0.7;
}

function scoreLyricsResult(result: LyricsResult): number {
  const hasNativeWordSync =
    Boolean(result.isSyllableSynced) ||
    Boolean(result.ttml && result.ttml.includes('<span')) ||
    Boolean(result.syncedLyrics && /<\d+:\d+/.test(result.syncedLyrics));
  const hasLineSync = Boolean(
    (result.syncedLyrics && (/\[\d+:\d+/.test(result.syncedLyrics) || result.syncedLyrics.includes('begin='))) ||
      (result.ttml && result.ttml.includes('<p'))
  );
  const syncTier = hasNativeWordSync
    ? 3
    : hasLineSync
      ? 2
      : result.plainLyrics && result.plainLyrics.trim().length > 0
        ? 1
        : 0;
  if (syncTier === 0) return 0;

  // Strongly prioritize English / Latin-script (incl. Romanized) lyrics first,
  // with other scripts (Gurmukhi, Devanagari, CJK, Arabic, etc.) as second priority.
  const sampleText = result.plainLyrics || result.syncedLyrics || result.ttml || '';
  const latinBonus = isLatinText(sampleText) ? 10 : 0;
  return latinBonus + syncTier;
}

function isValidMusixmatchToken(token: unknown): token is string {
  if (typeof token !== 'string') return false;
  const trimmed = token.trim();
  if (trimmed.length < 20) return false;
  if (/^0+$/.test(trimmed)) return false;
  if (new Set(trimmed).size <= 2) return false;
  return true;
}

function normalizeLyricsKey(track: string, artist: string): string {
  return `${track.toLowerCase().trim()}::${artist.toLowerCase().trim()}`;
}

function getLyricsFileHash(track: string, artist: string): string {
  return crypto
    .createHash('md5')
    .update(normalizeLyricsKey(track, artist))
    .digest('hex');
}

async function pruneLyricsDiskCache(): Promise<void> {
  try {
    const files = await fsPromises.readdir(LYRICS_DIR);
    const jsonFiles = files.filter((f) => f.endsWith('.json'));
    if (jsonFiles.length <= MAX_DISK_CACHE_FILES) return;

    const entries = await Promise.all(
      jsonFiles.map(async (f) => {
        const fp = path.join(LYRICS_DIR, f);
        try {
          const stat = await fsPromises.stat(fp);
          return { fp, mtime: stat.mtimeMs };
        } catch {
          return null;
        }
      })
    );
    const valid = entries.filter((e): e is { fp: string; mtime: number } => e !== null);
    valid.sort((a, b) => a.mtime - b.mtime);
    const toDelete = valid.slice(0, Math.max(0, valid.length - Math.floor(MAX_DISK_CACHE_FILES * 0.85)));
    await Promise.all(toDelete.map((e) => fsPromises.unlink(e.fp).catch(() => {})));
  } catch {}
}

async function getLyricsFromDisk(track: string, artist: string): Promise<LyricsResult | null | undefined> {
  try {
    const hash = getLyricsFileHash(track, artist);
    const filePath = path.join(LYRICS_DIR, `${hash}.json`);
    const stats = await fsPromises.stat(filePath);
    const content = await fsPromises.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(content) as LyricsResult | null;
    const ttl = parsed === null ? DISK_MISS_TTL_MS : DISK_HIT_TTL_MS;
    if (Date.now() - stats.mtimeMs > ttl) {
      await fsPromises.unlink(filePath).catch(() => {});
      return undefined;
    }
    if (parsed !== null && parsed.provider !== 'manual' && parsed.cacheVersion !== CACHE_VERSION) {
      await fsPromises.unlink(filePath).catch(() => {});
      return undefined;
    }
    return parsed;
  } catch (e: any) {
    if (e?.code !== 'ENOENT') {
      console.error('[LyricsService] Error reading lyrics from disk:', e);
    }
  }
  return undefined;
}

async function saveLyricsToDisk(track: string, artist: string, data: LyricsResult | null): Promise<void> {
  try {
    const hash = getLyricsFileHash(track, artist);
    const filePath = path.join(LYRICS_DIR, `${hash}.json`);
    const payload = data ? { ...data, cacheVersion: CACHE_VERSION } : null;
    await fsPromises.writeFile(filePath, JSON.stringify(payload), 'utf-8');
    void pruneLyricsDiskCache();
  } catch (e) {
    console.error('[LyricsService] Error writing lyrics to disk:', e);
  }
}

class LyricsCache {
  private cache = new Map<string, { data: LyricsResult | null; expiry: number }>();
  private TTL = 60 * 60 * 1000; // 1 hour
  private MAX_SIZE = 500;

  private makeKey(track: string, artist: string): string {
    return normalizeLyricsKey(track, artist);
  }

  get(track: string, artist: string): LyricsResult | null | undefined {
    const key = this.makeKey(track, artist);
    const entry = this.cache.get(key);
    if (!entry) return undefined; // cache miss
    if (entry.expiry < Date.now()) {
      this.cache.delete(key);
      return undefined;
    }
    return entry.data; // may be null ("no lyrics found" is cached too)
  }

  set(track: string, artist: string, data: LyricsResult | null): void {
    if (this.cache.size >= this.MAX_SIZE) {
      // Evict oldest
      const oldest = this.cache.keys().next().value;
      if (oldest) this.cache.delete(oldest);
    }
    const key = this.makeKey(track, artist);
    this.cache.set(key, { data, expiry: Date.now() + this.TTL });
  }

  clear(): void {
    this.cache.clear();
  }
}

const lyricsCache = new LyricsCache();

class AppleTokenManager {
  private cachedToken: string | null = null;
  private tokenExpiry = 0;

  async getToken(): Promise<string | null> {
    const now = Date.now();
    if (this.cachedToken && now < this.tokenExpiry) {
      return this.cachedToken;
    }

    try {
      console.log('[LyricsService] Fetching new Apple Music developer token...');
      const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
      const pageUrls = ['https://music.apple.com/us/browse', 'https://beta.music.apple.com'];

      let token: string | null = null;
      for (const pageUrl of pageUrls) {
        if (token) break;
        const origin = new URL(pageUrl).origin;
        let pageBody = '';
        try {
          const pageRes = await fetchWithTimeout(pageUrl, { headers: { 'User-Agent': ua } }, 5000);
          if (!pageRes.ok) continue;
          pageBody = await pageRes.text();
        } catch {
          continue;
        }

        const scriptMatches = Array.from(
          new Set(Array.from(pageBody.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)).map((m) => m[1]))
        ).slice(0, 6);
        const fallbackMatches = Array.from(
          pageBody.matchAll(/\/assets\/(index|web-player|main|app)~?[^/"]+\.js/g)
        ).map((m) => m[0]);
        const candidates = Array.from(new Set([...scriptMatches, ...fallbackMatches])).slice(0, 6);

        for (const indexJsUri of candidates) {
          try {
            const jsRes = await fetchWithTimeout(`${origin}${indexJsUri}`, { headers: { 'User-Agent': ua } }, 5000);
            if (!jsRes.ok) continue;
            const jsBody = await jsRes.text();
            const jwtMatches = Array.from(
              new Set(jsBody.match(/eyJ[a-zA-Z0-9_-]{20,}\.[a-zA-Z0-9_-]{20,}\.[a-zA-Z0-9_-]{20,}/g) || [])
            );
            for (const candidateJwt of jwtMatches) {
              try {
                const payloadPart = candidateJwt.split('.')[1];
                const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
                if (
                  payload &&
                  (payload.iss === 'AMPWebPlay' || Array.isArray(payload.root_https_origin)) &&
                  (!payload.exp || payload.exp * 1000 > Date.now() + 60_000)
                ) {
                  token = candidateJwt;
                  break;
                }
              } catch {
                // Skip non-JSON JWT candidates
              }
            }
            if (token) break;
          } catch {
            // Try next bundle
          }
        }
      }

      if (!token) {
        console.warn('[LyricsService] Could not extract valid Apple Music token from web JS, skipping Apple Music.');
        return null;
      }

      this.cachedToken = token;
      this.tokenExpiry = now + 24 * 60 * 60 * 1000; // 24 hours validity
      console.log('[LyricsService] Successfully fetched Apple Music developer token');
      return token;
    } catch (e: any) {
      console.warn('[LyricsService] Error fetching Apple Music developer token:', e?.message || e);
      return null;
    }
  }

  clearToken() {
    this.cachedToken = null;
    this.tokenExpiry = 0;
  }
}

const appleTokenManager = new AppleTokenManager();

function cleanSearchString(str: string): string {
  return str
    .replace(/\s*\|\|.*$/g, '') // strip double pipe suffixes like "|| Cover || Kabir Singh"
    .replace(/\s*\|\s*.*$/g, '') // strip single pipe suffixes like "| T-Series"
    .replace(/\s*-\s*cover.*$/gi, '')
    .replace(/\s*\(from\s+["'].*?["']\)/gi, '')
    .replace(/\s*\(from\s+.*?\)/gi, '')
    .replace(/\s*\[from\s+.*?\]/gi, '')
    .replace(/\s*-\s*from\s+.*?$/gi, '')
    .replace(/\s*\(feat\..*?\)/gi, '')
    .replace(/\s*\(ft\..*?\)/gi, '')
    .replace(/\s*feat\..*/gi, '')
    .replace(/\s*ft\..*/gi, '')
    .replace(/\s*\(.*?official.*?\)/gi, '')
    .replace(/\s*\[.*?official.*?\]/gi, '')
    .replace(/\s*\(.*?video.*?\)/gi, '')
    .replace(/\s*\[.*?video.*?\]/gi, '')
    .replace(/\s*\(.*?audio.*?\)/gi, '')
    .replace(/\s*\[.*?audio.*?\]/gi, '')
    .replace(/\s*\(.*?lyrics?.*?\)/gi, '')
    .replace(/\s*\[.*?lyrics?.*?\]/gi, '')
    .replace(/\s*\(full\s+song.*?\)/gi, '')
    .replace(/\s*\(remaster(ed)?.*?\)/gi, '')
    .replace(/\s*\(cover\)/gi, '')
    .replace(/\s*\[cover\]/gi, '')
    .replace(/\s*\(live.*?\)/gi, '')
    .replace(/\s*\[live.*?\]/gi, '')
    .replace(/\s*\(slowed\s*(\+|\&)?\s*reverb\)/gi, '')
    .replace(/\s*\(sped\s*up\)/gi, '')
    .replace(/\s*【.*?】/g, '')
    .trim();
}

function formatLrcMs(timeMs: number): string {
  const totalSeconds = timeMs / 1000;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  const centiseconds = Math.floor((timeMs % 1000) / 10);
  return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}.${centiseconds.toString().padStart(2, '0')}`;
}

async function fetchAppleMusicLyrics(trackName: string, artistName: string, retryCount = 0): Promise<LyricsResult | null> {
  if (retryCount > 1) return null;
  try {
    const token = await appleTokenManager.getToken();
    if (!token) return null;

    const cleanedTitle = cleanSearchString(trackName);
    const cleanedArtist = cleanSearchString(artistName);
    const primaryArtist = getPrimaryArtist(cleanedArtist);

    console.log(`[LyricsService] Searching Apple Music Catalog for: ${cleanedArtist} - ${cleanedTitle}`);
    const query = encodeURIComponent(`${primaryArtist} ${cleanedTitle}`);
    const searchUrl = `https://amp-api.music.apple.com/v1/catalog/us/search?term=${query}&types=songs&limit=5&l=en-US&platform=web`;

    const searchRes = await fetchWithTimeout(searchUrl, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Origin': 'https://music.apple.com',
        'Referer': 'https://music.apple.com/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept': 'application/json'
      }
    }, 5000);

    if (searchRes.status === 401) {
      console.warn('[LyricsService] Apple Music search unauthorized (401), clearing token and retrying...');
      appleTokenManager.clearToken();
      return fetchAppleMusicLyrics(trackName, artistName, retryCount + 1);
    }

    if (!searchRes.ok) {
      console.warn(`[LyricsService] Apple Music catalog search returned status ${searchRes.status}`);
      return null;
    }

    const searchJson = await searchRes.json() as any;
    const songs = searchJson?.results?.songs?.data || [];
    if (songs.length === 0) {
      console.log('[LyricsService] Apple Music: No matching tracks found.');
      return null;
    }

    const matchingSongs = songs.filter((s: any) =>
      isGoodTrackMatch(trackName, artistName, s?.attributes?.name, s?.attributes?.artistName)
    );
    if (matchingSongs.length === 0) {
      console.log('[LyricsService] Apple Music: No song passed title/artist match check.');
      return null;
    }

    const bestSong = matchingSongs[0];
    const trackId = bestSong.id;
    const attr = bestSong.attributes || {};
    const albumName = attr.albumName || '';
    const duration = attr.durationInMillis ? attr.durationInMillis / 1000 : 0;

    console.log(`[LyricsService] Apple Music found track ID: ${trackId} (${attr.artistName} - ${attr.name})`);

    console.log(`[LyricsService] Querying lyrics.paxsenix.org for track ID: ${trackId}`);
    const lyricsRes = await fetchWithTimeout(`https://lyrics.paxsenix.org/apple-music/lyrics?id=${trackId}`, {
      headers: {
        'User-Agent': 'Singularity Music Player/3.0'
      }
    }, 6000);

    if (!lyricsRes.ok) {
      console.warn(`[LyricsService] Paxsenix lyrics fetch returned status ${lyricsRes.status}`);
      return null;
    }

    const lyricsJson = await lyricsRes.json() as any;
    const rawTtml =
      typeof lyricsJson.ttmlContent === 'string' && lyricsJson.ttmlContent.includes('<tt')
        ? lyricsJson.ttmlContent
        : typeof lyricsJson.ttml === 'string' && lyricsJson.ttml.includes('<tt')
          ? lyricsJson.ttml
          : null;
    const ttml = rawTtml;
    let plainLyrics: string | null = typeof lyricsJson.plain === 'string' ? lyricsJson.plain : null;
    let syncedLyrics: string | null = null;
    const isNativeWordOrSyllable =
      lyricsJson.type === 'Syllable' ||
      lyricsJson.type === 'Word' ||
      Boolean(ttml && ttml.includes('<span'));

    // Prefer LRC/ELRC string for syncedLyrics (compatible with MobileFullscreenPlayer too)
    // while keeping full XML in ttml (used by LyricsPanel for multi-singer & syllable sync).
    if (typeof lyricsJson.elrcMultiPerson === 'string' && lyricsJson.elrcMultiPerson.trim()) {
      syncedLyrics = lyricsJson.elrcMultiPerson;
    } else if (typeof lyricsJson.elrc === 'string' && lyricsJson.elrc.trim()) {
      syncedLyrics = lyricsJson.elrc;
    } else if (typeof lyricsJson.lrc === 'string' && lyricsJson.lrc.trim()) {
      syncedLyrics = lyricsJson.lrc;
    } else if (Array.isArray(lyricsJson.content) && lyricsJson.content.length > 0) {
      const lrcLines: string[] = [];
      const plainLines: string[] = [];

      for (const line of lyricsJson.content) {
        const timeMs = line.timestamp || 0;
        const timeStr = formatLrcMs(timeMs);
        let agentPrefix = '';
        if (line.background) agentPrefix = '{bg}';
        else if (line.oppositeTurn) agentPrefix = '{agent:v2}';

        if (Array.isArray(line.text) && line.text.length > 1) {
          let lineStr = `[${timeStr}]${agentPrefix}`;
          let plainStr = '';
          for (const w of line.text) {
            const wTimeMs = w.timestamp !== undefined ? w.timestamp : timeMs;
            const wTimeStr = formatLrcMs(wTimeMs);
            const wText = w.text || '';
            lineStr += `<${wTimeStr}>${wText}${w.part ? '' : ' '}`;
            plainStr += wText + (w.part ? '' : ' ');
          }
          lrcLines.push(lineStr.trimEnd());
          plainLines.push(plainStr.trimEnd());
        } else if (Array.isArray(line.text) && line.text.length === 1 && typeof line.text[0]?.text === 'string') {
          const singleText = line.text[0].text.trim();
          if (singleText) {
            lrcLines.push(`[${timeStr}]${agentPrefix}${singleText}`);
            plainLines.push(singleText);
          }
        } else if (typeof line.text === 'string' && line.text.trim()) {
          lrcLines.push(`[${timeStr}]${agentPrefix}${line.text.trim()}`);
          plainLines.push(line.text.trim());
        }
      }

      syncedLyrics = lrcLines.join('\n') || null;
      if (!plainLyrics && plainLines.length > 0) {
        plainLyrics = plainLines.join('\n');
      }
    }

    if (!plainLyrics && Array.isArray(lyricsJson.content)) {
      const lines = lyricsJson.content
        .map((line: any) =>
          Array.isArray(line.text)
            ? line.text.map((w: any) => (w.text || '') + (w.part ? '' : ' ')).join('').trim()
            : typeof line.text === 'string'
              ? line.text.trim()
              : ''
        )
        .filter(Boolean);
      if (lines.length > 0) plainLyrics = lines.join('\n');
    }

    if (!syncedLyrics && !plainLyrics && !ttml) {
      return null;
    }

    return {
      syncedLyrics: syncedLyrics || ttml,
      plainLyrics,
      ttml,
      isSyllableSynced: Boolean(ttml && ttml.includes('<span')),
      isWordSynced: isNativeWordOrSyllable || Boolean(syncedLyrics && /<\d+:\d+/.test(syncedLyrics)),
      provider: 'apple-music',
      trackName: attr.name || trackName,
      artistName: attr.artistName || artistName,
      albumName,
      duration,
    };
  } catch (error) {
    console.error('[LyricsService] Error in fetchAppleMusicLyrics:', error);
    return null;
  }
}

let musixmatchToken: string | null = null;
let musixmatchTokenExpiry = 0;

async function getMusixmatchToken(): Promise<string | null> {
  const now = Math.floor(Date.now() / 1000);
  if (musixmatchToken && now < musixmatchTokenExpiry) {
    return musixmatchToken;
  }

  try {
    console.log('[LyricsService] Fetching new Musixmatch token...');
    const t = Date.now().toString();
    const url = `https://apic-desktop.musixmatch.com/ws/1.1/token.get?app_id=web-desktop-app-v1.0&user_language=en&t=${t}`;
    
    const res = await fetchWithTimeout(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Musixmatch/0.19.4 Chrome/58.0.3029.110 Electron/1.7.6 Safari/537.36',
        'Cookie': 'AWSELB=0; AWSELBCORS=0',
      }
    }, 5000);

    if (!res.ok) throw new Error(`HTTP error ${res.status}`);
    const data = await res.json() as any;
    const header = data?.message?.header;
    if (header?.status_code !== 200) {
      throw new Error(`Musixmatch error status ${header?.status_code}`);
    }

    const token = data?.message?.body?.user_token;
    if (isValidMusixmatchToken(token)) {
      musixmatchToken = token;
      musixmatchTokenExpiry = now + 600; // 10 minutes cache
      return token;
    }
    console.warn('[LyricsService] Musixmatch returned placeholder/invalid token, skipping Musixmatch.');
  } catch (e) {
    console.error('[LyricsService] Failed to get Musixmatch token:', e);
  }
  return null;
}

function formatLrcTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = Math.floor(seconds % 60);
  const milliseconds = Math.floor((seconds % 1) * 100);
  return `${minutes.toString().padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}.${milliseconds.toString().padStart(2, '0')}`;
}

async function fetchMusixmatchLyrics(trackName: string, artistName: string): Promise<LyricsResult | null> {
  try {
    const token = await getMusixmatchToken();
    if (!token) return null;

    console.log(`[LyricsService] Querying Musixmatch track search for: ${artistName} - ${trackName}`);
    const t = Date.now().toString();
    const searchParams = new URLSearchParams({
      q: `${artistName} ${trackName}`,
      page_size: '5',
      page: '1',
      app_id: 'web-desktop-app-v1.0',
      usertoken: token,
      t: t,
    });

    const searchRes = await fetchWithTimeout(`https://apic-desktop.musixmatch.com/ws/1.1/track.search?${searchParams.toString()}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Musixmatch/0.19.4 Chrome/58.0.3029.110 Electron/1.7.6 Safari/537.36',
        'Cookie': 'AWSELB=0; AWSELBCORS=0',
      }
    }, 5000);

    if (!searchRes.ok) return null;
    const searchJson = await searchRes.json() as any;
    const header = searchJson?.message?.header;
    if (header?.status_code !== 200) {
      console.warn(`[LyricsService] Musixmatch search failed with code: ${header?.status_code}`);
      return null;
    }

    const trackList = searchJson?.message?.body?.track_list || [];
    if (trackList.length === 0) {
      console.log('[LyricsService] Musixmatch: No matching tracks found.');
      return null;
    }

    const matchedEntry = trackList.find((item: any) =>
      isGoodTrackMatch(trackName, artistName, item?.track?.track_name, item?.track?.artist_name)
    );
    const bestTrack = matchedEntry?.track;
    if (!bestTrack) {
      console.log('[LyricsService] Musixmatch: No track passed title/artist match check.');
      return null;
    }

    const trackId = bestTrack.track_id;
    const commontrackId = bestTrack.commontrack_id;
    const albumName = bestTrack.album_name || '';
    const duration = bestTrack.track_length || 0;

    console.log(`[LyricsService] Musixmatch found track_id: ${trackId}, commontrack_id: ${commontrackId}`);

    let syncedLyrics: string | null = null;
    let plainLyrics: string | null = null;

    const mxHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Musixmatch/0.19.4 Chrome/58.0.3029.110 Electron/1.7.6 Safari/537.36',
      'Cookie': 'AWSELB=0; AWSELBCORS=0',
    };

    const richsyncParams = new URLSearchParams({
      track_id: trackId.toString(),
      app_id: 'web-desktop-app-v1.0',
      usertoken: token,
      t: Date.now().toString(),
    });
    const subtitleParams = new URLSearchParams({
      track_id: trackId.toString(),
      subtitle_format: 'lrc',
      app_id: 'web-desktop-app-v1.0',
      usertoken: token,
      t: Date.now().toString(),
    });
    const plainParams = new URLSearchParams({
      track_id: trackId.toString(),
      app_id: 'web-desktop-app-v1.0',
      usertoken: token,
      t: Date.now().toString(),
    });

    const [richsyncResult, subtitleResult, plainResult] = await Promise.allSettled([
      fetchWithTimeout(`https://apic-desktop.musixmatch.com/ws/1.1/track.richsync.get?${richsyncParams.toString()}`, { headers: mxHeaders }, 5000),
      fetchWithTimeout(`https://apic-desktop.musixmatch.com/ws/1.1/track.subtitle.get?${subtitleParams.toString()}`, { headers: mxHeaders }, 5000),
      fetchWithTimeout(`https://apic-desktop.musixmatch.com/ws/1.1/track.lyrics.get?${plainParams.toString()}`, { headers: mxHeaders }, 5000),
    ]);

    if (richsyncResult.status === 'fulfilled' && richsyncResult.value.ok) {
      try {
        const richsyncJson = await richsyncResult.value.json() as any;
        if (richsyncJson?.message?.header?.status_code === 200) {
          const richsyncBodyRaw = richsyncJson?.message?.body?.richsync?.richsync_body;
          if (richsyncBodyRaw) {
            const richsyncData = JSON.parse(richsyncBodyRaw);
            let lrcStr = '';
            for (const line of richsyncData) {
              lrcStr += `[${formatLrcTime(line.ts)}] `;
              for (const word of line.l) {
                const wordTime = formatLrcTime(line.ts + word.o);
                lrcStr += `<${wordTime}> ${word.c} `;
              }
              lrcStr += '\n';
            }
            syncedLyrics = lrcStr;
          }
        }
      } catch (richsyncErr) {
        console.warn('[LyricsService] Musixmatch richsync parse failed:', richsyncErr);
      }
    }

    if (!syncedLyrics && subtitleResult.status === 'fulfilled' && subtitleResult.value.ok) {
      try {
        const subtitleJson = await subtitleResult.value.json() as any;
        if (subtitleJson?.message?.header?.status_code === 200) {
          syncedLyrics = subtitleJson?.message?.body?.subtitle?.subtitle_body || null;
        }
      } catch (subErr) {
        console.warn('[LyricsService] Musixmatch subtitle parse failed:', subErr);
      }
    }

    if (plainResult.status === 'fulfilled' && plainResult.value.ok) {
      try {
        const plainJson = await plainResult.value.json() as any;
        if (plainJson?.message?.header?.status_code === 200) {
          plainLyrics = plainJson?.message?.body?.lyrics?.lyrics_body || null;
          if (plainLyrics) {
            plainLyrics = plainLyrics.replace(/\*\*\*\*\*\*\* This Lyrics is NOT for Commercial use \*\*\*\*\*\*\*/g, '').trim();
            plainLyrics = plainLyrics.replace(/\(\d+\)\s*$/g, '').trim();
          }
        }
      } catch (plainErr) {
        console.warn('[LyricsService] Musixmatch plain lyrics parse failed:', plainErr);
      }
    }

    if (!syncedLyrics && !plainLyrics) return null;

    return {
      syncedLyrics,
      plainLyrics,
      isWordSynced: Boolean(syncedLyrics && /<\d+:\d+/.test(syncedLyrics)),
      provider: 'musixmatch',
      trackName: bestTrack.track_name || trackName,
      artistName: bestTrack.artist_name || artistName,
      albumName,
      duration,
    };
  } catch (error) {
    console.error('[LyricsService] Error in fetchMusixmatchLyrics:', error);
    return null;
  }
}

async function fetchLrcLibLyrics(
  trackName: string,
  artistName: string,
  albumName?: string,
  duration?: number
): Promise<LyricsResult | null> {
  try {
    const primaryArtist = getPrimaryArtist(artistName);
    const params = new URLSearchParams({
      track_name: trackName,
      artist_name: primaryArtist,
    });
    if (albumName && albumName !== 'Single' && albumName !== 'YouTube') {
      params.set('album_name', albumName);
    }
    if (duration && duration > 0) {
      params.set('duration', Math.round(duration).toString());
    }

    console.log(`[LyricsService] Querying LRCLIB API for: ${primaryArtist} - ${trackName}`);
    try {
      const res = await fetchWithTimeout(
        `https://lrclib.net/api/get?${params.toString()}`,
        {
          headers: {
            'User-Agent': 'Singularity Music Player/3.0 (https://github.com/takedaa83/Singularity-Player)',
          },
        },
        4500
      );
      if (res.ok) {
        const data = await res.json() as any;
        if (data.syncedLyrics || data.plainLyrics) {
          return {
            syncedLyrics: data.syncedLyrics || null,
            plainLyrics: data.plainLyrics || null,
            provider: 'lrclib',
            trackName: data.trackName || trackName,
            artistName: data.artistName || artistName,
            albumName: data.albumName || albumName || '',
            duration: data.duration || duration || 0,
          };
        }
      }
    } catch {
      console.warn('[LyricsService] LRCLIB get timed out or failed, trying search fallback...');
    }

    // Try LRCLIB search fallback and rank by title/artist match, synced availability, and duration proximity
    console.log(`[LyricsService] Querying LRCLIB Search Fallback for: ${artistName} - ${trackName}`);
    const queries = Array.from(new Set([`${artistName} ${trackName}`, `${primaryArtist} ${trackName}`]));
    for (const q of queries) {
      try {
        const searchRes = await fetchWithTimeout(
          `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`,
          {
            headers: {
              'User-Agent': 'Singularity Music Player/3.0 (https://github.com/takedaa83/Singularity-Player)',
            },
          },
          4500
        );
        if (!searchRes.ok) continue;
        const searchData = await searchRes.json() as any[];
        if (!Array.isArray(searchData) || searchData.length === 0) continue;

        const matching = searchData.filter((item) =>
          (item?.syncedLyrics || item?.plainLyrics) &&
          isGoodTrackMatch(trackName, artistName, item?.trackName, item?.artistName)
        );
        if (matching.length === 0) continue;

        matching.sort((a, b) => {
          const syncDiff = (b.syncedLyrics ? 1 : 0) - (a.syncedLyrics ? 1 : 0);
          if (syncDiff !== 0) return syncDiff;
          const latinDiff =
            (isLatinText(b.syncedLyrics || b.plainLyrics) ? 1 : 0) -
            (isLatinText(a.syncedLyrics || a.plainLyrics) ? 1 : 0);
          if (latinDiff !== 0) return latinDiff;
          if (duration && duration > 0) {
            const diffA = Math.abs((a.duration || 0) - duration);
            const diffB = Math.abs((b.duration || 0) - duration);
            if (diffA !== diffB) return diffA - diffB;
          }
          return 0;
        });

        const best = matching[0];
        return {
          syncedLyrics: best.syncedLyrics || null,
          plainLyrics: best.plainLyrics || null,
          provider: 'lrclib',
          trackName: best.trackName || trackName,
          artistName: best.artistName || artistName,
          albumName: best.albumName || albumName || '',
          duration: best.duration || duration || 0,
        };
      } catch {
        console.warn('[LyricsService] LRCLIB search timed out or failed, falling back...');
      }
    }
  } catch (error) {
    console.error('[LyricsService] Error in fetchLrcLibLyrics:', error);
  }
  return null;
}

async function fetchYouTubeCaptions(trackName: string, artistName: string): Promise<LyricsResult | null> {
  try {
    console.log(`[LyricsService] Querying YouTube search for captions: ${artistName} - ${trackName}`);
    const results = await searchYouTube(`${artistName} ${trackName}`);
    if (!results || results.length === 0) {
      console.log('[LyricsService] YouTube captions search: No videos found.');
      return null;
    }

    const videoId = results[0].videoId;
    if (!videoId) return null;

    console.log(`[LyricsService] Fetching YouTube captions/transcript for videoId: ${videoId}`);

    try {
      const transcriptData = await getYouTubeTranscript(videoId);
      const segments = transcriptData?.transcript?.content?.body?.initial_segments;
      
      if (!segments || !Array.isArray(segments) || segments.length === 0) {
        console.log('[LyricsService] YouTube captions: No transcript segments found.');
        return null;
      }

      let lrcStr = '';
      let plainTextStr = '';
      for (const seg of segments) {
        const startMs = Number(seg.start_ms) || 0;
        const timeStr = formatLrcTime(startMs / 1000);
        const text = seg.snippet?.text || '';
        lrcStr += `[${timeStr}] ${text}\n`;
        plainTextStr += `${text}\n`;
      }

      console.log(`[LyricsService] YouTube captions retrieved successfully for videoId: ${videoId}`);
      return {
        syncedLyrics: lrcStr,
        plainLyrics: plainTextStr,
        provider: 'youtube',
        trackName,
        artistName,
        albumName: 'YouTube Captions',
        duration: results[0].duration || 0,
      };
    } catch (e: any) {
      console.log(`[LyricsService] No captions/transcript available on YouTube for videoId: ${videoId} (${e.message || e})`);
      return null;
    }
  } catch (error) {
    console.error('[LyricsService] Error in fetchYouTubeCaptions:', error);
    return null;
  }
}

async function fetchNetEaseLyrics(trackName: string, artistName: string): Promise<LyricsResult | null> {
  try {
    console.log(`[LyricsService] Attempting NetEase fallback search for: ${artistName} - ${trackName}`);
    const searchUrl = `https://music.163.com/api/search/get/web?s=${encodeURIComponent(`${artistName} ${trackName}`)}&type=1&limit=5`;
    const controller1 = new AbortController();
    const timeout1 = setTimeout(() => controller1.abort(), 3000);
    
    let searchRes;
    try {
      searchRes = await fetch(searchUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        },
        signal: controller1.signal
      });
    } finally {
      clearTimeout(timeout1);
    }

    if (!searchRes || !searchRes.ok) return null;
    const searchJson = await searchRes.json() as any;
    const firstSong = searchJson?.result?.songs?.[0];
    const songArtist = Array.isArray(firstSong?.artists)
      ? firstSong.artists.map((a: any) => a?.name).filter(Boolean).join(', ')
      : '';
    const songId = firstSong?.id;

    if (!songId || !isGoodTrackMatch(trackName, artistName, firstSong?.name, songArtist)) {
      console.log(`[LyricsService] NetEase fallback search: no matching tracks found`);
      return null;
    }

    const lyricUrl = `https://music.163.com/api/song/lyric?id=${songId}&lv=1&kv=1&tv=-1`;
    const controller2 = new AbortController();
    const timeout2 = setTimeout(() => controller2.abort(), 3000);
    let lyricRes;
    try {
      lyricRes = await fetch(lyricUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        },
        signal: controller2.signal
      });
    } finally {
      clearTimeout(timeout2);
    }

    if (!lyricRes || !lyricRes.ok) return null;
    const lyricJson = await lyricRes.json() as any;

    const syncedLyrics = lyricJson?.lrc?.lyric || null;
    const plainLyrics = lyricJson?.klyric?.lyric || null;

    if (!syncedLyrics && !plainLyrics) return null;

    if (syncedLyrics && syncedLyrics.trim() === '') {
      return null;
    }

    const result: LyricsResult = {
      syncedLyrics,
      plainLyrics,
      provider: 'netease',
      trackName,
      artistName,
      albumName: searchJson?.result?.songs?.[0]?.album?.name || '',
      duration: Math.round((searchJson?.result?.songs?.[0]?.duration || 0) / 1000),
    };

    console.log(`[LyricsService] NetEase fallback lyrics retrieved successfully for: ${artistName} - ${trackName}`);
    return result;
  } catch (error) {
    console.error('[LyricsService] NetEase fallback search failed:', error);
    return null;
  }
}

/**
 * Better Lyrics API provider (https://github.com/better-lyrics/better-lyrics)
 * Fetches syllable-synced and word-synced TTML / LRC lyrics with multi-singer metadata.
 */
async function fetchBetterLyrics(
  trackName: string,
  artistName: string,
  duration?: number
): Promise<LyricsResult | null> {
  const cleanTrack = cleanSearchString(trackName);
  const cleanArtist = getPrimaryArtist(cleanSearchString(artistName));

  const apiKey = process.env.BETTER_LYRICS_API_KEY?.trim();
  const headers: Record<string, string> = {
    'User-Agent': 'SingularityPlayer/3.0.0 (https://github.com/takedaa83/Singularity-Player)',
    'Accept': 'application/json, text/plain, */*',
  };
  if (apiKey) headers['X-API-Key'] = apiKey;

  // Live Better Lyrics API endpoint (returns cached Apple Music word-synced TTML without key,
  // or full uncached catalog when BETTER_LYRICS_API_KEY is configured).
  const endpoints = [
    `https://lyrics-api.boidu.dev/getLyrics?s=${encodeURIComponent(cleanTrack)}&a=${encodeURIComponent(cleanArtist)}${duration ? `&d=${Math.round(duration)}` : ''}`,
  ];

  for (const endpoint of endpoints) {
    try {
      const res = await fetchWithTimeout(endpoint, { headers }, 3500);

      if (res.ok) {
        const data: any = await res.json();
        if (data && (data.ttml || data.syncedLyrics || data.lyrics || data.lrc)) {
          const rawTtml = typeof data.ttml === 'string' && data.ttml.includes('<tt') ? data.ttml : null;
          const ttml = rawTtml ? normalizeTtmlLeadingSilence(rawTtml) : null;
          const converted = ttml ? ttmlToLrcAndPlain(ttml) : { lrc: null, plain: null };
          const syncedLyrics = data.syncedLyrics || data.lrc || converted.lrc || ttml;
          const plainLyrics = data.plainLyrics || data.lyrics || converted.plain || null;

          return {
            syncedLyrics,
            plainLyrics,
            ttml,
            isSyllableSynced: Boolean(ttml && ttml.includes('<span')),
            isWordSynced: Boolean((ttml && ttml.includes('<span')) || (syncedLyrics && /<\d+:\d+/.test(syncedLyrics))),
            provider: 'better-lyrics',
            translations: data.translations || null,
            romanization: data.romanization || data.romaji || null,
            trackName,
            artistName,
            albumName: data.album || '',
            duration: duration || data.duration || 0
          };
        }
      }
    } catch {
      // Fall through to next provider
    }
  }

  return null;
}

export async function fetchLyrics(
  rawTrackName: string,
  rawArtistName: string,
  albumName?: string,
  duration?: number
): Promise<LyricsResult | null> {
  const trackName = cleanSearchString(rawTrackName) || rawTrackName;
  const artistName = cleanSearchString(rawArtistName) || rawArtistName;
  const inflightKey = normalizeLyricsKey(trackName, artistName);

  const cached = lyricsCache.get(trackName, artistName);
  if (cached !== undefined) return cached;

  const existing = inFlightLyrics.get(inflightKey);
  if (existing) return existing;

  const promise = (async (): Promise<LyricsResult | null> => {
    const diskCached = await getLyricsFromDisk(trackName, artistName);
    if (diskCached !== undefined) {
      lyricsCache.set(trackName, artistName, diskCached);
      return diskCached;
    }

    // Stage 1: Check native word/syllable-sync providers first (fast short-circuit on word sync).
    const providers: Array<{ name: string; run: () => Promise<LyricsResult | null> }> = [
      { name: 'better-lyrics', run: () => fetchBetterLyrics(trackName, artistName, duration) },
      { name: 'apple-music', run: () => fetchAppleMusicLyrics(trackName, artistName) },
      { name: 'lrclib', run: () => fetchLrcLibLyrics(trackName, artistName, albumName, duration) },
      { name: 'musixmatch', run: () => fetchMusixmatchLyrics(trackName, artistName) },
      { name: 'netease', run: () => fetchNetEaseLyrics(trackName, artistName) },
      { name: 'youtube', run: () => fetchYouTubeCaptions(trackName, artistName) },
    ];

    // Prioritize: English/Latin + word-sync (13) > English/Latin + line-sync (12) >
    // English/Latin + plain (11) > other-script + word-sync (3) > line-sync (2) > plain (1).
    // Short-circuit immediately once we hit English/Latin word-sync (13), or after checking
    // both word-sync providers when we already hold English/Latin line-sync (12).
    let bestResult: LyricsResult | null = null;
    let bestScore = 0;

    for (const p of providers) {
      if (bestScore >= 12 && p.name !== 'apple-music' && p.name !== 'better-lyrics') {
        break;
      }
      const result = await p.run();
      if (!result) continue;
      const score = scoreLyricsResult(result);
      if (score > bestScore) {
        bestResult = result;
        bestScore = score;
      }
      if (bestScore >= 13) break;
    }

    if (bestResult) {
      lyricsCache.set(trackName, artistName, bestResult);
      await saveLyricsToDisk(trackName, artistName, bestResult);
      return bestResult;
    }

    lyricsCache.set(trackName, artistName, null);
    await saveLyricsToDisk(trackName, artistName, null);
    return null;
  })().finally(() => {
    inFlightLyrics.delete(inflightKey);
  });

  inFlightLyrics.set(inflightKey, promise);
  return promise;
}

export async function saveLyrics(track: string, artist: string, data: LyricsResult): Promise<void> {
  const cleanTrack = cleanSearchString(track) || track;
  const cleanArtist = cleanSearchString(artist) || artist;
  lyricsCache.set(cleanTrack, cleanArtist, data);
  await saveLyricsToDisk(cleanTrack, cleanArtist, data);
}

export async function clearLyricsCache(): Promise<void> {
  lyricsCache.clear();
  try {
    const files = await fsPromises.readdir(LYRICS_DIR);
    await Promise.all(
      files
        .filter((file) => file.endsWith('.json'))
        .map((file) => fsPromises.unlink(path.join(LYRICS_DIR, file)).catch(() => {}))
    );
  } catch (e) {
    console.error('[LyricsService] Error clearing lyrics disk cache:', e);
  }
}
