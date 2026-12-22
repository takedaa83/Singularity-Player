import React, { useEffect, useRef } from 'react';
import { usePlayerStore } from '../../stores/playerStore';

interface AudioVisualizerProps {
  getAnalyser: () => AnalyserNode | null;
}

export const AudioVisualizer: React.FC<AudioVisualizerProps> = ({ getAnalyser }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dataArrayRef = useRef<Uint8Array | null>(null);
  const visualizerStyle = usePlayerStore(state => state.visualizerStyle);
  const isPlaying = usePlayerStore(state => state.isPlaying);
  const animationRef = useRef<number | null>(null);

  const isPlayingRef = useRef(isPlaying);
  const styleRef = useRef(visualizerStyle);
  isPlayingRef.current = isPlaying;
  styleRef.current = visualizerStyle;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let isVisible = true;
    let isTabVisible = !document.hidden;
    let cssWidth = 0;
    let cssHeight = 0;
    let waveGrad: CanvasGradient | null = null;
    let barGrad: CanvasGradient | null = null;
    let lastFrameTime = performance.now();

    const drawIdle = () => {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, cssWidth, cssHeight);
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
      ctx.beginPath();
      if (styleRef.current === 'circular') {
        ctx.arc(cssWidth / 2, cssHeight / 2, Math.min(cssWidth, cssHeight) * 0.25, 0, 2 * Math.PI);
      } else {
        ctx.moveTo(0, cssHeight / 2);
        ctx.lineTo(cssWidth, cssHeight / 2);
      }
      ctx.stroke();
    };

    const resizeCanvas = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      cssWidth = Math.max(1, rect.width);
      cssHeight = Math.max(1, rect.height);
      canvas.width = Math.floor(cssWidth * dpr);
      canvas.height = Math.floor(cssHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      waveGrad = ctx.createLinearGradient(0, 0, cssWidth, 0);
      waveGrad.addColorStop(0, '#ffffff');
      waveGrad.addColorStop(0.5, '#aaaaaa');
      waveGrad.addColorStop(1, '#ffffff');

      barGrad = ctx.createLinearGradient(0, cssHeight, 0, 0);
      barGrad.addColorStop(0, 'rgba(255, 255, 255, 0.1)');
      barGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.6)');
      barGrad.addColorStop(1, '#ffffff');

      if (!isPlayingRef.current) {
        drawIdle();
      }
    };

    resizeCanvas();
    const resizeObserver = new ResizeObserver(resizeCanvas);
    resizeObserver.observe(canvas);

    const stopLoop = () => {
      if (animationRef.current !== null) {
        cancelAnimationFrame(animationRef.current);
        animationRef.current = null;
      }
    };

    const startIfActive = () => {
      if (isVisible && isTabVisible && isPlayingRef.current && animationRef.current === null) {
        lastFrameTime = performance.now();
        animationRef.current = requestAnimationFrame(render);
      } else if (!isPlayingRef.current) {
        drawIdle();
      }
    };

    const observer = new IntersectionObserver(([entry]) => {
      isVisible = entry.isIntersecting;
      if (isVisible && isTabVisible) startIfActive();
      else stopLoop();
    }, { threshold: 0.01 });
    observer.observe(canvas);

    const handleVisibilityChange = () => {
      isTabVisible = !document.hidden;
      if (isVisible && isTabVisible) startIfActive();
      else stopLoop();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const render = (now: number) => {
      animationRef.current = null;
      if (!isVisible || !isTabVisible) return;

      const analyser = getAnalyser();
      if (!analyser || !isPlayingRef.current) {
        drawIdle();
        return;
      }

      const dt = Math.min(3, Math.max(0.25, (now - lastFrameTime) / 16.6667));
      lastFrameTime = now;

      // Frame-rate normalized trail fade
      const trailAlpha = 1 - Math.pow(0.8, dt);
      ctx.fillStyle = `rgba(0, 0, 0, ${trailAlpha.toFixed(3)})`;
      ctx.fillRect(0, 0, cssWidth, cssHeight);

      const bufferLength = analyser.frequencyBinCount;
      if (!dataArrayRef.current || dataArrayRef.current.length !== bufferLength) {
        dataArrayRef.current = new Uint8Array(new ArrayBuffer(bufferLength));
      }
      const dataArray = dataArrayRef.current;

      if (styleRef.current === 'wave') {
        analyser.getByteTimeDomainData(dataArray as any);
        ctx.lineWidth = 3;
        ctx.strokeStyle = waveGrad || '#ffffff';
        ctx.beginPath();

        const sliceWidth = cssWidth / bufferLength;
        let x = 0;
        for (let i = 0; i < bufferLength; i++) {
          const y = (dataArray[i] / 128.0) * (cssHeight / 2);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
          x += sliceWidth;
        }
        ctx.lineTo(cssWidth, cssHeight / 2);
        ctx.stroke();
      } else if (styleRef.current === 'circular') {
        analyser.getByteFrequencyData(dataArray as any);
        const centerX = cssWidth / 2;
        const centerY = cssHeight / 2;
        const baseRadius = Math.min(cssWidth, cssHeight) * 0.22;
        const numBars = Math.min(bufferLength, 96);

        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        for (let i = 0; i < numBars; i++) {
          const percent = dataArray[i] / 255;
          const barHeight = percent * 60;
          const angle = (i / numBars) * Math.PI * 2;
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          const brightness = Math.round(40 + percent * 60);
          ctx.strokeStyle = `rgba(${brightness}%, ${brightness}%, ${brightness}%, 0.85)`;
          ctx.beginPath();
          ctx.moveTo(centerX + cos * baseRadius, centerY + sin * baseRadius);
          ctx.lineTo(centerX + cos * (baseRadius + barHeight), centerY + sin * (baseRadius + barHeight));
          ctx.stroke();
        }

        const bassVal = dataArray[2] || 0;
        const pulseRadius = baseRadius + (bassVal / 255) * 12;
        ctx.beginPath();
        ctx.arc(centerX, centerY, pulseRadius, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
        ctx.stroke();
      } else {
        analyser.getByteFrequencyData(dataArray as any);
        const displayBars = 64;
        const step = Math.max(1, Math.floor(bufferLength / displayBars));
        const slotWidth = cssWidth / displayBars;
        const rw = Math.max(1.5, slotWidth - 2);
        ctx.fillStyle = barGrad || '#ffffff';

        for (let i = 0; i < displayBars; i++) {
          let sum = 0;
          const startIdx = i * step;
          for (let j = 0; j < step; j++) {
            sum += dataArray[startIdx + j] || 0;
          }
          const val = sum / step;
          const rh = (val / 255) * cssHeight * 0.85;
          if (rh > 0) {
            ctx.beginPath();
            if (ctx.roundRect) {
              ctx.roundRect(i * slotWidth, cssHeight - rh, rw, rh, [4, 4, 0, 0]);
            } else {
              ctx.rect(i * slotWidth, cssHeight - rh, rw, rh);
            }
            ctx.fill();
          }
        }
      }

      animationRef.current = requestAnimationFrame(render);
    };

    if (isPlaying) {
      startIfActive();
    } else {
      drawIdle();
    }

    return () => {
      resizeObserver.disconnect();
      observer.disconnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      stopLoop();
    };
  }, [getAnalyser, visualizerStyle, isPlaying]);

  return (
    <div className="relative w-full h-full overflow-hidden rounded-lg bg-black border border-neutral-800">
      <canvas ref={canvasRef} className="w-full h-full block" aria-hidden="true" />
    </div>
  );
};
export default AudioVisualizer;
