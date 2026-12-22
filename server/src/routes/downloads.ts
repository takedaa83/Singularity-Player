import { Router, Request, Response } from 'express';
import { downloadManager, DownloadJob } from '../services/downloadManager';
import { getUploadsDir } from '../utils/paths';
import path from 'path';
import * as fsPromises from 'fs/promises';

const router = Router();

/**
 * POST /api/downloads/start
 * Start a YouTube download job.
 */
router.post('/start', async (req: Request, res: Response) => {
  const { videoId } = req.body;

  if (!videoId || typeof videoId !== 'string') {
    res.status(400).json({ error: 'videoId is required' });
    return;
  }

  try {
    const jobId = await downloadManager.startDownload(videoId);
    res.json({ jobId });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Failed to start download' });
  }
});

/**
 * GET /api/downloads/progress/:jobId
 * Server-Sent Events (SSE) stream for real-time download progress.
 */
router.get('/progress/:jobId', (req: Request, res: Response) => {
  const { jobId } = req.params;
  const job = downloadManager.getJob(jobId);

  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  res.write(`data: ${JSON.stringify(job)}\n\n`);

  if (job.status === 'completed' || job.status === 'failed') {
    res.end();
    return;
  }

  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    downloadManager.off('update', onUpdate);
    res.off('close', cleanup);
    if (!res.writableEnded) {
      res.end();
    }
  };

  const onUpdate = (updatedJob: DownloadJob) => {
    if (closed || res.writableEnded) return;
    if (updatedJob.id === jobId) {
      res.write(`data: ${JSON.stringify(updatedJob)}\n\n`);
      if (updatedJob.status === 'completed' || updatedJob.status === 'failed') {
        cleanup();
      }
    }
  };

  downloadManager.on('update', onUpdate);
  req.on('close', cleanup);
  res.on('close', cleanup);
});

/**
 * GET /api/downloads/file/:jobId
 * Serves the downloaded file.
 */
router.get('/file/:jobId', async (req: Request, res: Response) => {
  const { jobId } = req.params;
  const job = downloadManager.getJob(jobId);

  if (!job || job.status !== 'completed' || !job.filePath) {
    res.status(400).json({ error: 'File is not ready or download failed' });
    return;
  }

  const safeFilename = path.basename(job.filePath);
  if (!safeFilename || safeFilename.startsWith('.')) {
    res.status(400).json({ error: 'Invalid file path' });
    return;
  }

  const tracksDir = getUploadsDir('tracks');
  const filePath = path.join(tracksDir, safeFilename);
  try {
    await fsPromises.access(filePath);
  } catch {
    res.status(404).json({ error: 'File not found on server' });
    return;
  }

  const downloadName = typeof req.query.name === 'string' && req.query.name.trim()
    ? path.basename(req.query.name.trim())
    : safeFilename;
  res.download(filePath, downloadName, (err) => {
    if (err && !res.headersSent) {
      res.status(500).json({ error: 'Failed to stream download file' });
    }
  });
});

/**
 * DELETE /api/downloads/cancel/:jobId
 * Cancels a running download job.
 */
router.delete('/cancel/:jobId', (req: Request, res: Response) => {
  const { jobId } = req.params;
  const job = downloadManager.getJob(jobId);

  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }

  downloadManager.cancelDownload(jobId);
  res.json({ success: true, message: 'Download cancelled' });
});

export default router;
