import { Router, Request, Response } from 'express';
import * as path from 'path';
import * as fs from 'fs';
import { getUploadsDir } from '../utils/paths';

const router = Router();

const ALLOWED_AUDIO_EXTS = ['.mp3', '.flac', '.wav', '.ogg', '.opus', '.m4a', '.aac', '.webm', '.aiff', '.wma'];

function getAudioContentType(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.flac': return 'audio/flac';
    case '.wav': return 'audio/wav';
    case '.ogg': return 'audio/ogg';
    case '.opus': return 'audio/ogg';
    case '.m4a':
    case '.aac': return 'audio/mp4';
    case '.webm': return 'audio/webm';
    case '.aiff': return 'audio/aiff';
    default: return 'audio/mpeg';
  }
}

function isLoopbackRequest(req: Request): boolean {
  const addr = (req.socket?.remoteAddress || req.ip || '').toLowerCase();
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

async function streamAudioFile(filePath: string, req: Request, res: Response): Promise<void> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    res.status(404).json({ error: 'Audio file not found' });
    return;
  }

  if (!stat.isFile()) {
    res.status(400).json({ error: 'Requested path is not a file' });
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  if (!ALLOWED_AUDIO_EXTS.includes(ext)) {
    res.status(400).json({ error: 'File is not a supported audio format' });
    return;
  }

  const fileSize = stat.size;
  const range = req.headers.range;
  const contentType = getAudioContentType(ext);

  const pipeWithCleanup = (file: fs.ReadStream) => {
    file.on('error', (err) => {
      console.error('[Stream Route Error]:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to stream audio file' });
      } else if (!res.destroyed) {
        res.destroy(err);
      }
    });
    res.on('close', () => {
      if (!res.writableEnded) {
        file.destroy();
      }
    });
    file.pipe(res);
  };

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.status(416).set({ 'Content-Range': `bytes */${fileSize}` }).send();
      return;
    }

    let start: number;
    let end: number;
    if (match[1] === '' && match[2] !== '') {
      // Suffix range: bytes=-500
      const suffixLength = parseInt(match[2], 10);
      if (isNaN(suffixLength) || suffixLength <= 0 || fileSize === 0) {
        res.status(416).set({ 'Content-Range': `bytes */${fileSize}` }).send();
        return;
      }
      start = Math.max(0, fileSize - suffixLength);
      end = fileSize - 1;
    } else {
      start = parseInt(match[1], 10);
      end = match[2] ? Math.min(parseInt(match[2], 10), fileSize - 1) : fileSize - 1;
    }

    if (isNaN(start) || isNaN(end) || start < 0 || start >= fileSize || end < start) {
      res.status(416).set({
        'Content-Range': `bytes */${fileSize}`
      }).send();
      return;
    }

    const chunksize = (end - start) + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunksize,
      'Content-Type': contentType,
      'Cache-Control': 'private, max-age=3600',
    });
    pipeWithCleanup(fs.createReadStream(filePath, { start, end }));
  } else {
    res.writeHead(200, {
      'Accept-Ranges': 'bytes',
      'Content-Length': fileSize,
      'Content-Type': contentType,
      'Cache-Control': 'private, max-age=3600',
    });
    pipeWithCleanup(fs.createReadStream(filePath));
  }
}

// GET /api/stream/local?path=...
router.get('/local', async (req: Request, res: Response) => {
  if (process.env.ALLOW_LOCAL_FS_API !== 'true' && !isLoopbackRequest(req)) {
    res.status(403).json({ error: 'Local filesystem streaming is restricted to localhost/desktop mode' });
    return;
  }

  const targetPath = req.query.path as string;
  if (!targetPath || typeof targetPath !== 'string') {
    res.status(400).json({ error: 'Missing path query parameter' });
    return;
  }

  // Prevent null-byte injection
  if (targetPath.includes('\0')) {
    res.status(400).json({ error: 'Invalid path' });
    return;
  }

  let normalized = path.resolve(targetPath);
  try {
    normalized = await fs.promises.realpath(normalized);
  } catch {
    res.status(404).json({ error: 'Audio file not found' });
    return;
  }

  // Block traversal into sensitive OS system directories
  const lowerNormalized = normalized.toLowerCase();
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
  if (blockedPrefixes.some((prefix) => lowerNormalized === prefix || lowerNormalized.startsWith(prefix + '\\') || lowerNormalized.startsWith(prefix + '/'))) {
    res.status(403).json({ error: 'Access to system directory is forbidden' });
    return;
  }

  await streamAudioFile(normalized, req, res);
});

// GET /api/stream/:filename
router.get('/:filename', (req: Request, res: Response) => {
  // Sanitize filename: strip any directory components to prevent traversal
  const filename = path.basename(req.params.filename);
  
  if (!filename || filename.startsWith('.')) {
    res.status(400).json({ error: 'Invalid filename' });
    return;
  }

  const filePath = path.join(getUploadsDir('tracks'), filename);
  streamAudioFile(filePath, req, res);
});

export default router;
