import { ChildProcess } from 'child_process';

export interface ProcessPoolHandle {
  release: () => void;
  registerProcess: (proc: ChildProcess) => void;
}

export interface AcquireOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface Waiter {
  resolve: (handle: ProcessPoolHandle) => void;
  reject: (err: Error) => void;
  cleanup: () => void;
}

/**
 * Process pool for yt-dlp to prevent unbounded child process spawning.
 * Limits concurrent processes and bounds excess queued requests.
 */
class ProcessPool {
  private maxConcurrent: number;
  private maxQueueSize: number;
  private activeCount = 0;
  private queue: Waiter[] = [];
  private activeProcesses = new Set<ChildProcess>();

  constructor(maxConcurrent = 5, maxQueueSize = 20) {
    this.maxConcurrent = Math.max(1, Number.isFinite(maxConcurrent) ? Math.floor(maxConcurrent) : 1);
    this.maxQueueSize = Math.max(1, Number.isFinite(maxQueueSize) ? Math.floor(maxQueueSize) : 20);
  }

  private createHandle(): ProcessPoolHandle {
    let registeredProc: ChildProcess | null = null;
    let released = false;

    const release = () => {
      if (released) return;
      released = true;
      this.activeCount = Math.max(0, this.activeCount - 1);
      if (registeredProc) {
        this.activeProcesses.delete(registeredProc);
        registeredProc = null;
      }
      this.processQueue();
    };

    const registerProcess = (proc: ChildProcess) => {
      if (released) return;
      if (registeredProc && registeredProc !== proc) {
        this.activeProcesses.delete(registeredProc);
      }
      registeredProc = proc;
      this.activeProcesses.add(proc);
      proc.once('exit', () => {
        if (registeredProc === proc) {
          this.activeProcesses.delete(proc);
        }
      });
    };

    return { release, registerProcess };
  }

  async acquire(options: AcquireOptions = {}): Promise<ProcessPoolHandle> {
    const { signal, timeoutMs = 30000 } = options;

    if (signal?.aborted) {
      throw new Error('Process pool acquisition aborted');
    }

    if (this.activeCount < this.maxConcurrent) {
      this.activeCount++;
      return this.createHandle();
    }

    if (this.queue.length >= this.maxQueueSize) {
      const err: any = new Error('Server busy: process pool queue is full');
      err.statusCode = 503;
      throw err;
    }

    return new Promise<ProcessPoolHandle>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;

      const removeFromQueue = () => {
        const idx = this.queue.indexOf(waiter);
        if (idx !== -1) {
          this.queue.splice(idx, 1);
        }
      };

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };

      const onAbort = () => {
        removeFromQueue();
        cleanup();
        reject(new Error('Process pool acquisition aborted'));
      };

      const waiter: Waiter = { resolve, reject, cleanup };

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          removeFromQueue();
          cleanup();
          const err: any = new Error(`Timed out waiting for process pool slot after ${timeoutMs}ms`);
          err.statusCode = 503;
          reject(err);
        }, timeoutMs);
        timer.unref?.();
      }

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      this.queue.push(waiter);
    });
  }

  private processQueue() {
    while (this.queue.length > 0 && this.activeCount < this.maxConcurrent) {
      const next = this.queue.shift()!;
      next.cleanup();
      this.activeCount++;
      next.resolve(this.createHandle());
    }
  }

  getActiveCount(): number {
    return this.activeCount;
  }

  getQueuedCount(): number {
    return this.queue.length;
  }

  shutdownAll(): void {
    console.log(`[ProcessPool] Shutting down ${this.activeProcesses.size} active processes and ${this.queue.length} queued`);
    for (const proc of this.activeProcesses) {
      try {
        proc.kill('SIGTERM');
        const killTimeout = setTimeout(() => {
          if (proc.exitCode === null && proc.signalCode === null) {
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
    this.activeProcesses.clear();

    const pending = this.queue;
    this.queue = [];
    for (const waiter of pending) {
      waiter.cleanup();
      waiter.reject(new Error('Process pool is shutting down'));
    }
    this.activeCount = 0;
  }
}

const DEFAULT_MAX_CONCURRENT = process.env.NODE_ENV === 'production' ? 2 : 5;
const parsedMax = parseInt(process.env.MAX_CONCURRENT_PROCESSES || String(DEFAULT_MAX_CONCURRENT), 10);
const MAX_CONCURRENT = Number.isFinite(parsedMax) && parsedMax >= 1 ? parsedMax : DEFAULT_MAX_CONCURRENT;
const parsedQueue = parseInt(process.env.MAX_PROCESS_QUEUE_SIZE || '20', 10);
const MAX_QUEUE_SIZE = Number.isFinite(parsedQueue) && parsedQueue >= 1 ? parsedQueue : 20;
console.log(`[ProcessPool] Initialized with maxConcurrent = ${MAX_CONCURRENT}, maxQueueSize = ${MAX_QUEUE_SIZE}`);
export const ytdlpPool = new ProcessPool(MAX_CONCURRENT, MAX_QUEUE_SIZE);
