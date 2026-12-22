import { api } from './api';

const INSTANCE_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedCobaltInstances: string[] | null = null;
let cachedCobaltFetchedAt = 0;

/**
 * Wires an externally-supplied "race" AbortSignal together with a per-request timeout.
 */
function withTimeoutAndRaceSignal(raceSignal: AbortSignal | undefined, timeoutMs: number, label: string) {
  const controller = new AbortController();
  const onRaceAbort = () => controller.abort(raceSignal?.reason ?? `${label}: superseded`);
  if (raceSignal?.aborted) {
    onRaceAbort();
  } else if (raceSignal) {
    raceSignal.addEventListener('abort', onRaceAbort, { once: true });
  }
  const timeoutId = setTimeout(() => controller.abort(`${label} timed out after ${timeoutMs}ms`), timeoutMs);

  const cleanup = () => {
    clearTimeout(timeoutId);
    if (raceSignal) raceSignal.removeEventListener('abort', onRaceAbort);
  };

  return { signal: controller.signal, cleanup };
}

/**
 * Fast client-side validation of a stream or tunnel URL using HEAD (or ranged GET fallback).
 * Always respects caller AbortSignal and cancels any response body.
 */
async function validateClientMediaUrl(
  url: string,
  timeoutMs: number = 3000,
  raceSignal?: AbortSignal
): Promise<boolean> {
  const check = async (method: 'HEAD' | 'GET', headers?: Record<string, string>) => {
    const { signal, cleanup } = withTimeoutAndRaceSignal(raceSignal, timeoutMs, `validate-${method}`);
    let res: Response | null = null;
    try {
      res = await fetch(url, { method, headers, signal });
      if (res.ok || res.status === 206 || res.status === 302 || res.status === 304) {
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('text/html') || contentType.includes('application/json')) {
          return false;
        }
        return true;
      }
      return false;
    } finally {
      cleanup();
      if (res?.body && !res.bodyUsed) {
        res.body.cancel().catch(() => {});
      }
    }
  };

  try {
    return await check('HEAD');
  } catch {
    if (raceSignal?.aborted) return false;
    // Only use ranged GET (never unbounded full GET)
    try {
      return await check('GET', { Range: 'bytes=0-1' });
    } catch {
      return false;
    }
  }
}

/**
 * Concurrency-capped parallel racing function. Aborts all losing candidates as soon as a winner settles.
 */
async function raceFirstSuccessful<T>(
  taskFactories: ((signal: AbortSignal) => Promise<T | null>)[],
  concurrencyLimit: number
): Promise<T | null> {
  if (taskFactories.length === 0) return null;

  const controllers = taskFactories.map(() => new AbortController());

  return new Promise<T | null>((resolve) => {
    let resolved = false;
    let nextIndex = 0;
    let completedCount = 0;

    const settle = (result: T | null, winnerIndex?: number) => {
      if (resolved) return;
      resolved = true;
      controllers.forEach((c, i) => {
        if (i !== winnerIndex) c.abort('a faster candidate already resolved');
      });
      resolve(result);
    };

    const runNext = async () => {
      if (resolved || nextIndex >= taskFactories.length) return;
      const currentIndex = nextIndex++;

      try {
        const result = await taskFactories[currentIndex](controllers[currentIndex].signal);
        if (result !== null) {
          settle(result, currentIndex);
          return;
        }
      } catch {
        // Ignore and continue racing
      } finally {
        completedCount++;
        if (!resolved) {
          if (completedCount === taskFactories.length) {
            settle(null);
          } else {
            runNext();
          }
        }
      }
    };

    const initialBatch = Math.min(concurrencyLimit, taskFactories.length);
    for (let i = 0; i < initialBatch; i++) {
      runNext();
    }
  });
}

async function getCobaltInstanceList(): Promise<string[]> {
  const defaults = [
    'https://rue-cobalt.xenon.zone',
    'https://cobaltapi.kittycat.boo',
  ];
  if (cachedCobaltInstances && Date.now() - cachedCobaltFetchedAt < INSTANCE_CACHE_TTL_MS) {
    return cachedCobaltInstances;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort('instance list fetch timeout'), 4000);
  try {
    const res = await fetch(`${api.baseUrl}/api/yt/instances`, { signal: controller.signal });
    if (res.ok) {
      const data = (await res.json()) as any;
      if (data && Array.isArray(data.cobalt) && data.cobalt.length > 0) {
        const dynamicList = data.cobalt
          .map((u: string) => u.replace(/\/$/, ''))
          .filter((u: string) => !u.includes('co.wuk.sh') && !u.includes('api.cobalt.tools'));
        cachedCobaltInstances = Array.from(new Set([...dynamicList, ...defaults]));
        cachedCobaltFetchedAt = Date.now();
        return cachedCobaltInstances;
      }
    }
  } catch (err: any) {
    console.warn('[Client Stream Resolver] Failed to fetch dynamic instances from backend:', err?.message || err);
  } finally {
    clearTimeout(timeout);
  }
  return cachedCobaltInstances || defaults;
}

/**
 * Resolves a YouTube stream URL using public Cobalt and Piped instances with hedged parallel racing.
 */
export async function resolveStreamOnClient(
  videoId: string,
  quality: 'high' | 'medium' | 'low',
  excludedUrls: string[] = []
): Promise<string | null> {
  let cobaltInstances = await getCobaltInstanceList();
  if (excludedUrls.length > 0) {
    cobaltInstances = cobaltInstances.filter((inst) => !excludedUrls.some((exc) => inst.includes(exc)));
  }

  let pipedInstances = [
    'https://pipedapi.kavin.rocks',
    'https://pipedapi.adminforge.de',
    'https://pipedapi.tokhmi.xyz',
  ];
  if (excludedUrls.length > 0) {
    pipedInstances = pipedInstances.filter((inst) => !excludedUrls.some((exc) => inst.includes(exc)));
  }

  const audioBitrate = quality === 'low' ? '64' : quality === 'medium' ? '128' : '256';

  const cobaltTasks = cobaltInstances.map((instance) => async (raceSignal: AbortSignal) => {
    const { signal, cleanup } = withTimeoutAndRaceSignal(raceSignal, 7000, `Cobalt (${instance})`);
    try {
      const res = await fetch(instance, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          url: `https://www.youtube.com/watch?v=${videoId}`,
          downloadMode: 'audio',
          audioFormat: 'best',
          audioBitrate,
          alwaysProxy: true,
        }),
        signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as any;
      if (data && data.url) {
        const isValid = await validateClientMediaUrl(data.url, 3000, raceSignal);
        if (isValid) return data.url as string;
      }
      return null;
    } catch {
      return null;
    } finally {
      cleanup();
    }
  });

  const pipedTasks = pipedInstances.map((instance) => async (raceSignal: AbortSignal) => {
    const { signal, cleanup } = withTimeoutAndRaceSignal(raceSignal, 4000, `Piped (${instance})`);
    try {
      const res = await fetch(`${instance}/streams/${videoId}`, { signal });
      if (!res.ok) return null;
      const data = (await res.json()) as any;
      if (data && Array.isArray(data.audioStreams) && data.audioStreams.length > 0) {
        const scorePipedStream = (s: any): number => {
          const br = Number(s.bitrate) || 0;
          const kbps = br > 1000 ? br / 1000 : br;
          const meta = `${s.mimeType || ''} ${s.codec || ''}`.toLowerCase();
          let eff = 1.0;
          if (meta.includes('flac') || meta.includes('alac')) eff = 10.0;
          else if (meta.includes('opus')) eff = 1.28;
          else if (meta.includes('vorbis')) eff = 1.1;
          else if (meta.includes('mp4a.40.5')) eff = 0.82;
          else if (meta.includes('mp3') || meta.includes('mpeg')) eff = 0.78;
          return kbps * eff;
        };
        const streams = data.audioStreams.filter((s: any) => s.url);
        streams.sort((a: any, b: any) => scorePipedStream(b) - scorePipedStream(a));
        let selected = streams[0];
        if (quality === 'low') selected = streams[streams.length - 1];
        else if (quality === 'medium') selected = streams[Math.floor(streams.length / 2)];
        if (selected?.url) {
          const isValid = await validateClientMediaUrl(selected.url, 3000, raceSignal);
          if (isValid) return selected.url as string;
        }
      }
      return null;
    } catch {
      return null;
    } finally {
      cleanup();
    }
  });

  // Hedged race: run Cobalt immediately and interleave Piped after first batch so slower Cobalt doesn't stall playback
  const interleaved: ((signal: AbortSignal) => Promise<string | null>)[] = [];
  const maxLen = Math.max(cobaltTasks.length, pipedTasks.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < cobaltTasks.length) interleaved.push(cobaltTasks[i]);
    if (i < pipedTasks.length) interleaved.push(pipedTasks[i]);
  }

  const rawResolvedUrl = await raceFirstSuccessful(interleaved, 4);
  if (rawResolvedUrl) {
    return `${api.baseUrl}/api/yt/proxy?url=${encodeURIComponent(rawResolvedUrl)}&videoId=${videoId}`;
  }
  return null;
}

export function isBackendCloudHosted(): boolean {
  const url = api.baseUrl.toLowerCase();
  return !url.includes('localhost') && !url.includes('127.0.0.1') && !url.includes('192.168.');
}

const PIPED_DURATION_INSTANCES = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.tokhmi.xyz',
];

const INVIDIOUS_DURATION_INSTANCES = [
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
  'https://invidious.drgns.space',
  'https://yewtu.be',
  'https://invidious.projectsegfau.lt',
];

/**
 * Fetches track duration using raceFirstSuccessful so losing fetches are immediately aborted.
 */
export async function fetchDurationOnClient(videoId: string): Promise<number | null> {
  const pipedTasks = PIPED_DURATION_INSTANCES.map((instance) => async (raceSignal: AbortSignal) => {
    const { signal, cleanup } = withTimeoutAndRaceSignal(raceSignal, 4000, `PipedDuration (${instance})`);
    try {
      const res = await fetch(`${instance}/streams/${videoId}`, { signal });
      if (!res.ok) return null;
      const data = (await res.json()) as any;
      if (data && typeof data.duration === 'number' && data.duration > 0) {
        return data.duration as number;
      }
      return null;
    } catch {
      return null;
    } finally {
      cleanup();
    }
  });

  const pipedDuration = await raceFirstSuccessful(pipedTasks, 3);
  if (pipedDuration) return pipedDuration;

  const invidiousTasks = INVIDIOUS_DURATION_INSTANCES.map((instance) => async (raceSignal: AbortSignal) => {
    const { signal, cleanup } = withTimeoutAndRaceSignal(raceSignal, 4000, `InvidiousDuration (${instance})`);
    try {
      const res = await fetch(`${instance}/api/v1/videos/${videoId}?fields=lengthSeconds`, { signal });
      if (!res.ok) return null;
      const data = (await res.json()) as any;
      if (data && typeof data.lengthSeconds === 'number' && data.lengthSeconds > 0) {
        return data.lengthSeconds as number;
      }
      return null;
    } catch {
      return null;
    } finally {
      cleanup();
    }
  });

  return raceFirstSuccessful(invidiousTasks, 3);
}
