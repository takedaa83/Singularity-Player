import { useEffect, useRef, useCallback } from 'react';
import { usePlayerStore } from '../stores/playerStore';
import { api } from '../utils/api';

// ─── Ambient Color Engine ──────────────────────────────────────────────
// Extracts dominant colors from the currently-playing track's album art
// and sets CSS custom properties on the document root for global use.
// Uses the same canvas-sampling technique as LyricsPanel.tsx.

interface AmbientColors {
  primary: string;
  secondary: string;
}

const DEFAULT_AMBIENT: AmbientColors = {
  primary: 'rgba(120, 80, 200, 0.15)',
  secondary: 'rgba(200, 80, 120, 0.10)',
};

const ambientColorCache = new Map<string, AmbientColors>();
const MAX_AMBIENT_CACHE = 100;
let sharedCanvas: HTMLCanvasElement | null = null;
let sharedCtx: CanvasRenderingContext2D | null = null;

function getSharedContext(): CanvasRenderingContext2D | null {
  if (sharedCtx) return sharedCtx;
  if (typeof document === 'undefined') return null;
  sharedCanvas = document.createElement('canvas');
  sharedCanvas.width = 10;
  sharedCanvas.height = 10;
  sharedCtx = sharedCanvas.getContext('2d', { willReadFrequently: true });
  return sharedCtx;
}

function setAmbientCache(url: string, colors: AmbientColors) {
  if (ambientColorCache.has(url)) ambientColorCache.delete(url);
  if (ambientColorCache.size >= MAX_AMBIENT_CACHE) {
    const oldest = ambientColorCache.keys().next().value;
    if (oldest !== undefined) ambientColorCache.delete(oldest);
  }
  ambientColorCache.set(url, colors);
}

function extractColorsFromImage(url: string, isCancelled: () => boolean): Promise<AmbientColors> {
  const cached = ambientColorCache.get(url);
  if (cached) return Promise.resolve(cached);

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'Anonymous';

    const finish = (colors: AmbientColors, cacheable = false) => {
      img.onload = null;
      img.onerror = null;
      if (cacheable) setAmbientCache(url, colors);
      resolve(colors);
    };

    img.onload = () => {
      if (isCancelled()) {
        finish(DEFAULT_AMBIENT);
        return;
      }
      try {
        const ctx = getSharedContext();
        if (!ctx) {
          finish(DEFAULT_AMBIENT);
          return;
        }
        ctx.clearRect(0, 0, 10, 10);
        ctx.drawImage(img, 0, 0, 10, 10);
        const imgData = ctx.getImageData(0, 0, 10, 10).data;

        // Count color occurrences, filtering out very dark/light pixels
        const colorCounts: { [key: string]: { r: number; g: number; b: number; count: number; sat: number } } = {};
        for (let i = 0; i < imgData.length; i += 4) {
          const r = imgData[i];
          const g = imgData[i + 1];
          const b = imgData[i + 2];
          const a = imgData[i + 3];
          if (a < 200) continue;

          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const sat = max === 0 ? 0 : (max - min) / max;
          const lum = (max + min) / 510;
          if (lum < 0.1 || lum > 0.9) continue;

          const roundR = Math.round(r / 25) * 25;
          const roundG = Math.round(g / 25) * 25;
          const roundB = Math.round(b / 25) * 25;
          const key = `${roundR},${roundG},${roundB}`;

          if (!colorCounts[key]) {
            colorCounts[key] = { r: roundR, g: roundG, b: roundB, count: 0, sat };
          }
          colorCounts[key].count++;
        }

        // Sort by saturation × count to prefer vivid, frequent colors
        const sorted = Object.values(colorCounts).sort(
          (a, b) => (b.sat * b.count) - (a.sat * a.count)
        );

        // Pick primary and a sufficiently distinct secondary
        const primary = sorted[0];
        let secondary = sorted[1];

        if (primary && secondary) {
          // Ensure secondary is visually distinct
          const dist = Math.sqrt(
            Math.pow(primary.r - secondary.r, 2) +
            Math.pow(primary.g - secondary.g, 2) +
            Math.pow(primary.b - secondary.b, 2)
          );
          if (dist < 50 && sorted.length > 2) {
            secondary = sorted[2];
          }
        }

        const extracted = {
          primary: primary
            ? `rgba(${primary.r}, ${primary.g}, ${primary.b}, 0.15)`
            : DEFAULT_AMBIENT.primary,
          secondary: secondary
            ? `rgba(${secondary.r}, ${secondary.g}, ${secondary.b}, 0.10)`
            : DEFAULT_AMBIENT.secondary,
        };
        finish(extracted, true);
      } catch (e) {
        console.warn('Ambient color extraction failed:', e);
        finish(DEFAULT_AMBIENT);
      }
    };

    img.onerror = () => finish(DEFAULT_AMBIENT);
    img.src = url;
  });
}

export function useAmbientColor() {
  const trackId = usePlayerStore((s) => s.currentTrack?.id ?? null);
  const coverArtUrl = usePlayerStore((s) => s.currentTrack?.coverArtUrl ?? null);
  const videoId = usePlayerStore((s) => s.currentTrack?.videoId);
  const lastTrackIdRef = useRef<string | null>(null);
  const root = document.documentElement;

  const applyColors = useCallback((colors: AmbientColors) => {
    root.style.setProperty('--ambient-primary', colors.primary);
    root.style.setProperty('--ambient-secondary', colors.secondary);
    // Parse r, g, b values for raw RGB use
    const match = colors.primary.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (match) {
      const [, r, g, b] = match;
      root.style.setProperty('--ambient-rgb', `${r}, ${g}, ${b}`);
      root.style.setProperty('--ambient-primary-solid', `rgb(${r}, ${g}, ${b})`);
    } else {
      root.style.setProperty('--ambient-rgb', '120, 80, 200');
      root.style.setProperty('--ambient-primary-solid', 'rgb(120, 80, 200)');
    }
  }, [root]);

  useEffect(() => {
    if (!trackId || trackId === lastTrackIdRef.current) return;
    lastTrackIdRef.current = trackId;

    const coverUrl = api.coverUrl(coverArtUrl, videoId);
    if (!coverUrl) {
      applyColors(DEFAULT_AMBIENT);
      return;
    }

    // Use the server proxy for cross-origin images to avoid CORS canvas tainting
    const proxyUrl = coverUrl.startsWith('http') && !coverUrl.startsWith(api.baseUrl)
      ? `${api.baseUrl}/api/proxy-image?url=${encodeURIComponent(coverUrl)}`
      : coverUrl;

    let cancelled = false;
    extractColorsFromImage(proxyUrl, () => cancelled).then((colors) => {
      if (!cancelled) applyColors(colors);
    });
    return () => {
      cancelled = true;
    };
  }, [trackId, coverArtUrl, videoId, applyColors]);

  // Initialize with defaults on mount
  useEffect(() => {
    applyColors(DEFAULT_AMBIENT);
  }, [applyColors]);
}
