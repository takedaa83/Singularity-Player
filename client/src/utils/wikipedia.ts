export interface WikipediaSummary {
  extract?: string;
  originalimage?: { source: string };
  thumbnail?: { source: string };
  description?: string;
}

const MAX_CACHE_ENTRIES = 150;
const MAX_CONCURRENT = 4;

const summaryCache = new Map<string, WikipediaSummary | null>();
const inFlight = new Map<string, Promise<WikipediaSummary | null>>();

let activeRequests = 0;
const waitQueue: Array<() => void> = [];

function touchLru(key: string, value: WikipediaSummary | null): void {
  if (summaryCache.has(key)) {
    summaryCache.delete(key);
  } else if (summaryCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = summaryCache.keys().next().value;
    if (oldest !== undefined) summaryCache.delete(oldest);
  }
  summaryCache.set(key, value);
}

function acquireSlot(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  if (activeRequests < MAX_CONCURRENT) {
    activeRequests++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      const idx = waitQueue.indexOf(start);
      if (idx !== -1) waitQueue.splice(idx, 1);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const start = () => {
      signal?.removeEventListener('abort', onAbort);
      activeRequests++;
      resolve();
    };
    waitQueue.push(start);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function releaseSlot(): void {
  activeRequests = Math.max(0, activeRequests - 1);
  const next = waitQueue.shift();
  if (next) next();
}

export function getCachedWikipediaSummary(name: string): WikipediaSummary | null | undefined {
  const key = name.trim().toLowerCase();
  if (!summaryCache.has(key)) return undefined;
  const value = summaryCache.get(key) ?? null;
  touchLru(key, value);
  return value;
}

export async function fetchWikipediaSummary(
  name: string,
  signal?: AbortSignal
): Promise<WikipediaSummary | null> {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const key = trimmed.toLowerCase();

  if (summaryCache.has(key)) {
    const cached = summaryCache.get(key) ?? null;
    touchLru(key, cached);
    return cached;
  }

  const existing = inFlight.get(key);
  if (existing) {
    if (!signal) return existing;
    return new Promise<WikipediaSummary | null>((resolve, reject) => {
      const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
      signal.addEventListener('abort', onAbort, { once: true });
      existing.then(
        (res) => {
          signal.removeEventListener('abort', onAbort);
          resolve(res);
        },
        (err) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        }
      );
    });
  }

  const promise = (async () => {
    await acquireSlot(signal);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(
        `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(trimmed)}`,
        { signal: controller.signal }
      );
      if (!res.ok) {
        touchLru(key, null);
        return null;
      }
      const data: WikipediaSummary = await res.json();
      touchLru(key, data);
      return data;
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
      releaseSlot();
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, promise);
  return promise;
}
