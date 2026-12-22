import { Router, Request, Response } from 'express';
import * as path from 'path';
import * as fsPromises from 'fs/promises';
import archiver from 'archiver';
import { getUploadsDir } from '../utils/paths';

const router = Router();
const MAX_BATCH_TRACKS = 200;

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fsPromises.access(filePath);
    return true;
  } catch {
    return false;
  }
}

// GET /api/download/single/:filename
router.get('/single/:filename', async (req: Request, res: Response) => {
  const filename = path.basename(req.params.filename || '');

  if (!filename || filename.startsWith('.')) {
    res.status(400).json({ error: 'Invalid filename' });
    return;
  }

  const filePath = path.join(getUploadsDir('tracks'), filename);

  if (!(await fileExists(filePath))) {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  const rawName = typeof req.query.name === 'string' && req.query.name.trim() ? path.basename(req.query.name.trim()) : filename;

  res.download(filePath, rawName, (err) => {
    if (err) {
      console.error('Error sending file for download:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Download failed' });
      }
    }
  });
});

interface BatchTrackInput {
  filePath: string;
  title?: string;
  artist?: string;
  album?: string;
  originalName?: string;
}

function sanitizeSegment(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[\/\\?%*:|"<>\.]/g, '_').trim();
  return cleaned || fallback;
}

// POST /api/download/batch
router.post('/batch', async (req: Request, res: Response) => {
  const { tracks } = req.body as { tracks: BatchTrackInput[] };

  if (!tracks || !Array.isArray(tracks) || tracks.length === 0) {
    res.status(400).json({ error: 'No tracks selected for batch download' });
    return;
  }

  if (tracks.length > MAX_BATCH_TRACKS) {
    res.status(400).json({ error: `Batch download is limited to ${MAX_BATCH_TRACKS} tracks at a time` });
    return;
  }

  const uploadsDir = getUploadsDir('tracks');
  const entries: Array<{ fullPath: string; zipPath: string }> = [];
  const usedZipPaths = new Map<string, number>();

  for (const track of tracks) {
    if (!track || typeof track.filePath !== 'string') continue;
    const safeFilePath = path.basename(track.filePath);
    if (!safeFilePath || safeFilePath.startsWith('.')) continue;

    const fullPath = path.join(uploadsDir, safeFilePath);
    if (!(await fileExists(fullPath))) {
      console.warn(`File not found: ${fullPath}, skipping in ZIP archive.`);
      continue;
    }

    const ext = path.extname(safeFilePath) || (typeof track.originalName === 'string' ? path.extname(track.originalName) : '') || '.mp3';
    const cleanArtist = sanitizeSegment(track.artist, 'Unknown Artist');
    const cleanAlbum = sanitizeSegment(track.album, 'Unknown Album');
    const cleanTitle = sanitizeSegment(track.title, 'Untitled Track');

    const baseZipPath = `${cleanArtist}/${cleanAlbum}/${cleanTitle}`;
    const count = usedZipPaths.get(baseZipPath) || 0;
    usedZipPaths.set(baseZipPath, count + 1);
    const zipPath = count === 0 ? `${baseZipPath}${ext}` : `${baseZipPath} (${count})${ext}`;

    entries.push({ fullPath, zipPath });
  }

  if (entries.length === 0) {
    res.status(404).json({ error: 'No valid files found for batch download' });
    return;
  }

  // Audio files are already compressed; level 0 avoids burning CPU on incompressible bytes.
  const archive = archiver('zip', { zlib: { level: 0 } });

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="music_collection.zip"');

  archive.on('error', (err) => {
    console.error('Archiver error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: err.message });
    } else {
      res.destroy(err);
    }
  });

  const onClose = () => {
    if (!res.writableEnded) {
      archive.abort();
    }
  };
  res.on('close', onClose);

  archive.pipe(res);

  for (const entry of entries) {
    archive.file(entry.fullPath, { name: entry.zipPath });
  }

  try {
    await archive.finalize();
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to finalize ZIP archive' });
    }
  } finally {
    res.off('close', onClose);
  }
});

export default router;
