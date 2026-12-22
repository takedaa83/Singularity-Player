import { usePlayerStore } from '../stores/playerStore';
import { timeStore, audioEngine } from '../hooks/useAudioEngine';
import { api } from './api';

let pipVideoElement: HTMLVideoElement | null = null;
let pipCanvasElement: HTMLCanvasElement | null = null;
let pipStream: MediaStream | null = null;
let pipRenderTimer: ReturnType<typeof setInterval> | null = null;
let cachedCoverImg: HTMLImageElement | null = null;
let cachedCoverUrl: string | null = null;
let cachedBgGrad: CanvasGradient | null = null;

// Pre-parsed LRC cache & reusable spectrum buffer (zero per-frame allocations)
let cachedLrcRaw: string | null = null;
let cachedLrcLines: Array<{ time: number; text: string }> = [];
const pipFreqData = new Uint8Array(32);

function getParsedLrc(lrc: string): Array<{ time: number; text: string }> {
  if (lrc === cachedLrcRaw) return cachedLrcLines;
  cachedLrcRaw = lrc;
  const parsed: Array<{ time: number; text: string }> = [];
  for (const line of lrc.split('\n')) {
    const match = line.match(/\[(\d+):(\d+(?:\.\d+)?)\](.*)/);
    if (match) {
      parsed.push({
        time: parseInt(match[1], 10) * 60 + parseFloat(match[2]),
        text: match[3].trim(),
      });
    }
  }
  cachedLrcLines = parsed;
  return parsed;
}

function findCurrentLyricLine(lrc: string, currentTime: number): string {
  const lines = getParsedLrc(lrc);
  let text = '';
  for (let i = 0; i < lines.length; i++) {
    if (currentTime >= lines[i].time) text = lines[i].text;
    else break;
  }
  return text;
}

export async function togglePictureInPictureMiniPlayer(_track?: unknown, _isPlaying?: boolean): Promise<boolean> {
  if (document.pictureInPictureElement) {
    await document.exitPictureInPicture().catch(() => {});
    cleanupPiP();
    return false;
  }

  try {
    if (!pipCanvasElement) {
      pipCanvasElement = document.createElement('canvas');
      pipCanvasElement.width = 512;
      pipCanvasElement.height = 512;
      cachedBgGrad = null;
    }

    const ctx = pipCanvasElement.getContext('2d');
    if (!ctx) return false;

    if (!cachedBgGrad) {
      const grad = ctx.createLinearGradient(0, 0, pipCanvasElement.width, pipCanvasElement.height);
      grad.addColorStop(0, '#0a0a0f');
      grad.addColorStop(0.5, '#13111c');
      grad.addColorStop(1, '#050508');
      cachedBgGrad = grad;
    }

    if (!pipVideoElement) {
      pipVideoElement = document.createElement('video');
      pipVideoElement.autoplay = true;
      pipVideoElement.muted = true;
      pipVideoElement.style.display = 'none';
      document.body.appendChild(pipVideoElement);
    }

    pipStream = pipCanvasElement.captureStream(30);
    pipVideoElement.srcObject = pipStream;
    await pipVideoElement.play().catch(() => {});

    const renderPiPCanvas = () => {
      if (!ctx || !pipCanvasElement) return;
      const width = pipCanvasElement.width;
      const height = pipCanvasElement.height;
      const { currentTrack, isPlaying } = usePlayerStore.getState();
      const { currentTime, duration } = timeStore.getSnapshot();

      const rawCover = currentTrack
        ? api.coverUrl(currentTrack.coverArtUrl || (currentTrack as any).coverUrl, currentTrack.videoId)
        : null;
      if (rawCover && rawCover !== cachedCoverUrl) {
        cachedCoverUrl = rawCover;
        cachedCoverImg = null;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = rawCover;
        img.onload = () => {
          if (cachedCoverUrl === rawCover) cachedCoverImg = img;
        };
      } else if (!rawCover) {
        cachedCoverUrl = null;
        cachedCoverImg = null;
      }

      ctx.fillStyle = cachedBgGrad || '#0a0a0f';
      ctx.fillRect(0, 0, width, height);

      ctx.beginPath();
      ctx.arc(width / 2, 170, 140, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(245, 158, 11, 0.12)';
      ctx.fill();

      const artSize = 190;
      const artX = (width - artSize) / 2;
      const artY = 55;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(artX, artY, artSize, artSize, 24);
      ctx.clip();

      if (cachedCoverImg && cachedCoverImg.complete && cachedCoverImg.naturalWidth > 0) {
        ctx.drawImage(cachedCoverImg, artX, artY, artSize, artSize);
      } else {
        ctx.fillStyle = '#262626';
        ctx.fillRect(artX, artY, artSize, artSize);
        ctx.fillStyle = '#f59e0b';
        ctx.font = 'bold 50px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('🎵', width / 2, artY + artSize / 2);
      }
      ctx.restore();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(artX, artY, artSize, artSize, 24);
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';

      if (currentTrack) {
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 24px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        const title = currentTrack.title.length > 24 ? currentTrack.title.substring(0, 22) + '...' : currentTrack.title;
        ctx.fillText(title, width / 2, 285);

        ctx.fillStyle = '#a1a1aa';
        ctx.font = '16px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        const artist = currentTrack.artist.length > 30 ? currentTrack.artist.substring(0, 28) + '...' : currentTrack.artist;
        ctx.fillText(artist, width / 2, 312);

        const currentLyric = currentTrack.syncedLyrics ? findCurrentLyricLine(currentTrack.syncedLyrics, currentTime) : '';
        if (currentLyric) {
          ctx.fillStyle = '#38bdf8';
          ctx.font = 'bold 16px sans-serif';
          const truncatedLyric = currentLyric.length > 40 ? currentLyric.substring(0, 38) + '...' : currentLyric;
          ctx.fillText(`“ ${truncatedLyric} ”`, width / 2, 350);
        }
      } else {
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 24px sans-serif';
        ctx.fillText('Singularity Player', width / 2, 295);
      }

      const analyser = audioEngine.getAnalyser();
      if (analyser && isPlaying) {
        analyser.getByteFrequencyData(pipFreqData);
        const barCount = 28;
        const totalBarWidth = width - 120;
        const barW = totalBarWidth / barCount - 3;
        const startX = 60;
        const baseBarY = 430;

        for (let i = 0; i < barCount; i++) {
          const val = pipFreqData[i] || 0;
          const barH = Math.max(4, (val / 255) * 35);
          const bx = startX + i * (barW + 3);
          const by = baseBarY - barH;
          ctx.fillStyle = `rgba(245, 158, 11, ${0.4 + (val / 255) * 0.6})`;
          ctx.beginPath();
          ctx.roundRect(bx, by, barW, barH, 2);
          ctx.fill();
        }
      }

      const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;
      const barX = 50;
      const barY = height - 55;
      const barWidth = width - 100;
      const barHeight = 6;

      ctx.fillStyle = 'rgba(255, 255, 255, 0.15)';
      ctx.beginPath();
      ctx.roundRect(barX, barY, barWidth, barHeight, 3);
      ctx.fill();

      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.roundRect(barX, barY, barWidth * progress, barHeight, 3);
      ctx.fill();

      ctx.fillStyle = isPlaying ? '#10b981' : '#f43f5e';
      ctx.beginPath();
      ctx.arc(width / 2, height - 22, 5, 0, Math.PI * 2);
      ctx.fill();
    };

    renderPiPCanvas();
    if (pipRenderTimer) clearInterval(pipRenderTimer);
    pipRenderTimer = setInterval(renderPiPCanvas, 33); // ~30fps matching captureStream(30)

    if (pipVideoElement.readyState < 1) {
      await new Promise<void>((resolve) => {
        if (!pipVideoElement) return resolve();
        const onLoaded = () => {
          pipVideoElement?.removeEventListener('loadedmetadata', onLoaded);
          resolve();
        };
        pipVideoElement.addEventListener('loadedmetadata', onLoaded);
        setTimeout(resolve, 300);
      });
    }

    await pipVideoElement.requestPictureInPicture();
    pipVideoElement.addEventListener('leavepictureinpicture', () => cleanupPiP(), { once: true });
    return true;
  } catch (err) {
    console.warn('[PiP MiniPlayer Error]:', err);
    cleanupPiP();
    return false;
  }
}

function cleanupPiP() {
  if (pipRenderTimer !== null) {
    clearInterval(pipRenderTimer);
    pipRenderTimer = null;
  }
  if (pipStream) {
    for (const track of pipStream.getTracks()) {
      track.stop();
    }
    pipStream = null;
  }
  if (pipVideoElement) {
    pipVideoElement.srcObject = null;
  }
}
