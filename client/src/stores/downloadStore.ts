import { create } from 'zustand';
import { DownloadQueueItem, DownloadStatus, Track } from '../types';
import { api } from '../utils/api';

interface DownloadStore {
  queue: DownloadQueueItem[];
  maxConcurrent: number;
  enqueue: (track: Track) => void;
  enqueueBatch: (tracks: Track[]) => void;
  startNext: () => void;
  updateProgress: (id: string, progress: number, speed?: number, eta?: number) => void;
  markComplete: (id: string) => void;
  markFailed: (id: string, error: string) => void;
  retry: (id: string) => void;
  cancel: (id: string) => void;
  pause: (id: string) => void;
  resume: (id: string) => void;
  clearCompleted: () => void;
  setMaxConcurrent: (n: number) => void;
  getActiveCount: () => number;
  getQueuedCount: () => number;
}

const activeControllers = new Map<string, AbortController>();
const activeJobIds = new Map<string, string>();
const scheduledTimers = new Set<ReturnType<typeof setTimeout>>();
const lastProgressEmit = new Map<string, { time: number; progress: number }>();

function scheduleStartNext(get: () => DownloadStore, delayMs: number): void {
  const timer = setTimeout(() => {
    scheduledTimers.delete(timer);
    get().startNext();
  }, delayMs);
  scheduledTimers.add(timer);
}

function abortDownload(id: string): void {
  const controller = activeControllers.get(id);
  if (controller) {
    controller.abort();
    activeControllers.delete(id);
  }
  const jobId = activeJobIds.get(id);
  if (jobId) {
    activeJobIds.delete(id);
    fetch(`${api.baseUrl}/api/downloads/cancel/${jobId}`, { method: 'DELETE' }).catch(() => {});
  }
  lastProgressEmit.delete(id);
}

function createDownloadId(): string {
  return `dl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

export const useDownloadStore = create<DownloadStore>((set, get) => ({
  queue: [],
  maxConcurrent: 3,

  enqueue: (track) => {
    const item: DownloadQueueItem = {
      id: createDownloadId(),
      track,
      status: 'queued',
      progress: 0,
      speed: 0,
      eta: 0,
      retryCount: 0,
    };
    set((state) => ({ queue: [...state.queue, item] }));
    scheduleStartNext(get, 50);
  },

  enqueueBatch: (tracks) => {
    const items: DownloadQueueItem[] = tracks.map((track) => ({
      id: createDownloadId(),
      track,
      status: 'queued' as DownloadStatus,
      progress: 0,
      speed: 0,
      eta: 0,
      retryCount: 0,
    }));
    set((state) => ({ queue: [...state.queue, ...items] }));
    scheduleStartNext(get, 50);
  },

  startNext: () => {
    const state = get();
    const activeCount = state.queue.filter((d) => d.status === 'active').length;
    if (activeCount >= state.maxConcurrent) return;

    const slotsAvailable = state.maxConcurrent - activeCount;
    const nextQueued = state.queue
      .filter((d) => d.status === 'queued')
      .slice(0, slotsAvailable);

    if (nextQueued.length === 0) return;

    const nextIds = new Set(nextQueued.map((n) => n.id));
    set((s) => ({
      queue: s.queue.map((d) =>
        nextIds.has(d.id)
          ? { ...d, status: 'active' as DownloadStatus, startedAt: Date.now() }
          : d
      ),
    }));

    for (const item of nextQueued) {
      void performDownload(item, get);
    }
  },

  updateProgress: (id, progress, speed, eta) => {
    const now = performance.now();
    const prev = lastProgressEmit.get(id);
    if (progress === -1 && prev?.progress === -1) {
      return;
    }
    if (
      prev &&
      progress !== 100 &&
      now - prev.time < 150 &&
      Math.abs(progress - prev.progress) < 1
    ) {
      return;
    }
    lastProgressEmit.set(id, { time: now, progress });

    set((state) => ({
      queue: state.queue.map((d) =>
        d.id === id
          ? { ...d, progress, ...(speed !== undefined && { speed }), ...(eta !== undefined && { eta }) }
          : d
      ),
    }));
  },

  markComplete: (id) => {
    activeControllers.delete(id);
    activeJobIds.delete(id);
    lastProgressEmit.delete(id);
    set((state) => ({
      queue: state.queue.map((d) =>
        d.id === id ? { ...d, status: 'completed', progress: 100, completedAt: Date.now() } : d
      ),
    }));
    scheduleStartNext(get, Math.floor(Math.random() * 1500) + 1000);
  },

  markFailed: (id, error) => {
    activeControllers.delete(id);
    activeJobIds.delete(id);
    lastProgressEmit.delete(id);
    set((state) => ({
      queue: state.queue.map((d) =>
        d.id === id ? { ...d, status: 'failed', error } : d
      ),
    }));
    scheduleStartNext(get, Math.floor(Math.random() * 1500) + 1000);
  },

  retry: (id) => {
    abortDownload(id);
    set((state) => ({
      queue: state.queue.map((d) =>
        d.id === id ? { ...d, status: 'queued', progress: 0, error: undefined, retryCount: d.retryCount + 1 } : d
      ),
    }));
    scheduleStartNext(get, Math.floor(Math.random() * 1500) + 1000);
  },

  cancel: (id) => {
    abortDownload(id);
    set((state) => ({
      queue: state.queue.filter((d) => d.id !== id),
    }));
  },

  pause: (id) => {
    abortDownload(id);
    set((state) => ({
      queue: state.queue.map((d) =>
        d.id === id ? { ...d, status: 'paused' } : d
      ),
    }));
  },

  resume: (id) => {
    set((state) => ({
      queue: state.queue.map((d) =>
        d.id === id ? { ...d, status: 'queued' } : d
      ),
    }));
    scheduleStartNext(get, 50);
  },

  clearCompleted: () => {
    set((state) => ({
      queue: state.queue.filter((d) => d.status !== 'completed'),
    }));
  },

  setMaxConcurrent: (n) => {
    set({ maxConcurrent: Math.max(1, Math.min(5, n)) });
  },

  getActiveCount: () => get().queue.filter((d) => d.status === 'active').length,
  getQueuedCount: () => get().queue.filter((d) => d.status === 'queued').length,
}));

function parseSpeedToBytes(speedStr: string): number {
  if (!speedStr) return 0;
  const match = speedStr.match(/([0-9.]+)\s*(\w+)/);
  if (!match) return 0;
  const value = parseFloat(match[1]);
  const unit = match[2].toLowerCase();
  if (unit.startsWith('g')) return value * 1024 * 1024 * 1024;
  if (unit.startsWith('m')) return value * 1024 * 1024;
  if (unit.startsWith('k')) return value * 1024;
  return value;
}

function parseTimeToSeconds(timeStr: string): number {
  if (!timeStr) return 0;
  const parts = timeStr.split(':').map(Number);
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return parseFloat(timeStr) || 0;
}

function triggerBrowserDownload(url: string, filename: string, revokeObjectUrl = false): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  if (revokeObjectUrl) {
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
}

async function performDownload(
  item: DownloadQueueItem,
  get: () => DownloadStore
) {
  const { track } = item;
  const controller = new AbortController();
  activeControllers.set(item.id, controller);

  try {
    let downloadUrl: string;
    let isServerPrepared = false;

    if (track.source === 'youtube' && track.videoId) {
      const startRes = await fetch(`${api.baseUrl}/api/downloads/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId: track.videoId }),
        signal: controller.signal,
      });
      if (!startRes.ok) {
        let errMessage = 'Failed to start server-side download';
        try {
          const errData = await startRes.json();
          if (errData.error) errMessage = errData.error;
        } catch {}
        throw new Error(errMessage);
      }
      const { jobId } = await startRes.json();
      activeJobIds.set(item.id, jobId);

      await new Promise<void>((resolve, reject) => {
        const eventSource = new EventSource(`${api.baseUrl}/api/downloads/progress/${jobId}`);

        const cleanup = () => {
          eventSource.close();
          controller.signal.removeEventListener('abort', onAbort);
        };

        const onAbort = () => {
          cleanup();
          reject(new DOMException('Aborted', 'AbortError'));
        };

        if (controller.signal.aborted) {
          onAbort();
          return;
        }
        controller.signal.addEventListener('abort', onAbort, { once: true });

        eventSource.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data);
            if (data.status === 'active') {
              const speed = parseSpeedToBytes(data.speed);
              const eta = parseTimeToSeconds(data.eta);
              get().updateProgress(item.id, data.progress, speed, eta);
            } else if (data.status === 'completed') {
              cleanup();
              resolve();
            } else if (data.status === 'failed') {
              cleanup();
              reject(new Error(data.error || 'Download failed on server'));
            }
          } catch {}
        };

        eventSource.onerror = () => {
          cleanup();
          reject(new Error('SSE progress connection lost'));
        };
      });

      downloadUrl = `${api.baseUrl}/api/downloads/file/${jobId}?name=${encodeURIComponent(`${track.artist} - ${track.title}.m4a`)}`;
      isServerPrepared = true;
    } else if (track.source === 'local' && track.filePath) {
      downloadUrl = `${api.baseUrl}/api/download/single/${encodeURIComponent(track.filePath)}?name=${encodeURIComponent(`${track.artist} - ${track.title}`)}`;
      isServerPrepared = true;
    } else if (track.streamUrl) {
      downloadUrl = track.streamUrl;
    } else {
      throw new Error('No download source available');
    }

    if (controller.signal.aborted) return;

    const ext = track.source === 'youtube' ? 'm4a' : 'mp3';
    const filename = `${track.artist} - ${track.title}.${ext}`;

    // Server-prepared files carry Content-Disposition attachment headers — hand them straight to
    // the browser download manager instead of buffering the full audio file in JS RAM.
    if (isServerPrepared) {
      triggerBrowserDownload(downloadUrl, filename, false);
      get().markComplete(item.id);
      return;
    }

    const response = await fetch(downloadUrl, { signal: controller.signal });
    if (!response.ok) throw new Error(`Download stream failed: ${response.status}`);

    const blob = await response.blob();
    if (controller.signal.aborted) return;

    const objectUrl = URL.createObjectURL(blob);
    triggerBrowserDownload(objectUrl, filename, true);
    get().markComplete(item.id);
  } catch (error: any) {
    if (controller.signal.aborted || error?.name === 'AbortError') {
      return;
    }
    const errMsg = error?.message || 'Download failed';
    const currentItem = get().queue.find((d) => d.id === item.id);
    if (!currentItem || currentItem.status === 'paused') return;
    if (currentItem.retryCount < 3) {
      get().retry(item.id);
    } else {
      get().markFailed(item.id, errMsg);
    }
  }
}

export const selectActiveDownloads = (state: DownloadStore) =>
  state.queue.filter((d) => d.status === 'active');

export const selectQueuedDownloads = (state: DownloadStore) =>
  state.queue.filter((d) => d.status === 'queued');

export const selectCompletedDownloads = (state: DownloadStore) =>
  state.queue.filter((d) => d.status === 'completed');

export const selectFailedDownloads = (state: DownloadStore) =>
  state.queue.filter((d) => d.status === 'failed');

export const selectTotalProgress = (state: DownloadStore) => {
  const active = state.queue.filter((d) => d.status === 'active' || d.status === 'completed');
  if (active.length === 0) return 0;
  return Math.round(active.reduce((sum, d) => sum + d.progress, 0) / active.length);
};
