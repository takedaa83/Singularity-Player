import { useEffect, useRef } from 'react';
import { usePlayerStore } from '../stores/playerStore';

const BASE_TITLE = 'Singularity Player';

/**
 * Updates the browser tab title and draws a subtle active-playback dot on the favicon
 * while a track is playing, reverting cleanly on pause or clear.
 */
export function useTabPresence() {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const originalHrefRef = useRef<string | null>(null);
  const generatedHrefRef = useRef<string | null>(null);

  useEffect(() => {
    if (currentTrack && isPlaying) {
      document.title = `♪ ${currentTrack.title} — ${currentTrack.artist} · Singularity`;
    } else if (currentTrack) {
      document.title = `${currentTrack.title} — ${currentTrack.artist} · Singularity`;
    } else {
      document.title = BASE_TITLE;
    }

    const link = document.querySelector("link[rel='icon'][type='image/png'], link[rel='icon']") as HTMLLinkElement | null;
    if (!link) return;
    if (originalHrefRef.current === null) {
      originalHrefRef.current = link.href;
    }

    if (!currentTrack || !isPlaying) {
      if (originalHrefRef.current && link.href !== originalHrefRef.current) {
        link.href = originalHrefRef.current;
      }
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const size = 64;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, size, size);
        // Subtle rose live indicator dot
        ctx.beginPath();
        ctx.arc(size - 13, size - 13, 12, 0, Math.PI * 2);
        ctx.fillStyle = '#0a0b0f';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(size - 13, size - 13, 8.5, 0, Math.PI * 2);
        ctx.fillStyle = '#fa2d55';
        ctx.fill();
        generatedHrefRef.current = canvas.toDataURL('image/png');
        link.href = generatedHrefRef.current;
      } catch {
        // Ignore tainted canvas gracefully
      }
    };
    img.src = originalHrefRef.current;

    return () => {
      document.title = BASE_TITLE;
    };
  }, [currentTrack, isPlaying]);
}
