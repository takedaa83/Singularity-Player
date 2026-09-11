import { EventEmitter } from 'events';
import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import fs from 'fs';
import { ytdlpPool } from './processPool';
import { isValidVideoId, getYtDlpPath, ytDlpReady, getAudioStreamUrl } from './youtubeService';
import { getCookieFilePath } from './youtubeAuth';
import { getUploadsDir } from '../utils/paths';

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

class DownloadManager extends EventEmitter {
  private jobs = new Map<string, DownloadJob>();
  private activeProcesses = new Map<string, ChildProcess>();
  private activeControllers = new Map<string, AbortController>();
  private readonly MAX_COMPLETED_HISTORY = 100;

  private pruneOldJobs() {
    const finished = Array.from(this.jobs.entries())
      .filter(([_, job]) => job.status === 'completed' || job.status === 'failed');

    if (finished.length > this.MAX_COMPLETED_HISTORY) {
      const toRemove = finished.slice(0, finished.length - this.MAX_COMPLETED_HISTORY);
      for (const [id] of toRemove) {
        this.jobs.delete(id);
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

    // Run download in background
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
    if (!job) return false;

    const response = await fetch(streamUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Referer': 'https://music.youtube.com/',
        'Origin': 'https://music.youtube.com',
      },
      signal,
    });

    if (!response.ok || !response.body) {
      throw new Error(`Direct stream returned HTTP status ${response.status}`);
    }

    const contentLengthHeader = response.headers.get('content-length');
    const contentLength = contentLengthHeader ? parseInt(contentLengthHeader, 10) : 0;
    const fileStream = fs.createWriteStream(outputPath);

    let downloadedBytes = 0;
    let lastTime = Date.now();
    let lastBytes = 0;

    const reader = response.body.getReader();

    try {
      while (true) {
        if (signal.aborted) {
          reader.cancel().catch(() => {});
          fileStream.destroy();
          return false;
        }

        const { done, value } = await reader.read();
        if (done) break;

        if (value) {
          downloadedBytes += value.length;
          fileStream.write(Buffer.from(value));
        }

        const now = Date.now();
        if (now - lastTime >= 400) {
          const timeDiff = (now - lastTime) / 1000;
          const bytesDiff = downloadedBytes - lastBytes;
          const bytesPerSec = timeDiff > 0 ? bytesDiff / timeDiff : 0;

          const speed = bytesPerSec > 1024 * 1024
            ? `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`
            : `${Math.round(bytesPerSec / 1024)} KB/s`;

          let progress = 0;
          let eta = '0s';
          if (contentLength > 0) {
            progress = Math.min(99, Math.round((downloadedBytes / contentLength) * 100));
            const remainingBytes = contentLength - downloadedBytes;
            const remainingSec = bytesPerSec > 0 ? Math.round(remainingBytes / bytesPerSec) : 0;
            eta = remainingSec > 60
              ? `${Math.floor(remainingSec / 60)}m ${remainingSec % 60}s`
              : `${remainingSec}s`;
          }

          job.progress = progress;
          job.speed = speed;
          job.eta = eta;
          this.emit('update', job);

          lastTime = now;
          lastBytes = downloadedBytes;
        }
      }

      await new Promise<void>((resolve, reject) => {
        fileStream.end(() => resolve());
        fileStream.on('error', reject);
      });

      return fs.existsSync(outputPath) && fs.statSync(outputPath).size > 1024;
    } catch (streamErr) {
      fileStream.destroy();
      throw streamErr;
    }
  }

  private async runJob(jobId: string) {
    const job = this.jobs.get(jobId);
    if (!job) return;

    let poolHandle;
    try {
      poolHandle = await ytdlpPool.acquire();
    } catch (err: any) {
      job.status = 'failed';
      job.error = 'Failed to acquire slot in queue';
      this.emit('update', job);
      return;
    }

    const tracksDir = getUploadsDir('tracks');
    const safeFilename = `${job.videoId}.m4a`;
    const outputPath = path.join(tracksDir, safeFilename);
    const controller = new AbortController();
    this.activeControllers.set(jobId, controller);

    try {
      job.status = 'active';
      this.emit('update', job);

      // Strategy 1: Direct InnerTube / Cobalt / Proxy pre-signed stream extraction (bypasses 403 Forbidden)
      try {
        console.log(`[DownloadManager] Attempting pre-signed stream resolution for ${job.videoId}...`);
        const streamInfo = await getAudioStreamUrl(job.videoId, 'high');
        if (streamInfo && streamInfo.url) {
          console.log(`[DownloadManager] Resolved stream URL for ${job.videoId}. Starting direct pipe...`);
          const success = await this.downloadDirectStream(
            streamInfo.url,
            outputPath,
            jobId,
            controller.signal
          );

          if (success) {
            job.status = 'completed';
            job.progress = 100;
            job.speed = '0 KB/s';
            job.eta = '0s';
            job.filePath = safeFilename;
            this.emit('update', job);
            return;
          }
        }
      } catch (directErr: any) {
        console.warn(`[DownloadManager] Direct stream pipe failed for ${job.videoId} (${directErr?.message}). Falling back to yt-dlp...`);
      }

      if (controller.signal.aborted) return;

      // Strategy 2: yt-dlp with player client extractor args
      const ytUrl = `https://www.youtube.com/watch?v=${job.videoId}`;
      const args = [
        '--no-warnings',
        '--no-playlist',
        '--extractor-args', 'youtube:player_client=ios,web,android',
        '--user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        '-f', '251/140/bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best',
        '-o', outputPath,
      ];

      const cookieFile = getCookieFilePath();
      if (cookieFile && fs.existsSync(cookieFile)) {
        args.push('--cookies', cookieFile);
      }
      args.push(ytUrl);

      if (ytDlpReady) {
        await ytDlpReady;
      }
      const executablePath = getYtDlpPath();

      const child = spawn(executablePath, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      child.on('error', (err: any) => {
        console.warn(`[DownloadManager] yt-dlp spawn error for job ${jobId}: ${err.message}`);
        job.status = 'failed';
        job.error = `Download process error: ${err.message}`;
        this.emit('update', job);
      });

      poolHandle.registerProcess(child);
      this.activeProcesses.set(jobId, child);

      let stderrOutput = '';

      child.stdout.on('data', (data: Buffer) => {
        const line = data.toString();
        this.parseProgress(jobId, line);
      });

      child.stderr.on('data', (data: Buffer) => {
        const line = data.toString();
        stderrOutput += line;
        this.parseProgress(jobId, line);
      });

      // Set a maximum timeout of 20 minutes for download jobs
      const timeoutMs = 20 * 60 * 1000;
      const downloadTimeout = setTimeout(() => {
        if (child.exitCode === null) {
          console.warn(`[DownloadManager] Job ${jobId} timed out after 20 minutes. Killing process.`);
          child.kill('SIGKILL');
        }
      }, timeoutMs);

      const exitCode = await new Promise<number | null>((resolve) => {
        child.on('exit', (code) => {
          clearTimeout(downloadTimeout);
          resolve(code);
        });
        child.on('error', () => {
          clearTimeout(downloadTimeout);
          resolve(-1);
        });
      });

      if (exitCode === 0 && fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) {
        job.status = 'completed';
        job.progress = 100;
        job.speed = '0 KB/s';
        job.eta = '0s';
        job.filePath = safeFilename;
      } else {
        job.status = 'failed';
        const cleanErr = stderrOutput.split('\n').map(l => l.trim()).filter(l => l.length > 0 && !l.startsWith('[download]')).pop();
        job.error = cleanErr || `Download failed with exit code ${exitCode}`;
      }
    } catch (err: any) {
      job.status = 'failed';
      job.error = err?.message || 'Unknown download error';
    } finally {
      poolHandle.release();
      this.activeProcesses.delete(jobId);
      this.activeControllers.delete(jobId);
      
      // Clean up orphaned or incomplete partial files if the job failed or was cancelled
      if (job.status === 'failed') {
        try {
          if (fs.existsSync(tracksDir)) {
            const files = fs.readdirSync(tracksDir);
            for (const file of files) {
              if (file.startsWith(job.videoId)) {
                const filePath = path.join(tracksDir, file);
                try {
                  fs.unlinkSync(filePath);
                  console.log(`[DownloadManager] Cleaned up aborted/partial file: ${file}`);
                } catch (e) {
                  // Ignore permission or file-not-found locks
                }
              }
            }
          }
        } catch (cleanupErr) {
          console.error(`[DownloadManager] Failed to clean up temp files for ${job.videoId}:`, cleanupErr);
        }
      }

      this.emit('update', job);
    }
  }

  cancelDownload(jobId: string) {
    const job = this.jobs.get(jobId);
    if (!job) return;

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
            console.warn(`[DownloadManager] Process for job ${jobId} did not exit after SIGTERM. Escalate to SIGKILL.`);
            try {
              proc.kill('SIGKILL');
            } catch {
              // Ignore if already dead
            }
          }
        }, 2000);
        killTimeout.unref?.();
      } catch {
        // Process may already be dead
      }
    }

    job.status = 'failed';
    job.error = 'Cancelled by user';
    this.emit('update', job);
  }

  private parseProgress(jobId: string, output: string) {
    const job = this.jobs.get(jobId);
    if (!job) return;

    // Pattern: [download]  10.5% of ~3.50MiB at  1.23MiB/s ETA 00:03
    const progressRegex = /\[download\]\s+([0-9.]+)\%\s+of\s+~?([0-9.]+\w+)\s+at\s+([0-9.]+\w+\/s)\s+ETA\s+([0-9:]+)/i;
    const match = output.match(progressRegex);

    if (match) {
      const progress = parseFloat(match[1]);
      const speed = match[3];
      const eta = match[4];

      job.progress = progress;
      job.speed = speed;
      job.eta = eta;
      this.emit('update', job);
    }
  }
}

export const downloadManager = new DownloadManager();
