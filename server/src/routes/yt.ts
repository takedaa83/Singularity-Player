import { Router, Request, Response } from 'express';
import { searchYouTube, getAudioStreamUrl, spawnAudioStream, getVideoInfo, isValidVideoId, getRelatedTracks, YT_DLP_PATH, getCobaltInstances, getYtDlpFormatSelector, ytDlpReady } from '../services/youtubeService';
import { getCookieFilePath, getCookieHeader } from '../services/youtubeAuth';
import { ytdlpPool } from '../services/processPool';
import path from 'path';
import fs from 'fs';
import * as fsPromises from 'fs/promises';
import dns from 'dns/promises';
import net from 'net';
import { spawn } from 'child_process';
import { Readable } from 'stream';
import { fetchWithTimeout } from '../utils/http';

import { getCacheDir } from '../utils/paths';

const router = Router();

const CACHE_DIR = getCacheDir('tracks_cache');

const activeCacheDownloads = new Map<string, Promise<string>>();

/**
 * Sanitize a filename for use in Content-Disposition headers.
 * Strips control characters and quotes, and produces RFC 5987 encoded value.
 */
function sanitizeFileName(name: string): string {
  // Remove CRLF and other control characters
  const cleaned = name.replace(/[\x00-\x1f\x7f"\\]/g, '_');
  return cleaned;
}

function buildContentDisposition(filename: string): string {
  const safe = sanitizeFileName(filename);
  const encoded = encodeURIComponent(safe);
  return `attachment; filename="${safe}"; filename*=UTF-8''${encoded}`;
}

class ConcurrencyQueue {
  private activeCount = 0;
  private queue: (() => Promise<any>)[] = [];

  constructor(private limit: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const execute = async () => {
        this.activeCount++;
        try {
          const result = await task();
          resolve(result);
        } catch (err) {
          reject(err);
        } finally {
          this.activeCount--;
          this.next();
        }
      };

      this.queue.push(execute);
      this.next();
    });
  }

  private next() {
    if (this.activeCount < this.limit && this.queue.length > 0) {
      const nextTask = this.queue.shift();
      if (nextTask) nextTask();
    }
  }
}

const cacheDownloadQueue = new ConcurrencyQueue(2);

/**
 * Sniffs the real container format from the first few bytes of an audio payload,
 * independent of whatever Content-Type was declared or expected. YouTube-sourced streams
 * are unreliable about matching their advertised format to their actual bytes, so this is
 * used both for on-disk cache files and for live-proxied streams before we trust a
 * Content-Type header enough to hand it to the browser's media element.
 */
function sniffAudioMimeType(buffer: Buffer): string | null {
  if (buffer.length < 4) return null;

  // EBML (WebM/Matroska)
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    return 'audio/webm';
  }

  // OGG container ("OggS")
  if (buffer[0] === 0x4f && buffer[1] === 0x67 && buffer[2] === 0x67 && buffer[3] === 0x53) {
    return 'audio/ogg';
  }

  // FLAC ("fLaC")
  if (buffer[0] === 0x66 && buffer[1] === 0x4c && buffer[2] === 0x61 && buffer[3] === 0x43) {
    return 'audio/flac';
  }

  // RIFF (WAV)
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE') {
    return 'audio/wav';
  }

  // ISO BMFF (MP4/M4A/fMP4) — 4-byte box size, then box type at offset 4
  if (buffer.length >= 8) {
    const boxType = buffer.toString('ascii', 4, 8);
    if (['ftyp', 'moof', 'styp', 'sidx', 'mdat', 'free', 'skip', 'wide', 'pdin', 'meta'].includes(boxType)) {
      return 'audio/mp4';
    }
  }

  // ID3-tagged MP3
  if (buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) {
    return 'audio/mpeg';
  }

  // Raw MPEG frame sync (MP3)
  if (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) {
    return 'audio/mpeg';
  }

  // ADTS AAC frame sync (12-bit 0xFFF)
  if (buffer[0] === 0xff && (buffer[1] & 0xf0) === 0xf0) {
    return 'audio/aac';
  }

  return null;
}

/**
 * Rough heuristic for "this isn't media at all, it's an error page or JSON blob" — the
 * first non-whitespace byte of a JSON or HTML error response is almost always '{', '[',
 * or '<'. None of those can legitimately open a WebM/MP4/MP3 container.
 */
function looksLikeNonMediaPayload(buffer: Buffer): boolean {
  const firstMeaningfulByte = buffer.find(b => b !== 0x20 && b !== 0x0a && b !== 0x0d && b !== 0x09);
  return firstMeaningfulByte === 0x7b /* { */ ||
         firstMeaningfulByte === 0x5b /* [ */ ||
         firstMeaningfulByte === 0x3c /* < */;
}

async function detectMimeTypeFromFile(filePath: string): Promise<string> {
  let fh: fsPromises.FileHandle | null = null;
  try {
    fh = await fsPromises.open(filePath, 'r');
    const buffer = Buffer.alloc(12);
    const { bytesRead } = await fh.read(buffer, 0, 12, 0);
    return sniffAudioMimeType(buffer.subarray(0, bytesRead)) || 'audio/mp4';
  } catch (e) {
    console.warn('[Cache Manager] Failed to detect mime type from file content:', e);
    return 'audio/mp4';
  } finally {
    if (fh) {
      await fh.close().catch(() => {});
    }
  }
}

const MAX_CACHE_SIZE_BYTES = 1024 * 1024 * 1024 * 2; // 2 GB limit
const cacheIndex = new Map<string, { size: number; mtime: number }>();
let cacheTotalSize = 0;
let cacheIndexReady = false;
let cacheInitPromise: Promise<void> | null = null;

async function initCacheIndex(): Promise<void> {
  if (cacheIndexReady) return;
  if (cacheInitPromise) return cacheInitPromise;
  cacheInitPromise = (async () => {
    try {
      await fsPromises.mkdir(CACHE_DIR, { recursive: true });
      const files = await fsPromises.readdir(CACHE_DIR);
      cacheIndex.clear();
      cacheTotalSize = 0;
      for (const f of files) {
        if (!f.endsWith('.cache')) continue;
        try {
          const stats = await fsPromises.stat(path.join(CACHE_DIR, f));
          cacheIndex.set(f, { size: stats.size, mtime: stats.mtimeMs });
          cacheTotalSize += stats.size;
        } catch {}
      }
      cacheIndexReady = true;
      await pruneDiskCache();
    } catch (err) {
      console.error('[Cache Manager] Error indexing cache:', err);
    } finally {
      cacheInitPromise = null;
    }
  })();
  return cacheInitPromise;
}

function recordCacheFile(fileName: string, size: number): void {
  const prev = cacheIndex.get(fileName);
  if (prev) cacheTotalSize -= prev.size;
  cacheIndex.set(fileName, { size, mtime: Date.now() });
  cacheTotalSize += size;
}

async function pruneDiskCache(): Promise<void> {
  if (cacheTotalSize <= MAX_CACHE_SIZE_BYTES) return;
  console.log(`[Cache Manager] Cache size: ${(cacheTotalSize / 1024 / 1024).toFixed(2)} MB / 2000 MB — pruning...`);
  const sorted = Array.from(cacheIndex.entries()).sort((a, b) => a[1].mtime - b[1].mtime);
  let deletedSize = 0;
  for (const [name, info] of sorted) {
    const filePath = path.join(CACHE_DIR, name);
    const metaFile = filePath.replace(/\.cache$/, '.meta.json');
    try {
      await fsPromises.unlink(filePath);
    } catch {}
    await fsPromises.unlink(metaFile).catch(() => {});
    cacheIndex.delete(name);
    cacheTotalSize = Math.max(0, cacheTotalSize - info.size);
    deletedSize += info.size;
    console.log(`[Cache Manager] Evicted oldest cached file: ${name}`);
    if (cacheTotalSize <= MAX_CACHE_SIZE_BYTES * 0.7) break;
  }
  console.log(`[Cache Manager] Eviction completed. Freed ${(deletedSize / 1024 / 1024).toFixed(2)} MB`);
}

initCacheIndex().catch(() => {});

function extFromMime(contentType?: string | null): string {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('webm')) return 'webm';
  if (ct.includes('ogg') || ct.includes('opus')) return 'opus';
  if (ct.includes('mpeg') || ct.includes('mp3')) return 'mp3';
  if (ct.includes('flac')) return 'flac';
  if (ct.includes('wav')) return 'wav';
  if (ct.includes('aac')) return 'aac';
  return 'm4a';
}

function downloadAndCache(videoId: string, quality: string): Promise<string> {
  const cacheKey = `${videoId}-${quality}`;
  const existing = activeCacheDownloads.get(cacheKey);
  if (existing) return existing;

  const tempPath = path.join(CACHE_DIR, `${cacheKey}.${process.pid}.${Date.now()}.tmp`);
  const finalName = `${cacheKey}.cache`;
  const finalPath = path.join(CACHE_DIR, finalName);
  const metaPath = path.join(CACHE_DIR, `${cacheKey}.meta.json`);

  const promise = (async (): Promise<string> => {
    try {
      await fsPromises.access(finalPath);
      return finalPath;
    } catch {}

    console.log(`[Cache Manager] Starting background cache download for ${videoId} (quality: ${quality})...`);
    try {
      const selectedQuality = quality as 'high' | 'medium' | 'low';
      const streamInfo = await getAudioStreamUrl(videoId, selectedQuality);
      if (!streamInfo || !streamInfo.url) {
        throw new Error('Could not get audio stream URL for caching');
      }

      const response = await fetchWithTimeout(streamInfo.url, {}, 60000);
      if (!response.ok || !response.body) {
        response.body?.cancel().catch(() => {});
        throw new Error(`Failed to fetch stream: ${response.status} ${response.statusText}`);
      }

      const { prefix, stream: nodeStream } = await peekWebStream(response.body as any, 12);
      if (prefix.length === 0 || looksLikeNonMediaPayload(prefix)) {
        nodeStream.destroy();
        throw new Error('Upstream returned non-media payload for cache');
      }

      const fileStream = fs.createWriteStream(tempPath);
      await new Promise<void>((resolveWrite, rejectWrite) => {
        nodeStream.pipe(fileStream);
        fileStream.on('finish', resolveWrite);
        fileStream.on('error', rejectWrite);
        nodeStream.on('error', rejectWrite);
      });

      const stats = await fsPromises.stat(tempPath);
      if (stats.size <= 0) {
        await fsPromises.unlink(tempPath).catch(() => {});
        throw new Error('Empty cached file');
      }

      const detectedMime = sniffAudioMimeType(prefix) || (await detectMimeTypeFromFile(tempPath));
      await fsPromises.rename(tempPath, finalPath);
      recordCacheFile(finalName, stats.size);
      await fsPromises.writeFile(
        metaPath,
        JSON.stringify({
          contentType: detectedMime,
          title: streamInfo.title,
          artist: streamInfo.artist,
          duration: streamInfo.duration,
          codec: streamInfo.codec,
          bitrateKbps: streamInfo.bitrateKbps,
          sampleRate: streamInfo.sampleRate,
          itag: streamInfo.itag,
        })
      ).catch(() => {});
      console.log(`[Cache Manager] Cached track ${videoId} (${quality}) successfully.`);
      await pruneDiskCache();
      return finalPath;
    } catch (err: any) {
      await fsPromises.unlink(tempPath).catch(() => {});
      console.error(`[Cache Manager] Cache download failed for ${videoId}, falling back to yt-dlp:`, err?.message || err);

      let poolHandle: Awaited<ReturnType<typeof ytdlpPool.acquire>> | null = null;
      try {
        poolHandle = await ytdlpPool.acquire({ timeoutMs: 60000 });
        await ytDlpReady;

        const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
        const formatSelector = getYtDlpFormatSelector(quality as 'high' | 'medium' | 'low');
        const args = [
          '--no-warnings',
          '--no-playlist',
          '-f', formatSelector,
          '--no-check-formats',
        ];
        const cookieFilePath = getCookieFilePath();
        if (cookieFilePath) {
          args.push('--cookies', cookieFilePath);
        }
        args.push('-o', tempPath, ytUrl);

        const child = spawn(YT_DLP_PATH, args, {
          stdio: ['ignore', 'ignore', 'pipe'],
        });
        poolHandle.registerProcess(child);

        const timeout = setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
        }, 120000);
        timeout.unref?.();

        let stderrBuf = '';
        child.stderr?.on('data', (data) => {
          if (stderrBuf.length < 4096) {
            stderrBuf = (stderrBuf + data.toString()).slice(-4096);
          }
        });

        const exitCode = await new Promise<number | null>((resolve, reject) => {
          child.once('error', (spawnErr) => {
            clearTimeout(timeout);
            reject(spawnErr);
          });
          child.once('exit', (code) => {
            clearTimeout(timeout);
            resolve(code);
          });
        });

        if (exitCode !== 0) {
          throw new Error(`yt-dlp failed with code ${exitCode}: ${stderrBuf.trim().slice(0, 200)}`);
        }

        const stats = await fsPromises.stat(tempPath);
        if (stats.size <= 0) {
          throw new Error('yt-dlp wrote empty cache file');
        }
        const detectedMime = await detectMimeTypeFromFile(tempPath);
        await fsPromises.rename(tempPath, finalPath);
        recordCacheFile(finalName, stats.size);
        await fsPromises.writeFile(metaPath, JSON.stringify({ contentType: detectedMime })).catch(() => {});
        console.log(`[Cache Manager] Cached track ${videoId} (${quality}) successfully via yt-dlp fallback.`);
        await pruneDiskCache();
        return finalPath;
      } catch (ytDlpErr) {
        await fsPromises.unlink(tempPath).catch(() => {});
        throw ytDlpErr;
      } finally {
        poolHandle?.release();
      }
    }
  })().finally(() => {
    activeCacheDownloads.delete(cacheKey);
  });

  activeCacheDownloads.set(cacheKey, promise);
  return promise;
}

/**
 * GET /api/yt/search?q=...
 * Search YouTube Music.
 */
router.get('/search', async (req: Request, res: Response) => {
  const query = req.query.q as string;
  if (!query || query.trim() === '') {
    res.status(400).json({ error: 'Search query is required' });
    return;
  }

  try {
    const results = await searchYouTube(query);
    res.json(results);
  } catch (error) {
    console.error('[YT Route] Search error:', error);
    res.status(500).json({ error: 'YouTube search failed' });
  }
});

/**
 * Reads the first `peekBytes` off a Web ReadableStream without discarding the rest — returns
 * the peeked prefix plus a Node Readable that replays the prefix and then continues from
 * wherever the reader left off. Lets us sniff real content before committing to piping it
 * to the client, without buffering the whole response into memory.
 */
function isPrivateOrLocalIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    return (
      parts[0] === 0 ||
      parts[0] === 10 ||
      parts[0] === 127 ||
      (parts[0] === 169 && parts[1] === 254) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168) ||
      (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127)
    );
  }
  if (net.isIPv6(ip)) {
    const normalized = ip.toLowerCase();
    return (
      normalized === '::1' ||
      normalized === '::' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe80:') ||
      normalized.startsWith('::ffff:127.') ||
      normalized.startsWith('::ffff:10.') ||
      normalized.startsWith('::ffff:192.168.') ||
      normalized.startsWith('::ffff:169.254.')
    );
  }
  return true;
}

async function isAllowedProxyTarget(rawUrl: string): Promise<URL | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;

  const host = parsed.hostname.toLowerCase();
  const isGooglevideo = host.endsWith('.googlevideo.com');
  let isTrustedRelay = false;
  if (!isGooglevideo) {
    try {
      const relays = getCobaltInstances();
      isTrustedRelay = relays.some((inst) => {
        try {
          return new URL(inst).hostname.toLowerCase() === host;
        } catch {
          return false;
        }
      });
    } catch {}
    if (!isTrustedRelay) {
      isTrustedRelay =
        host.includes('piped') ||
        host.includes('invidious') ||
        host.includes('cobalt');
    }
  }
  if (!isGooglevideo && !isTrustedRelay) return null;

  try {
    if (net.isIP(host)) {
      return isPrivateOrLocalIp(host) ? null : parsed;
    }
    const records = await dns.lookup(host, { all: true });
    if (records.length === 0 || records.some((r) => isPrivateOrLocalIp(r.address))) {
      return null;
    }
  } catch {
    return null;
  }
  return parsed;
}

function peekWebStream(body: any, peekBytes: number): Promise<{ prefix: Buffer; stream: Readable }> {
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let collected = 0;

  const readPrefix = async (): Promise<Buffer> => {
    while (collected < peekBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        chunks.push(chunk);
        collected += chunk.length;
      }
    }
    return Buffer.concat(chunks);
  };

  return readPrefix().then((prefix) => {
    let reading = false;
    let pushedPrefix = prefix.length === 0;
    let ended = false;

    const stream = new Readable({
      async read() {
        if (!pushedPrefix) {
          pushedPrefix = true;
          if (!this.push(prefix)) return;
        }
        if (reading || ended) return;
        reading = true;
        try {
          while (!this.destroyed && !ended) {
            const { done, value } = await reader.read();
            if (done) {
              ended = true;
              this.push(null);
              break;
            }
            if (value) {
              const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
              if (!this.push(buf)) break; // respect backpressure
            }
          }
        } catch (err) {
          ended = true;
          this.destroy(err instanceof Error ? err : new Error(String(err)));
        } finally {
          reading = false;
        }
      },
      destroy(err, callback) {
        ended = true;
        reader.cancel().catch(() => {});
        callback(err);
      },
    });

    return { prefix, stream };
  });
}

/**
 * GET /api/yt/stream/:videoId
 * 
 * Stream audio via yt-dlp. Two strategies:
 * 1. Extract URL with yt-dlp, then proxy-fetch it (supports Range/seeking)
 * 2. Fallback: pipe yt-dlp stdout directly to response
 */
async function proxyUrl(
  url: string,
  contentType: string | null,
  filesize: number,
  req: Request,
  res: Response,
  fallback: () => Promise<void>,
  cacheTarget?: { cacheKey: string; finalName: string; finalPath: string; metaPath: string; title?: string; artist?: string; duration?: number; codec?: string; bitrateKbps?: number; sampleRate?: number; itag?: number; persistCache?: boolean }
): Promise<void> {
  const rangeHeader = req.headers.range;
  const fetchHeaders: Record<string, string> = {
    'User-Agent': 'com.google.ios.youtube/21.03.1 (iPhone16,2; U; CPU iOS 18_2 like Mac OS X;)',
  };
  if (rangeHeader) {
    fetchHeaders['Range'] = rangeHeader;
  }

  const upstreamAbort = new AbortController();
  const headerTimeout = setTimeout(() => upstreamAbort.abort(), 15000);
  const onClientClose = () => {
    if (!res.writableEnded) {
      upstreamAbort.abort();
    }
  };
  res.on('close', onClientClose);

  try {
    console.log(`[YT Route] Proxy fetching: ${url}`);
    const response = await fetch(url, { headers: fetchHeaders, signal: upstreamAbort.signal });
    clearTimeout(headerTimeout);

    if (!response.ok && response.status !== 206) {
      console.warn(`[YT Route] Proxy fetch failed (${response.status}) for ${url}`);
      if (response.status === 416) {
        res.writeHead(416, {
          'Content-Range': response.headers.get('content-range') || `bytes */${filesize}`,
          'Content-Type': contentType || 'audio/mp4',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': '*',
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        });
        if (response.body) {
          Readable.fromWeb(response.body as any).pipe(res);
        } else {
          res.end();
        }
        return;
      }
      response.body?.cancel().catch(() => {});
      await fallback();
      return;
    }

    if (!response.body) {
      console.warn(`[YT Route] Proxy fetch had no body for ${url}`);
      await fallback();
      return;
    }

    // Peek at the real bytes before trusting any declared Content-Type. YouTube-sourced
    // URLs occasionally answer with a 200/206 carrying a small JSON/HTML error payload
    // or plain text error (e.g. "Forbidden", "ip_url_mismatch") — piping that straight
    // through labeled as audio/mp4 is exactly what produces the browser's
    // "DEMUXER_ERROR_COULD_NOT_OPEN: FFmpegDemuxer: open context failed".
    const { prefix, stream: nodeStream } = await peekWebStream(response.body as any, 12);

    if (prefix.length === 0) {
      console.warn(`[YT Route] Upstream returned an empty body for ${url}`);
      nodeStream.destroy();
      await fallback();
      return;
    }

    if (looksLikeNonMediaPayload(prefix)) {
      const snippet = prefix.toString('utf-8').replace(/[\x00-\x1f]/g, '');
      console.warn(`[YT Route] Upstream returned a non-media payload for ${url}: ${snippet}`);
      nodeStream.destroy();
      await fallback();
      return;
    }

    const sniffedType = sniffAudioMimeType(prefix);
    if (!sniffedType && !rangeHeader && response.status !== 206) {
      const snippet = prefix.toString('utf-8').replace(/[\x00-\x1f]/g, '').slice(0, 30);
      console.log(`[YT Route] Stream format non-standard or mid-frame for ${url} ("${snippet}"). Defaulting to audio/mp4.`);
    }

    const finalContentType = sniffedType || contentType || response.headers.get('content-type') || 'audio/mp4';

    const headers: Record<string, string> = {
      'Content-Type': finalContentType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=1800',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Expose-Headers': 'X-Audio-Codec, X-Audio-Bitrate, X-Audio-Sample-Rate, X-Audio-Itag, X-Audio-Cache',
      'X-Audio-Cache': 'MISS',
    };
    if (cacheTarget?.codec) headers['X-Audio-Codec'] = cacheTarget.codec;
    if (cacheTarget?.bitrateKbps) headers['X-Audio-Bitrate'] = String(cacheTarget.bitrateKbps);
    if (cacheTarget?.sampleRate) headers['X-Audio-Sample-Rate'] = String(cacheTarget.sampleRate);
    if (cacheTarget?.itag) headers['X-Audio-Itag'] = String(cacheTarget.itag);

    const upstreamContentRange = response.headers.get('content-range');
    const upstreamContentLength = response.headers.get('content-length');

    if (upstreamContentRange) headers['Content-Range'] = upstreamContentRange;
    if (upstreamContentLength) headers['Content-Length'] = upstreamContentLength;
    else if (filesize > 0 && !rangeHeader) headers['Content-Length'] = filesize.toString();

    res.writeHead(response.status === 206 ? 206 : 200, headers);

    // Tee non-ranged 200 responses straight to disk cache to avoid double-fetching upstream
    let cacheWriteStream: fs.WriteStream | null = null;
    let cacheTempPath: string | null = null;
    let bytesWrittenToCache = 0;
    const expectedLength = upstreamContentLength ? parseInt(upstreamContentLength, 10) : 0;
    if (cacheTarget?.persistCache && response.status === 200 && !rangeHeader) {
      cacheTempPath = path.join(CACHE_DIR, `${cacheTarget.cacheKey}.${process.pid}.${Date.now()}.tee.tmp`);
      cacheWriteStream = fs.createWriteStream(cacheTempPath);
      cacheWriteStream.on('error', () => {
        cacheWriteStream?.destroy();
        cacheWriteStream = null;
        if (cacheTempPath) fsPromises.unlink(cacheTempPath).catch(() => {});
      });
      nodeStream.on('data', (chunk: Buffer) => {
        if (cacheWriteStream) {
          bytesWrittenToCache += chunk.length;
          cacheWriteStream.write(chunk);
        }
      });
      nodeStream.once('end', () => {
        if (!cacheWriteStream || !cacheTempPath) return;
        const streamRef = cacheWriteStream;
        const tmpRef = cacheTempPath;
        cacheWriteStream = null;
        streamRef.end(() => {
          if (bytesWrittenToCache > 0 && (expectedLength === 0 || bytesWrittenToCache === expectedLength)) {
            fsPromises.rename(tmpRef, cacheTarget.finalPath)
              .then(async () => {
                recordCacheFile(cacheTarget.finalName, bytesWrittenToCache);
                await fsPromises.writeFile(
                  cacheTarget.metaPath,
                  JSON.stringify({
                    contentType: finalContentType,
                    title: cacheTarget.title,
                    artist: cacheTarget.artist,
                    duration: cacheTarget.duration,
                    codec: cacheTarget.codec,
                    bitrateKbps: cacheTarget.bitrateKbps,
                    sampleRate: cacheTarget.sampleRate,
                    itag: cacheTarget.itag,
                  })
                ).catch(() => {});
                await pruneDiskCache();
              })
              .catch(() => {
                fsPromises.unlink(tmpRef).catch(() => {});
              });
          } else {
            fsPromises.unlink(tmpRef).catch(() => {});
          }
        });
      });
    }

    nodeStream.pipe(res);
    res.on('close', () => {
      if (!res.writableEnded) {
        try { nodeStream.destroy(); } catch {}
        if (cacheWriteStream) {
          cacheWriteStream.destroy();
          cacheWriteStream = null;
        }
        if (cacheTempPath) {
          fsPromises.unlink(cacheTempPath).catch(() => {});
        }
      }
    });
  } catch (err: any) {
    clearTimeout(headerTimeout);
    if (upstreamAbort.signal.aborted && res.writableEnded) return;
    if (res.destroyed) return;
    console.warn(`[YT Route] Proxy fetch network error: ${err.message}. Falling back.`);
    await fallback();
  } finally {
    clearTimeout(headerTimeout);
  }
}

/**
 * GET /api/yt/proxy
 * Same-origin CORS proxy relay for client-resolved volunteer streams.
 */
router.get('/proxy', async (req: Request, res: Response) => {
  const targetUrl = req.query.url;
  if (typeof targetUrl !== 'string' || !targetUrl.trim()) {
    res.status(400).json({ error: 'URL parameter is required' });
    return;
  }

  const validatedUrl = await isAllowedProxyTarget(targetUrl.trim());
  if (!validatedUrl) {
    res.status(403).json({ error: 'Forbidden: proxy target is not an allowed HTTPS media host' });
    return;
  }

  const rangeHeader = req.headers.range;
  const fetchHeaders: Record<string, string> = {
    'User-Agent': 'com.google.ios.youtube/21.03.1 (iPhone16,2; U; CPU iOS 18_2 like Mac OS X;)',
  };
  if (rangeHeader) {
    fetchHeaders['Range'] = rangeHeader;
  }

  const upstreamAbort = new AbortController();
  const headerTimeout = setTimeout(() => upstreamAbort.abort(), 15000);
  res.on('close', () => {
    if (!res.writableEnded) {
      upstreamAbort.abort();
    }
  });

  try {
    console.log(`[YT Route] Proxy relaying URL: ${validatedUrl.origin}${validatedUrl.pathname}`);
    const response = await fetch(validatedUrl.toString(), { headers: fetchHeaders, signal: upstreamAbort.signal });
    clearTimeout(headerTimeout);

    if (!response.ok && response.status !== 206) {
      console.warn(`[YT Route] Proxy relay failed (${response.status}) for ${validatedUrl.origin}`);
      response.body?.cancel().catch(() => {});
      res.status(response.status).json({ error: `Upstream returned status ${response.status}` });
      return;
    }

    if (!response.body) {
      res.end();
      return;
    }

    const { prefix, stream: nodeStream } = await peekWebStream(response.body as any, 12);

    if (prefix.length === 0) {
      console.warn(`[YT Route] Proxy relay got an empty body from ${validatedUrl.origin}`);
      nodeStream.destroy();
      res.status(502).json({ error: 'Upstream returned an empty response' });
      return;
    }

    if (looksLikeNonMediaPayload(prefix)) {
      const snippet = prefix.toString('utf-8').replace(/[\x00-\x1f]/g, '');
      console.warn(`[YT Route] Proxy relay got a non-media payload from ${validatedUrl.origin}: ${snippet}`);
      nodeStream.destroy();
      res.status(502).json({ error: 'Upstream did not return media' });
      return;
    }

    const sniffedType = sniffAudioMimeType(prefix);
    const contentType = sniffedType || response.headers.get('content-type') || 'audio/mp4';

    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=1800',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    };

    const upstreamContentRange = response.headers.get('content-range');
    const upstreamContentLength = response.headers.get('content-length');

    if (upstreamContentRange) headers['Content-Range'] = upstreamContentRange;
    if (upstreamContentLength) headers['Content-Length'] = upstreamContentLength;

    res.writeHead(response.status === 206 ? 206 : 200, headers);
    nodeStream.pipe(res);
    res.on('close', () => {
      if (!res.writableEnded) {
        try { nodeStream.destroy(); } catch {}
      }
    });
  } catch (err: any) {
    clearTimeout(headerTimeout);
    console.error('[YT Route] Proxy relay error:', err?.message || err);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Relay failed' });
    }
  } finally {
    clearTimeout(headerTimeout);
  }
});

/**
 * GET /api/yt/stream/:videoId
 */
router.get('/stream/:videoId', async (req: Request, res: Response) => {
  const { videoId } = req.params;
  const quality = (req.query.quality as string) || 'high';
  const validQualities = ['high', 'medium', 'low'];
  const selectedQuality = validQualities.includes(quality) ? quality as 'high' | 'medium' | 'low' : 'high';
  const bypassCache = !!req.query.retry;

  if (!videoId || !isValidVideoId(videoId)) {
    res.status(400).json({ error: 'Invalid video ID' });
    return;
  }

  // Quality-aware cache path
  const cacheKey = `${videoId}-${selectedQuality}`;
  const finalName = `${cacheKey}.cache`;
  const cacheFilePath = path.join(CACHE_DIR, finalName);
  const metaFilePath = path.join(CACHE_DIR, `${cacheKey}.meta.json`);
  try {
    await fsPromises.access(cacheFilePath);
    console.log(`[YT Route] Serving ${videoId} (${selectedQuality}) from local cache`);
    let cachedContentType = 'audio/mp4';
    let cachedMeta: any = {};
    try {
      const metaRaw = await fsPromises.readFile(metaFilePath, 'utf-8');
      cachedMeta = JSON.parse(metaRaw);
      cachedContentType = cachedMeta.contentType || 'audio/mp4';
    } catch {}
    const cacheHeaders: Record<string, string> = {
      'Content-Type': cachedContentType,
      'Cache-Control': 'public, max-age=86400',
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'X-Audio-Codec, X-Audio-Bitrate, X-Audio-Sample-Rate, X-Audio-Itag, X-Audio-Cache',
      'X-Audio-Cache': 'HIT',
    };
    if (cachedMeta.codec) cacheHeaders['X-Audio-Codec'] = String(cachedMeta.codec);
    if (cachedMeta.bitrateKbps) cacheHeaders['X-Audio-Bitrate'] = String(cachedMeta.bitrateKbps);
    if (cachedMeta.sampleRate) cacheHeaders['X-Audio-Sample-Rate'] = String(cachedMeta.sampleRate);
    if (cachedMeta.itag) cacheHeaders['X-Audio-Itag'] = String(cachedMeta.itag);
    res.sendFile(cacheFilePath, {
      headers: cacheHeaders
    }, (sendErr) => {
      if (sendErr && !res.headersSent) {
        res.status(404).json({ error: 'Cached file unavailable' });
      }
    });
    return;
  } catch {}

  const isDiskCacheEnabled = process.env.ENABLE_DISK_CACHE !== 'false';
  const hasRangeHeader = Boolean(req.headers.range);

  if (isDiskCacheEnabled && hasRangeHeader && !activeCacheDownloads.has(cacheKey)) {
    // Only trigger background cache download for ranged playback; non-ranged responses tee live bytes.
    cacheDownloadQueue.run(() => downloadAndCache(videoId, selectedQuality)).catch((err) => {
      console.error(`[YT Route] Background caching failed for ${videoId}:`, err);
    });
  }

  const handleFailure = async () => {
    await streamViaPipe(videoId, res, req, selectedQuality);
  };

  try {
    const streamInfo = await getAudioStreamUrl(videoId, selectedQuality, bypassCache);
    
    if (res.destroyed || res.writableEnded) {
      console.log(`[YT Route] Client aborted connection during URL extraction for ${videoId}`);
      return;
    }
    
    if (streamInfo && streamInfo.url) {
      const cacheTarget = {
        cacheKey,
        finalName,
        finalPath: cacheFilePath,
        metaPath: metaFilePath,
        title: streamInfo.title,
        artist: streamInfo.artist,
        duration: streamInfo.duration,
        codec: streamInfo.codec,
        bitrateKbps: streamInfo.bitrateKbps,
        sampleRate: streamInfo.sampleRate,
        itag: streamInfo.itag,
        persistCache: isDiskCacheEnabled && !hasRangeHeader,
      };
      await proxyUrl(streamInfo.url, streamInfo.contentType, streamInfo.filesize, req, res, handleFailure, cacheTarget);
    } else {
      await handleFailure();
    }
  } catch (error: any) {
    console.error('[YT Route] Stream error:', error?.message || error);
    if (!res.headersSent) {
      res.status(404).json({ error: 'UNABLE_TO_RESOLVE', code: 'UNABLE_TO_RESOLVE' });
    }
  }
});

/**
 * Fallback streaming: pipe yt-dlp stdout directly to HTTP response.
 */
async function streamViaPipe(videoId: string, res: Response, req: Request, quality: 'high' | 'medium' | 'low' = 'high') {
  let poolHandle;
  try {
    poolHandle = await ytdlpPool.acquire();
  } catch (err: any) {
    if (!res.headersSent) {
      res.status(503).json({ error: 'Server is busy, queue full. Please try again later.' });
    }
    return;
  }

  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      poolHandle.release();
    }
  };

  try {
    const { stream, process: child } = await spawnAudioStream(videoId, quality);
    poolHandle.registerProcess(child);

    let headersSent = false;

    stream.once('data', (chunk: Buffer) => {
      if (!headersSent && !res.headersSent) {
        headersSent = true;
        const sniffed = sniffAudioMimeType(chunk) || 'audio/webm';
        res.writeHead(200, {
          'Access-Control-Allow-Origin': '*',
          'Content-Type': sniffed,
          'Cache-Control': 'public, max-age=1800',
          'Transfer-Encoding': 'chunked',
        });
      }
      if (!res.writableEnded && !res.destroyed) {
        res.write(chunk);
      }
      // Pipe remaining chunks with native Node backpressure (never double-write chunk #0)
      stream.pipe(res);
    });

    stream.on('end', () => {
      if (!res.writableEnded) res.end();
      release();
    });

    stream.on('error', (err) => {
      console.error('[YT Route] Pipe stream error:', err);
      if (!res.writableEnded) res.end();
      release();
    });

    child.on('exit', (code) => {
      if (code !== 0) {
        console.warn(`[YT Route] yt-dlp exited with code ${code}`);
      }
      if (!res.writableEnded) res.end();
      release();
    });

    res.on('close', () => {
      if (!res.writableEnded) {
        stream.unpipe(res);
        child.kill('SIGTERM');
      }
      release();
    });
  } catch (error: any) {
    console.error('[YT Route] Pipe fallback error:', error?.message || error);
    if (!res.headersSent) {
      res.status(404).json({ error: 'UNABLE_TO_RESOLVE', code: 'UNABLE_TO_RESOLVE' });
    }
    release();
  }
}

/**
 * GET /api/yt/download/:videoId?name=...
 * Download audio file by piping yt-dlp stdout directly.
 */
router.get('/download/:videoId', async (req: Request, res: Response) => {
  const { videoId } = req.params;
  const rawName = typeof req.query.name === 'string' && req.query.name.trim() ? req.query.name.trim() : videoId;
  const safeName = rawName.replace(/[<>:"/\\|?*]/g, '_');
  const isCloudHosting = process.env.RENDER === 'true' || 
                         process.env.FLY_APP_NAME || 
                         process.env.CLOUD_HOSTING === 'true';
  const hasAuth = !!getCookieHeader();
  const canUseYtDlp = !isCloudHosting || hasAuth;

  const handleDownloadFailure = async () => {
    if (!canUseYtDlp) {
      if (!res.headersSent) {
        res.status(404).json({ error: 'UNABLE_TO_RESOLVE', code: 'UNABLE_TO_RESOLVE' });
      }
      return;
    }

    let poolHandle;
    try {
      poolHandle = await ytdlpPool.acquire();
    } catch (err: any) {
      if (!res.headersSent) {
        res.status(503).json({ error: 'Server busy. Try again later.' });
      }
      return;
    }

    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        poolHandle.release();
      }
    };

    try {
      const fileName = `${safeName}.m4a`;
      const { stream, process: child } = await spawnAudioStream(videoId);
      poolHandle.registerProcess(child);

      let hasData = false;

      stream.on('data', (chunk: Buffer) => {
        if (!hasData) {
          hasData = true;
          res.setHeader('Content-Type', 'audio/mp4');
          res.setHeader('Content-Disposition', buildContentDisposition(fileName));
          res.setHeader('Transfer-Encoding', 'chunked');
        }
        if (!res.writableEnded) {
          res.write(chunk);
        }
      });

      stream.on('end', () => {
        if (!res.writableEnded) res.end();
        release();
      });

      stream.on('error', (err) => {
        console.error('[YT Route] Download stream error:', err);
        if (!res.headersSent) {
          res.status(500).json({ error: 'Download stream failed' });
        } else if (!res.writableEnded) {
          res.end();
        }
        release();
      });

      child.on('exit', (code) => {
        if (!hasData && !res.headersSent) {
          res.status(500).json({ error: `yt-dlp failed with code ${code}` });
        } else if (!res.writableEnded) {
          res.end();
        }
        release();
      });

      req.on('close', () => {
        child.kill('SIGTERM');
        release();
      });
    } catch (error: any) {
      console.error('[YT Route] Download error:', error?.message || error);
      if (!res.headersSent) {
        res.status(404).json({ error: 'UNABLE_TO_RESOLVE', code: 'UNABLE_TO_RESOLVE' });
      }
      release();
    }
  };

  try {
    const streamInfo = await getAudioStreamUrl(videoId, 'high');
    if (streamInfo && streamInfo.url) {
      const ext = extFromMime(streamInfo.contentType);
      const fileName = `${safeName}.${ext}`;
      
      res.setHeader('Content-Type', streamInfo.contentType);
      res.setHeader('Content-Disposition', buildContentDisposition(fileName));
      if (streamInfo.filesize > 0) {
        res.setHeader('Content-Length', streamInfo.filesize.toString());
      }
      
      console.log(`[YT Download] Proxy fetching download URL: ${streamInfo.url}`);
      const response = await fetchWithTimeout(streamInfo.url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        }
      }, 60000);

      if (!response.ok) {
        response.body?.cancel().catch(() => {});
        throw new Error(`Failed to fetch download stream: ${response.status}`);
      }

      if (response.body) {
        const nodeStream = Readable.fromWeb(response.body as any);
        res.on('close', () => {
          if (!res.writableEnded) nodeStream.destroy();
        });
        nodeStream.pipe(res);
      } else {
        res.end();
      }
      return;
    } else {
      await handleDownloadFailure();
    }
  } catch (err) {
    console.error('[YT Download] Proxy download failed, falling back to yt-dlp:', err);
    await handleDownloadFailure();
  }
});

/**
 * GET /api/yt/info/:videoId
 */
router.get('/info/:videoId', async (req: Request, res: Response) => {
  const { videoId } = req.params;

  if (!videoId || !isValidVideoId(videoId)) {
    res.status(400).json({ error: 'Invalid video ID' });
    return;
  }

  try {
    const info = await getVideoInfo(videoId);
    if (!info) {
      res.status(404).json({ error: 'Video info not found' });
      return;
    }
    res.json(info);
  } catch (error) {
    console.error('[YT Route] Info error:', error);
    res.status(500).json({ error: 'Failed to get video info' });
  }
});

/**
 * GET /api/yt/radio
 * Fetch recommended tracks for a song from YouTube Music.
 */
router.get('/radio', async (req: Request, res: Response) => {
  let videoId = typeof req.query.videoId === 'string' ? req.query.videoId.trim() : '';
  const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
  const artist = typeof req.query.artist === 'string' ? req.query.artist.trim() : '';

  if (!videoId && !title && !artist) {
    res.status(400).json({ error: 'videoId or title/artist query parameters are required' });
    return;
  }

  try {
    if (!videoId && title && artist) {
      console.log(`[YT Route] Resolving videoId for similar mix: ${artist} - ${title}`);
      const searchResults = await searchYouTube(`${artist} ${title}`);
      if (searchResults && searchResults.length > 0) {
        videoId = searchResults[0].videoId;
      }
    }

    if (!videoId || !isValidVideoId(videoId)) {
      console.log(`[YT Route] No videoId resolved, falling back to search for radio: ${artist} - ${title}`);
      const searchResults = await searchYouTube(`${artist} ${title}`);
      res.json(searchResults.map(item => ({
        id: `yt-${item.videoId}`,
        title: item.title,
        artist: item.artist,
        album: item.album || 'Single',
        duration: item.duration,
        coverArtUrl: item.coverArtUrl,
        source: 'youtube',
        streamUrl: `/api/yt/stream/${item.videoId}`,
        videoId: item.videoId,
        addedAt: Date.now()
      })));
      return;
    }

    console.log(`[YT Route] Fetching radio recommendations for videoId: ${videoId}`);
    const tracks = await getRelatedTracks(videoId);

    console.log(`[YT Route] Found ${tracks.length} radio recommendations for videoId: ${videoId}`);
    res.json(tracks);
  } catch (error: any) {
    console.error('[YT Route] Radio recommendations error:', error?.message || error);
    res.status(500).json({ error: 'Failed to retrieve radio recommendations' });
  }
});

/**
 * POST /api/yt/prefetch
 * Prefetch stream URLs for upcoming tracks in the background.
 */
router.post('/prefetch', (req: Request, res: Response) => {
  const { videoIds } = req.body as { videoIds: string[] };

  if (!videoIds || !Array.isArray(videoIds)) {
    res.status(400).json({ error: 'videoIds array is required' });
    return;
  }

  // Cap prefetch queue to prevent abuse and unbounded concurrency
  const MAX_PREFETCH = 5;
  const capped = videoIds.slice(0, MAX_PREFETCH);

  for (const id of capped) {
    if (typeof id === 'string' && isValidVideoId(id)) {
      cacheDownloadQueue.run(() => getAudioStreamUrl(id)).catch((err) => {
        console.error(`[YT Route] Prefetch failed for ${id}:`, err?.message || err);
      });
    }
  }

  res.json({ status: 'queued', count: capped.length });
});

/**
 * GET /api/yt/instances
 * Expose working Cobalt instances for client-side resolving fallback.
 */
router.get('/instances', (req: Request, res: Response) => {
  try {
    res.json({ cobalt: getCobaltInstances() });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || error });
  }
});

export default router;
