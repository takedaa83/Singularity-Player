import React, { useEffect, useRef } from 'react';
import { usePlayerStore } from '../../stores/playerStore';
import { audioEngine } from '../../hooks/useAudioEngine';
import { api } from '../../utils/api';
import { X, Sparkles, Disc, Activity } from 'lucide-react';

interface Visualizer3DProps {
  onClose?: () => void;
}

export const Visualizer3D: React.FC<Visualizer3DProps> = ({ onClose }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fpsRef = useRef<HTMLSpanElement | null>(null);
  const activeVisualizer = usePlayerStore((s) => s.activeVisualizer);
  const setActiveVisualizer = usePlayerStore((s) => s.setActiveVisualizer);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);

  useEffect(() => {
    if (activeVisualizer === 'off') return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animationFrameId: number | null = null;
    let lastFpsSample = performance.now();
    let lastFrameTime = performance.now();
    let frameCount = 0;

    let bgGrad: CanvasGradient | null = null;
    let barGrad: CanvasGradient | null = null;
    let dpr = 1;

    const rebuildGradients = () => {
      const width = canvas.width;
      const height = canvas.height;
      const centerX = width / 2;
      const centerY = height / 2;
      bgGrad = ctx.createRadialGradient(centerX, centerY, 50, centerX, centerY, Math.max(width, height) / 1.2);
      bgGrad.addColorStop(0, 'rgba(15, 23, 42, 0.95)');
      bgGrad.addColorStop(0.5, 'rgba(10, 15, 30, 0.98)');
      bgGrad.addColorStop(1, 'rgba(3, 7, 18, 1)');

      barGrad = ctx.createLinearGradient(0, 0, 0, -(height * 0.4 + 10));
      barGrad.addColorStop(0, '#3b82f6');
      barGrad.addColorStop(0.5, '#a855f7');
      barGrad.addColorStop(1, '#ec4899');
    };

    const resizeCanvas = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(window.innerHeight * dpr);
      rebuildGradients();
    };
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);

    const frequencyData = new Uint8Array(128);
    const timeData = new Uint8Array(128);

    const particles = Array.from({ length: 120 }, () => ({
      x: (Math.random() - 0.5) * 2000,
      y: (Math.random() - 0.5) * 2000,
      z: Math.random() * 1000 + 1,
      size: Math.random() * 3 + 1,
      color: `hsl(${Math.random() * 360}, 100%, 75%)`,
    }));

    let rotationAngle = 0;

    const drawFrame = (now: number, scheduleNext: boolean) => {
      const dt = Math.min(3, Math.max(0.25, (now - lastFrameTime) / 16.6667));
      lastFrameTime = now;

      frameCount++;
      if (now - lastFpsSample >= 1000) {
        if (fpsRef.current) {
          fpsRef.current.textContent = `${frameCount} FPS`;
        }
        frameCount = 0;
        lastFpsSample = now;
      }

      const analyser = audioEngine.getAnalyser();
      if (analyser && isPlaying) {
        analyser.getByteFrequencyData(frequencyData);
        analyser.getByteTimeDomainData(timeData);
      } else {
        frequencyData.fill(0);
        timeData.fill(128);
      }

      let bass = 0;
      for (let i = 0; i < 16; i++) bass += frequencyData[i];
      bass /= 16;
      const bassScale = 1 + (bass / 255) * 0.8;

      const width = canvas.width;
      const height = canvas.height;
      const centerX = width / 2;
      const centerY = height / 2;

      ctx.fillStyle = bgGrad || '#030712';
      ctx.fillRect(0, 0, width, height);

      if (isPlaying) {
        rotationAngle += 0.008 * dt;
      }

      if (activeVisualizer === '3d_tunnel') {
        ctx.save();
        ctx.translate(centerX, centerY);

        const rings = 24;
        for (let i = 0; i < rings; i++) {
          const depth = ((i * 40 + rotationAngle * 200) % 800) + 1;
          const scale = 400 / depth;
          const radius = 300 * scale * bassScale;
          const alpha = 1 - depth / 800;

          ctx.beginPath();
          ctx.arc(0, 0, radius, 0, Math.PI * 2);
          ctx.lineWidth = 2 * scale;
          ctx.strokeStyle = `hsla(${(i * 15 + rotationAngle * 100) % 360}, 100%, 65%, ${alpha})`;
          ctx.stroke();
        }

        particles.forEach((p) => {
          if (isPlaying) {
            p.z -= (4 + (bass / 255) * 10) * dt;
            if (p.z <= 1) p.z = 1000;
          }

          const pScale = 400 / p.z;
          const px = p.x * pScale;
          const py = p.y * pScale;
          const pRadius = p.size * pScale;

          if (px > -centerX && px < centerX && py > -centerY && py < centerY) {
            ctx.beginPath();
            ctx.arc(px, py, Math.max(0.5, pRadius), 0, Math.PI * 2);
            ctx.fillStyle = p.color;
            ctx.globalAlpha = 1 - p.z / 1000;
            ctx.fill();
          }
        });
        ctx.globalAlpha = 1;
        ctx.restore();
      } else if (activeVisualizer === '3d_blob') {
        ctx.save();
        ctx.translate(centerX, centerY);

        const baseRadius = Math.min(width, height) * 0.18 * bassScale;
        const points = 64;

        ctx.beginPath();
        for (let i = 0; i < points; i++) {
          const angle = (i / points) * Math.PI * 2;
          const freqVal = frequencyData[i % frequencyData.length] / 255;
          const waveVal = (timeData[i % timeData.length] - 128) / 128;

          const distortion = Math.sin(angle * 6 + rotationAngle * 4) * 25 * freqVal + waveVal * 30;
          const r = baseRadius + distortion;

          const x = Math.cos(angle) * r;
          const y = Math.sin(angle) * r;

          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();

        // Outer soft halo instead of expensive shadowBlur
        ctx.lineWidth = 14 * dpr;
        ctx.strokeStyle = 'rgba(168, 85, 247, 0.22)';
        ctx.stroke();

        ctx.fillStyle = '#a855f7';
        ctx.fill();

        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
        ctx.stroke();

        ctx.restore();
      } else if (activeVisualizer === '3d_spectrum') {
        ctx.save();
        ctx.translate(centerX, centerY + 100);

        const numBars = 48;
        const barWidth = (width * 0.6) / numBars;

        for (let i = 0; i < numBars; i++) {
          const val = frequencyData[i * 2] || 0;
          const barHeight = (val / 255) * (height * 0.4) + 10;
          const x = (i - numBars / 2) * (barWidth + 4);
          const offset3D = 12;

          ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
          ctx.fillRect(x + offset3D, -barHeight - offset3D, barWidth, barHeight);

          ctx.fillStyle = barGrad || '#a855f7';
          ctx.fillRect(x, -barHeight, barWidth, barHeight);

          ctx.fillStyle = '#ffffff';
          ctx.fillRect(x, -barHeight, barWidth, 3);
        }

        ctx.restore();
      }

      if (scheduleNext && isPlaying && !document.hidden) {
        animationFrameId = requestAnimationFrame(loop);
      } else {
        animationFrameId = null;
      }
    };

    const loop = (now: number) => drawFrame(now, true);

    const handleVisibility = () => {
      if (document.hidden) {
        if (animationFrameId !== null) {
          cancelAnimationFrame(animationFrameId);
          animationFrameId = null;
        }
      } else if (isPlaying && animationFrameId === null) {
        lastFrameTime = performance.now();
        animationFrameId = requestAnimationFrame(loop);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    // Draw once immediately (and continue only while playing & tab visible)
    drawFrame(performance.now(), isPlaying && !document.hidden);

    return () => {
      if (animationFrameId !== null) cancelAnimationFrame(animationFrameId);
      window.removeEventListener('resize', resizeCanvas);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [activeVisualizer, isPlaying]);

  if (activeVisualizer === 'off') return null;

  const coverSrc = api.coverUrl(currentTrack?.coverArtUrl, currentTrack?.videoId);

  return (
    <div className="fixed inset-0 z-[9999] bg-slate-950 flex flex-col justify-between overflow-hidden animate-in fade-in duration-300">
      {/* Canvas Element */}
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full object-cover" />

      {/* Top Header Bar */}
      <div className="relative z-10 p-6 flex items-center justify-between bg-gradient-to-b from-slate-950/80 to-transparent">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-purple-500/20 border border-purple-500/30 flex items-center justify-center text-purple-400">
            <Sparkles className="w-5 h-5 animate-pulse" />
          </div>
          <div>
            <h2 className="text-white font-bold text-lg tracking-wide flex items-center space-x-2">
              <span>3D Audio Engine</span>
              <span ref={fpsRef} className="text-xs px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-300 border border-purple-500/30 font-mono">
                {isPlaying ? '60 FPS' : 'IDLE'}
              </span>
            </h2>
            <p className="text-xs text-slate-400">Real-time Canvas Frequency Visualization</p>
          </div>
        </div>

        {/* Visualizer Mode Selector */}
        <div className="flex items-center space-x-2 bg-slate-900/80 backdrop-blur-md p-1.5 rounded-xl border border-slate-800">
          <button
            onClick={() => setActiveVisualizer('3d_tunnel')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center space-x-1.5 ${
              activeVisualizer === '3d_tunnel' ? 'bg-purple-600 text-white shadow-lg shadow-purple-500/30' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Disc className="w-3.5 h-3.5" />
            <span>Cyber Tunnel</span>
          </button>
          <button
            onClick={() => setActiveVisualizer('3d_blob')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center space-x-1.5 ${
              activeVisualizer === '3d_blob' ? 'bg-purple-600 text-white shadow-lg shadow-purple-500/30' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Liquid Blob</span>
          </button>
          <button
            onClick={() => setActiveVisualizer('3d_spectrum')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center space-x-1.5 ${
              activeVisualizer === '3d_spectrum' ? 'bg-purple-600 text-white shadow-lg shadow-purple-500/30' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>3D Spectrum</span>
          </button>
        </div>

        {/* Close Button */}
        <button
          onClick={() => {
            setActiveVisualizer('off');
            if (onClose) onClose();
          }}
          className="w-10 h-10 rounded-full bg-slate-900/80 hover:bg-slate-800 text-slate-300 hover:text-white flex items-center justify-center transition-all border border-slate-800"
          aria-label="Close visualizer"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Bottom Track Info Overlay */}
      {currentTrack && (
        <div className="relative z-10 p-6 flex items-center space-x-4 bg-gradient-to-t from-slate-950/90 to-transparent">
          {coverSrc ? (
            <img
              src={coverSrc}
              alt={currentTrack.title}
              decoding="async"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = 'none';
              }}
              className="w-14 h-14 rounded-xl object-cover border border-slate-700 shadow-xl"
            />
          ) : (
            <div className="w-14 h-14 rounded-xl bg-purple-600/30 flex items-center justify-center text-purple-300 font-bold text-xl border border-purple-500/30">
              <Disc className="w-6 h-6" />
            </div>
          )}
          <div>
            <h3 className="text-white font-bold text-base line-clamp-1">{currentTrack.title}</h3>
            <p className="text-slate-400 text-sm line-clamp-1">{currentTrack.artist}</p>
          </div>
        </div>
      )}
    </div>
  );
};
