import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import * as path from 'path';
import * as fsPromises from 'fs/promises';
import * as crypto from 'crypto';
import { MetadataService } from '../services/metadataService';
import { getUploadsDir } from '../utils/paths';

const router = Router();
const uploadDir = getUploadsDir('tracks');
const PARSE_CONCURRENCY = 4;

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, uploadDir);
  },
  filename: (_req, file, cb) => {
    const random = crypto.randomBytes(8).toString('hex');
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${Date.now()}-${random}${ext}`);
  },
});

const fileFilter = (_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const allowedExts = ['.mp3', '.flac', '.wav', '.aac', '.m4a', '.ogg', '.opus', '.aiff', '.wma', '.webm'];
  const ext = path.extname(file.originalname).toLowerCase();

  const isAudioMime =
    file.mimetype.startsWith('audio/') ||
    file.mimetype === 'application/octet-stream' ||
    file.mimetype === 'video/webm' ||
    file.mimetype === 'video/ogg';

  if (allowedExts.includes(ext) && isAudioMime) {
    cb(null, true);
  } else {
    cb(new Error(`Invalid file type. Only authorized audio formats are accepted: ${allowedExts.join(', ')}`));
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 100 * 1024 * 1024, // 100 MB per file limit
  },
});

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (nextIdx < items.length) {
        const idx = nextIdx++;
        results[idx] = await worker(items[idx]);
      }
    })
  );
  return results;
}

const handleMulterUpload = (req: Request, res: Response, next: NextFunction) => {
  upload.array('files', 5)(req, res, (err: any) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      res.status(status).json({ error: err.message });
      return;
    }
    res.status(400).json({ error: err?.message || 'Invalid upload request' });
  });
};

// POST /api/upload
router.post('/', handleMulterUpload, async (req: Request, res: Response) => {
  const files = (req.files as Express.Multer.File[]) || [];
  if (files.length === 0) {
    res.status(400).json({ error: 'No files were uploaded.' });
    return;
  }

  try {
    const tracks = await mapWithConcurrency(files, PARSE_CONCURRENCY, async (file) => {
      const metadata = await MetadataService.parseTrack(
        file.path,
        file.originalname,
        file.size
      );
      const filename = path.basename(file.path);

      return {
        id: crypto.randomBytes(16).toString('hex'),
        title: metadata.title,
        artist: metadata.artist,
        album: metadata.album,
        genre: metadata.genre,
        year: metadata.year,
        trackNumber: metadata.trackNumber,
        duration: metadata.duration,
        bitrate: metadata.bitrate,
        sampleRate: metadata.sampleRate,
        fileSize: metadata.fileSize,
        mimeType: file.mimetype,
        coverArtUrl: metadata.coverArtUrl,
        source: 'local',
        streamUrl: `/api/stream/${filename}`,
        filePath: filename,
        addedAt: Date.now(),
      };
    });

    res.status(200).json({ success: true, tracks });
  } catch (error: any) {
    console.error('Error in track upload route:', error);
    await Promise.all(
      files.map((file) => fsPromises.unlink(file.path).catch(() => {}))
    );
    res.status(500).json({ error: error.message || 'Failed to process files.' });
  }
});

export default router;
