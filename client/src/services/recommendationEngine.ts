import { initDB } from '../lib/db';
import { Track, RecommendationSection, HistoryEntry, PlaySession } from '../types';

// Cache for results
let cachedSections: RecommendationSection[] | null = null;
let cachedSmartRecs: Track[] | null = null;

// Worker instance & concurrency reference
let workerInstance: Worker | null = null;
let requestCounter = 0;
let pendingCalculation: {
  requestId: number;
  resolve: (value: { sections: RecommendationSection[]; smartRecs: Track[] }) => void;
  reject: (reason: any) => void;
} | null = null;
let activeCalculationPromise: Promise<{ sections: RecommendationSection[]; smartRecs: Track[] }> | null = null;

interface LightweightTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  duration: number;
  year?: number | null;
  popularity?: number;
  playCount?: number;
  skipCount?: number;
}

const getWorker = (): Worker | null => {
  if (typeof window !== 'undefined' && !workerInstance) {
    try {
      workerInstance = new Worker(
        new URL('./recommendation.worker.ts', import.meta.url),
        { type: 'module' }
      );
    } catch (err) {
      console.error('Failed to spawn recommendation Web Worker:', err);
    }
  }
  return workerInstance;
};

const runWorkerCalculation = (payload: {
  tracks: LightweightTrack[];
  favorites: string[];
  history: HistoryEntry[];
  sessions: PlaySession[];
}, fullTrackMap: Map<string, Track>): Promise<{ sections: RecommendationSection[]; smartRecs: Track[] }> => {
  return new Promise((resolve, reject) => {
    const worker = getWorker();
    if (!worker) {
      reject(new Error('Web Worker not supported or failed to start'));
      return;
    }

    if (pendingCalculation) {
      pendingCalculation.reject(new Error('Newer calculation triggered'));
    }

    const requestId = ++requestCounter;
    pendingCalculation = { requestId, resolve, reject };

    worker.onerror = (err) => {
      console.error('[Recommendation Engine Worker Error]:', err);
      if (pendingCalculation && pendingCalculation.requestId === requestId) {
        pendingCalculation.reject(err);
        pendingCalculation = null;
      }
      if (workerInstance) {
        workerInstance.terminate();
        workerInstance = null;
      }
    };

    worker.onmessage = (e: MessageEvent) => {
      const { type, requestId: respId, payload: responsePayload } = e.data || {};
      if (!pendingCalculation || respId !== pendingCalculation.requestId) return;

      if (type === 'success') {
        const hydrate = (ids: string[]) => ids.map((id) => fullTrackMap.get(id)).filter((t): t is Track => Boolean(t));
        const sections: RecommendationSection[] = (responsePayload.sections || []).map((sec: any) => ({
          ...sec,
          tracks: hydrate(sec.trackIds || []),
          sourceTrack: sec.sourceTrackId ? fullTrackMap.get(sec.sourceTrackId) : undefined,
        }));
        const smartRecs: Track[] = hydrate(responsePayload.smartRecIds || []);
        const resolver = pendingCalculation.resolve;
        pendingCalculation = null;
        resolver({ sections, smartRecs });
      } else if (type === 'error') {
        const rejecter = pendingCalculation.reject;
        pendingCalculation = null;
        rejecter(new Error(responsePayload));
      }
    };

    worker.postMessage({ type: 'calculate', requestId, payload });
  });
};

const calculateAll = async (): Promise<{ sections: RecommendationSection[]; smartRecs: Track[] }> => {
  if (activeCalculationPromise) {
    return activeCalculationPromise;
  }

  activeCalculationPromise = (async () => {
    try {
      const db = await initDB();
      const tracks = await db.getAll('tracks');
      const fullTrackMap = new Map<string, Track>(tracks.map((t) => [t.id, t]));
      const lightTracks: LightweightTrack[] = tracks.map((t) => ({
        id: t.id,
        title: t.title,
        artist: t.artist,
        album: t.album,
        genre: t.genre,
        duration: t.duration,
        year: t.year,
        popularity: t.popularity,
        playCount: t.playCount,
        skipCount: t.skipCount,
      }));

      const favorites = await db.getAll('favorites');

      const historyTx = db.transaction('history', 'readonly');
      let historyCursor = await historyTx.store.index('playedAt').openCursor(null, 'prev');
      const history: HistoryEntry[] = [];
      while (historyCursor && history.length < 100) {
        history.push(historyCursor.value);
        historyCursor = await historyCursor.continue();
      }

      const sessionsTx = db.transaction('playSessions', 'readonly');
      let sessionsCursor = await sessionsTx.store.index('startTime').openCursor(null, 'prev');
      const sessions: PlaySession[] = [];
      while (sessionsCursor && sessions.length < 100) {
        sessions.push(sessionsCursor.value);
        sessionsCursor = await sessionsCursor.continue();
      }

      return await runWorkerCalculation(
        {
          tracks: lightTracks,
          favorites: favorites.map((f) => f.trackId),
          history,
          sessions,
        },
        fullTrackMap
      );
    } finally {
      activeCalculationPromise = null;
    }
  })();

  return activeCalculationPromise;
};

export const recommendationEngine = {
  /**
   * Generates recommendation sections utilizing cached values or offloading math to worker.
   */
  generateRecommendations: async (): Promise<RecommendationSection[]> => {
    if (cachedSections) {
      return cachedSections;
    }

    try {
      const result = await calculateAll();
      cachedSections = result.sections;
      cachedSmartRecs = result.smartRecs;
      return cachedSections;
    } catch (err) {
      console.error('Failed to generate worker-based recommendations:', err);
      return [];
    }
  },

  /**
   * Generates custom smart recommendations utilizing cached values or offloading to worker.
   */
  getSmartRecommendations: async (): Promise<Track[]> => {
    if (cachedSmartRecs) {
      return cachedSmartRecs;
    }

    try {
      const result = await calculateAll();
      cachedSections = result.sections;
      cachedSmartRecs = result.smartRecs;
      return cachedSmartRecs;
    } catch (err) {
      console.error('Failed to generate worker-based smart recommendations:', err);
      return [];
    }
  },

  /**
   * Invalidates taste cache (to be called on favorites updates or session log completions).
   */
  invalidateCache: (): void => {
    cachedSections = null;
    cachedSmartRecs = null;
    activeCalculationPromise = null;
  },
};
