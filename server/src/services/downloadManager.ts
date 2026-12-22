import { EventEmitter } from 'events';
import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import fs from 'fs';
import * as fsPromises from 'fs/promises';
import { Writable } from 'stream';
import { pipeline } from 'stream/promises';
import { Readable } from 'stream';
import { ytdlpPool } from './processPool';
import { isValidVideoId, getYtDlpPath, ytDlpReady, getAudioStreamUrl } from './youtubeService';
import { getCookieFilePath } from './youtubeAuth';
import { getUploadsDir } from '../utils/paths';
import { fetchWithTimeout } from '../utils/http';

export interface DownloadJob {
  id: string;
  videoId: string;
  status: 'queued' | 'active' | 'completed' | 'failed';
  progress: number;
  speed: string;
  eta: string;
  error?: string;
  filePath?: string;
}

const MAX_STDERR_BYTES = 16 * 1024;

function extFromContentType(contentType?: string | null): string {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('webm')) return '.webm';
  if (ct.includes('ogg') || ct.includes('opus')) return '.opus';
  if (ct.includes('mpeg') || ct.includes('mp3')) return '.mp3';
  if (ct.includes('flac')) return '.flac';
  if (ct.includes('wav')) return '.wav';
  if (ct.includes('aac')) return '.aac';
  return '.m4a';
}

async function fileExistsWithSize(filePath: string, minBytes: number): Promise<boolean> {
  try {
    const stat = await fsPromises.stat(filePath);
    return stat.size > minBytes;
  } catch {
    return false;
  }
}

class DownloadManager extends EventEmitter {
  private jobs = new Map<string, DownloadJob>();
  private activeProcesses = new Map<string, ChildProcess>();
  private activeControllers = new Map<string, AbortController>();
  private cancelledJobs = new Set<string>();
  private readonly MAX_COMPLETED_HISTORY = 100;

  constructor() {
    super();
    this.setMaxListeners(50);
  }

  private pruneOldJobs() {
    const finished = Array.from(this.jobs.entries())
      .filter(([_, job]) => job.status === 'completed' || job.status === 'failed');

    if (finished.length > this.MAX_COMPLETED_HISTORY) {
      const toRemove = finished.slice(0, finished.length - this.MAX_COMPLETED_HISTORY);
      for (const [id] of toRemove) {
        this.jobs.delete(id);
        this.cancelledJobs.delete(id);
      }
    }
  }

  getJob(id: string): DownloadJob | undefined {
    return this.jobs.get(id);
  }

  async startDownload(videoId: string): Promise<string> {
    if (!isValidVideoId(videoId)) {
      throw new Error('Invalid Video ID');
    }

    this.pruneOldJobs();

    const jobId = `job-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const job: DownloadJob = {
      id: jobId,
      videoId,
      status: 'queued',
      progress: 0,
      speed: '0 KB/s',
      eta: '0s',
    };

    this.jobs.set(jobId, job);
    this.emit('update', job);

    this.runJob(jobId).catch((err) => {
      console.error(`Job ${jobId} failed:`, err);
    });

    return jobId;
  }

  private async downloadDirectStream(
    streamUrl: string,
    outputPath: string,
    jobId: string,
    signal: AbortSignal
  ): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || signal.aborted) return false;

    const response = await fetchWithTimeout(streamUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Referer': 'https://music.youtube.com/',
        'Origin': 'https://music.youtube.com',
      },
      signal,
      timeoutMs: 120000,
    });

    if (!response.ok || !response.body) {
      response.body?.cancel().catch(() => {});
      throw new Error(`Direct stream returned HTTP status ${response.status}`);
    }

    const contentLengthHeader = response.headers.get('content-length');
    const contentLength = contentLengthHeader ? parseInt(contentLengthHeader, 10) : 0;

    let downloadedBytes = 0;
    let lastTime = Date.now();
    let lastBytes = 0;

    const progressTracker = new Writable({
      write: (chunk, _encoding, callback) => {
        downloadedBytes += chunk.length;
        const now = Date.now();
        if (now - lastTime >= 400) {
          const timeDiff = (now - lastTime) / 1000;
          const bytesDiff = downloadedBytes - lastBytes;
          const bytesPerSec = timeDiff > 0 ? bytesDiff / timeDiff : 0;

          job.speed = bytesPerSec > 1024 * 1024
            ? `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`
            : `${Math.round(bytesPerSec / 1024)} KB/s`;

          if (contentLength > 0) {
            job.progress = Math.min(99, Math.round((downloadedBytes / contentLength) * 100));
            const remainingBytes = Math.max(0, contentLength - downloadedBytes);
            const remainingSec = bytesPerSec > 0 ? Math.round(remainingBytes / bytesPerSec) : 0;
            job.eta = remainingSec > 60
              ? `${Math.floor(remainingSec / 60)}m ${remainingSec % 60}s`
              : `${remainingSec}s`;
          }
          this.emit('update', job);
          lastTime = now;
          lastBytes = downloadedBytes;
        }
        callback();
      },
    });

    const nodeStream = Readable.fromWeb(response.body as any);
    const fileStream = fs.createWriteStream(outputPath);

    // Track progress with backpressure via PassThrough-like piping using pipeline
    nodeStream.on('data', (chunk: Buffer) => {
      progressTracker.write(chunk);
    });

    try {
      await pipeline(nodeStream, fileStream, { signal });
      progressTracker.end();
      return await fileExistsWithSize(outputPath, 1024);
    } catch (streamErr) {
      progressTracker.destroy();
      fileStream.destroy();
      if (signal.aborted) return false;
      throw streamErr;
    }
  }

  private async runJob(jobId: string) {
    const job = this.jobs.get(jobId);
    if (!job || this.cancelledJobs.has(jobId)) return;

    const tracksDir = getUploadsDir('tracks');
    const controller = new AbortController();
    this.activeControllers.set(jobId, controller);

    let safeFilename = `${jobId}.m4a`;
    let outputPath = path.join(tracksDir, safeFilename);
    let poolHandle: Awaited<ReturnType<typeof ytdlpPool.acquire>> | null = null;

    try {
      job.status = 'active';
      this.emit('update', job);

      // Strategy 1: Direct InnerTube / Cobalt stream (does NOT consume a yt-dlp process pool slot)
      try {
        console.log(`[DownloadManager] Attempting pre-signed stream resolution for ${job.videoId}...`);
        const streamInfo = await getAudioStreamUrl(job.videoId, 'high');
        if (this.cancelledJobs.has(jobId) || controller.signal.aborted) return;
        if (streamInfo && streamInfo.url) {
          const ext = extFromContentType(streamInfo.contentType);
          safeFilename = `${jobId}${ext}`;
          outputPath = path.join(tracksDir, safeFilename);

          console.log(`[DownloadManager] Resolved stream URL for ${job.videoId}. Starting direct pipe...`);
          const success = await this.downloadDirectStream(
            streamInfo.url,
            outputPath,
            jobId,
            controller.signal
          );

          if (success && !this.cancelledJobs.has(jobId)) {
            job.status = 'completed';
            job.progress = 100;
            job.speed = '0 KB/s';
            job.eta = '0s';
            job.filePath = safeFilename;
            return;
          }
        }
      } catch (directErr: any) {
        if (this.cancelledJobs.has(jobId) || controller.signal.aborted) return;
        console.warn(`[DownloadManager] Direct stream pipe failed for ${job.videoId} (${directErr?.message}). Falling back to yt-dlp...`);
      }

      if (this.cancelledJobs.has(jobId) || controller.signal.aborted) return;

      // Strategy 2: yt-dlp fallback (acquires process pool slot only when spawning yt-dlp)
      poolHandle = await ytdlpPool.acquire({ signal: controller.signal, timeoutMs: 60000 });
      if (this.cancelledJobs.has(jobId) || controller.signal.aborted) return;

      const outputTemplate = path.join(tracksDir, `${jobId}.%(ext)s`);
      const ytUrl = `https://www.youtube.com/watch?v=${job.videoId}`;
      const args = [
        '--no-warnings',
        '--no-playlist',
        '--extractor-args', 'youtube:player_client=ios,web,android',
        '--user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        '-f', '251/140/bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best',
        '-o', outputTemplate,
      ];

      const cookieFile = getCookieFilePath();
      if (cookieFile) {
        try {
          await fsPromises.access(cookieFile);
          args.push('--cookies', cookieFile);
        } catch {}
      }
      args.push(ytUrl);

      if (ytDlpReady) {
        await ytDlpReady;
      }
      if (this.cancelledJobs.has(jobId) || controller.signal.aborted) return;

      const executablePath = getYtDlpPath();
      const child = spawn(executablePath, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      poolHandle.registerProcess(child);
      this.activeProcesses.set(jobId, child);

      let stderrOutput = '';
      let spawnError: Error | null = null;

      child.stdout.on('data', (data: Buffer) => {
        this.parseProgress(jobId, data.toString());
      });

      child.stderr.on('data', (data: Buffer) => {
        const line = data.toString();
        if (stderrOutput.length < MAX_STDERR_BYTES) {
          stderrOutput = (stderrOutput + line).slice(-MAX_STDERR_BYTES);
        }
        this.parseProgress(jobId, line);
      });

      const timeoutMs = 20 * 60 * 1000;
      const downloadTimeout = setTimeout(() => {
        if (child.exitCode === null) {
          console.warn(`[DownloadManager] Job ${jobId} timed out after 20 minutes. Killing process.`);
          child.kill('SIGKILL');
        }
      }, timeoutMs);
      downloadTimeout.unref?.();

      const exitCode = await new Promise<number | null>((resolve) => {
        child.once('exit', (code) => {
          clearTimeout(downloadTimeout);
          resolve(code);
        });
        child.once('error', (err) => {
          clearTimeout(downloadTimeout);
          spawnError = err;
          resolve(-1);
        });
      });

      if (this.cancelledJobs.has(jobId) || controller.signal.aborted) {
        job.status = 'failed';
        job.error = 'Cancelled by user';
        return;
      }

      if (spawnError) {
        job.status = 'failed';
        job.error = `Download process error: ${(spawnError as Error).message}`;
        return;
      }

      if (exitCode === 0) {
        // Locate the actual container extension written by yt-dlp
        const files = await fsPromises.readdir(tracksDir);
        const match = files.find((f) => f.startsWith(`${jobId}.`) && !f.endsWith('.part') && !f.endsWith('.ytdl'));
        if (match && (await fileExistsWithSize(path.join(tracksDir, match), 0))) {
          safeFilename = match;
          outputPath = path.join(tracksDir, match);
          job.status = 'completed';
          job.progress = 100;
          job.speed = '0 KB/s';
          job.eta = '0s';
          job.filePath = safeFilename;
          return;
        }
      }

      job.status = 'failed';
      const cleanErr = stderrOutput.split('\n').map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith('[download]')).pop();
      job.error = cleanErr || `Download failed with exit code ${exitCode}`;
    } catch (err: any) {
      if (this.cancelledJobs.has(jobId)) {
        job.status = 'failed';
        job.error = 'Cancelled by user';
      } else {
        job.status = 'failed';
        job.error = err?.message || 'Unknown download error';
      }
    } finally {
      poolHandle?.release();
      this.activeProcesses.delete(jobId);
      this.activeControllers.delete(jobId);

      if (job.status === 'failed') {
        try {
          const files = await fsPromises.readdir(tracksDir);
          await Promise.all(
            files
              .filter((file) => file.startsWith(`${jobId}.`))
              .map(async (file) => {
                try {
                  await fsPromises.unlink(path.join(tracksDir, file));
                  console.log(`[DownloadManager] Cleaned up aborted/partial file: ${file}`);
                } catch {}
              })
          );
        } catch (cleanupErr) {
          console.error(`[DownloadManager] Failed to clean up temp files for ${jobId}:`, cleanupErr);
        }
      }

      this.emit('update', job);
    }
  }

  cancelDownload(jobId: string) {
    const job = this.jobs.get(jobId);
    if (!job || job.status === 'completed') return;

    this.cancelledJobs.add(jobId);

    const controller = this.activeControllers.get(jobId);
    if (controller) {
      try {
        controller.abort();
      } catch {}
    }

    const proc = this.activeProcesses.get(jobId);
    if (proc) {
      try {
        proc.kill('SIGTERM');
        const killTimeout = setTimeout(() => {
          if (proc.exitCode === null && proc.signalCode === null) {
            console.warn(`[DownloadManager] Process for job ${jobId} did not exit after SIGTERM. Escalating to SIGKILL.`);
            try {
              proc.kill('SIGKILL');
            } catch {}
          }
        }, 2000);
        killTimeout.unref?.();
      } catch {}
    }

    job.status = 'failed';
    job.error = 'Cancelled by user';
    this.emit('update', job);
  }

  private parseProgress(jobId: string, output: string) {
    const job = this.jobs.get(jobId);
    if (!job || this.cancelledJobs.has(jobId)) return;

    const progressRegex = /\[download\]\s+([0-9.]+)\%\s+of\s+~?([0-9.]+\w+)\s+at\s+([0-9.]+\w+\/s)\s+ETA\s+([0-9:]+)/i;
    const match = output.match(progressRegex);

    if (match) {
      job.progress = parseFloat(match[1]);
      job.speed = match[3];
      job.eta = match[4];
      this.emit('update', job);
    }
  }
}

export const downloadManager = new DownloadManager();
