import { Router, Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import * as musicMetadata from 'music-metadata';
import { MetadataService } from '../services/metadataService';

const router = Router();

const SUPPORTED_EXTENSIONS = new Set(['.mp3', '.m4a', '.flac', '.wav', '.ogg', '.aac', '.opus']);
const MAX_SCAN_LIMIT = 500;
const MAX_SCAN_DEPTH = 12;
const PARSE_CONCURRENCY = 6;

function getMimeType(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.flac': return 'audio/flac';
    case '.wav': return 'audio/wav';
    case '.ogg':
    case '.opus': return 'audio/ogg';
    case '.m4a':
    case '.aac': return 'audio/mp4';
    default: return 'audio/mpeg';
  }
}

function isLoopbackRequest(req: Request): boolean {
  const addr = (req.socket?.remoteAddress || req.ip || '').toLowerCase();
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

interface ScannedTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  mimeType: string;
  streamUrl: string;
  coverArtUrl?: string | null;
  filePath: string;
  source: 'local';
  addedAt: number;
}

async function scanDirectoryRecursively(
  dirPath: string,
  fileList: string[] = [],
  depth = 0
): Promise<string[]> {
  if (depth > MAX_SCAN_DEPTH || fileList.length >= MAX_SCAN_LIMIT) {
    return fileList;
  }
  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (fileList.length >= MAX_SCAN_LIMIT) break;
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        await scanDirectoryRecursively(fullPath, fileList, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (SUPPORTED_EXTENSIONS.has(ext)) {
          fileList.push(fullPath);
        }
      }
    }
  } catch (err) {
    console.warn(`[Local Scanner Error] Failed to scan directory ${dirPath}:`, err);
  }
  return fileList;
}

/**
 * POST /api/library/scan-folder
 * Scans a local PC folder path for audio tracks and returns parsed metadata.
 */
router.post('/scan-folder', async (req: Request, res: Response) => {
  if (process.env.ALLOW_LOCAL_FS_API !== 'true' && !isLoopbackRequest(req)) {
    res.status(403).json({ error: 'Local folder scanning is restricted to localhost/desktop mode' });
    return;
  }

  const { folderPath } = req.body as { folderPath: string };

  if (!folderPath || typeof folderPath !== 'string' || folderPath.includes('\0')) {
    res.status(400).json({ error: 'Valid folderPath string is required' });
    return;
  }

  let cleanPath = path.resolve(folderPath.trim());
  try {
    cleanPath = await fs.promises.realpath(cleanPath);
  } catch {
    res.status(404).json({ error: `Directory does not exist on PC: ${cleanPath}` });
    return;
  }

  // Prevent recursive scanning of root drives or system folders
  const rootRegex = /^[a-zA-Z]:\\?$/;
  if (cleanPath === '/' || cleanPath === '\\' || rootRegex.test(cleanPath)) {
    res.status(400).json({ error: 'Scanning an entire drive root is not permitted. Please select a specific music folder.' });
    return;
  }

  const lowerClean = cleanPath.toLowerCase();
  const blockedPrefixes = [
    'c:\\windows',
    'c:\\program files',
    'c:\\program files (x86)',
    '/etc',
    '/proc',
    '/sys',
    '/dev',
    '/root',
    '/var',
  ];
  if (blockedPrefixes.some((prefix) => lowerClean === prefix || lowerClean.startsWith(prefix + '\\') || lowerClean.startsWith(prefix + '/'))) {
    res.status(403).json({ error: 'Access to system directory is forbidden' });
    return;
  }

  console.log(`[Local Scanner] Starting scan of local PC folder: ${cleanPath}`);
  const audioFiles = await scanDirectoryRecursively(cleanPath);
  console.log(`[Local Scanner] Found ${audioFiles.length} supported audio files in ${cleanPath}`);

  const tracks: ScannedTrack[] = [];
  let cursor = 0;

  const parseOne = async (filePath: string): Promise<ScannedTrack | null> => {
    try {
      const fileName = path.basename(filePath);
      const ext = path.extname(fileName).toLowerCase();
      let title = path.parse(fileName).name;
      let artist = 'Unknown Artist';
      let album = 'Local Audio';
      let duration = 0;
      let coverArtUrl: string | null = null;

      try {
        const metadata = await musicMetadata.parseFile(filePath, { duration: true, skipCovers: false });
        if (metadata.common.title) title = metadata.common.title;
        if (metadata.common.artist) artist = metadata.common.artist;
        if (metadata.common.album) album = metadata.common.album;
        if (metadata.format.duration) duration = Math.round(metadata.format.duration);

        if (metadata.common.picture && metadata.common.picture.length > 0) {
          const pic = metadata.common.picture[0];
          if (pic.data && pic.data.length <= 5 * 1024 * 1024) {
            coverArtUrl = await MetadataService.saveCoverArt(pic.data, pic.format);
          }
        }
      } catch {
        // Fallback to filename title if tag parsing fails
      }

      const idHash = crypto.createHash('sha256').update(filePath).digest('hex').slice(0, 16);
      return {
        id: `local-${idHash}`,
        title,
        artist,
        album,
        duration,
        mimeType: getMimeType(ext),
        streamUrl: `/api/stream/local?path=${encodeURIComponent(filePath)}`,
        coverArtUrl,
        filePath,
        source: 'local',
        addedAt: Date.now(),
      };
    } catch (err) {
      console.warn(`[Local Scanner] Error parsing ${filePath}:`, err);
      return null;
    }
  };

  const workers = Array.from({ length: Math.min(PARSE_CONCURRENCY, audioFiles.length) }, async () => {
    while (cursor < audioFiles.length) {
      const idx = cursor++;
      const parsed = await parseOne(audioFiles[idx]);
      if (parsed) tracks.push(parsed);
    }
  });
  await Promise.all(workers);

  res.json({
    folderPath: cleanPath,
    totalFilesFound: audioFiles.length,
    scannedCount: tracks.length,
    tracks,
  });
});

export default router;
