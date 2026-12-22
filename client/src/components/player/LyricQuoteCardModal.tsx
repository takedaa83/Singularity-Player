import React, { useMemo, useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Download, Copy, Check } from 'lucide-react';
import { Track } from '../../types';
import { api } from '../../utils/api';

interface LyricQuoteCardModalProps {
  track: Track;
  lines: string[];
  initialIndex?: number;
  onClose: () => void;
}

type CardTheme = 'obsidian' | 'ambient' | 'paper';

const CARD_THEMES: { id: CardTheme; label: string }[] = [
  { id: 'obsidian', label: 'Obsidian' },
  { id: 'ambient', label: 'Ambient' },
  { id: 'paper', label: 'Paper' },
];

export const LyricQuoteCardModal: React.FC<LyricQuoteCardModalProps> = ({
  track,
  lines,
  initialIndex = 0,
  onClose,
}) => {
  const cleanLines = useMemo(() => lines.map((l) => l.trim()).filter(Boolean), [lines]);
  const [selectedIndices, setSelectedIndices] = useState<number[]>(() => {
    const start = Math.max(0, Math.min(initialIndex, Math.max(0, cleanLines.length - 1)));
    return cleanLines.slice(start, start + 2).map((_, offset) => start + offset);
  });
  const [theme, setTheme] = useState<CardTheme>('obsidian');
  const [copied, setCopied] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string>('');

  const selectedText = useMemo(
    () => [...selectedIndices].sort((a, b) => a - b).map((i) => cleanLines[i]).filter(Boolean),
    [selectedIndices, cleanLines]
  );

  const toggleLine = (idx: number) => {
    setSelectedIndices((prev) => {
      if (prev.includes(idx)) {
        return prev.length > 1 ? prev.filter((i) => i !== idx) : prev;
      }
      if (prev.length >= 4) {
        return [...prev.slice(1), idx];
      }
      return [...prev, idx];
    });
  };

  const renderCard = useCallback(async (): Promise<HTMLCanvasElement> => {
    const W = 1080;
    const H = 1350;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;

    // Load cover art cleanly (CORS-safe fallback)
    const coverSrc = api.coverUrl(track.coverArtUrl, track.videoId);
    let coverImg: HTMLImageElement | null = null;
    if (coverSrc) {
      coverImg = await new Promise<HTMLImageElement | null>((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = coverSrc;
      });
    }

    // Background
    if (theme === 'paper') {
      ctx.fillStyle = '#f5f4f0';
      ctx.fillRect(0, 0, W, H);
    } else if (theme === 'ambient' && coverImg) {
      ctx.save();
      ctx.filter = 'blur(72px) saturate(1.4)';
      ctx.drawImage(coverImg, -140, -140, W + 280, H + 280);
      ctx.restore();
      const overlay = ctx.createLinearGradient(0, 0, 0, H);
      overlay.addColorStop(0, 'rgba(10,11,15,0.45)');
      overlay.addColorStop(1, 'rgba(6,6,10,0.82)');
      ctx.fillStyle = overlay;
      ctx.fillRect(0, 0, W, H);
    } else {
      const bg = ctx.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, '#121318');
      bg.addColorStop(1, '#07070a');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      const glow = ctx.createRadialGradient(W * 0.25, H * 0.18, 0, W * 0.25, H * 0.18, 720);
      glow.addColorStop(0, 'rgba(250,45,85,0.16)');
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);
    }

    const isLight = theme === 'paper';
    const fgPrimary = isLight ? '#111217' : '#f5f5f7';
    const fgMuted = isLight ? 'rgba(17,18,23,0.52)' : 'rgba(244,244,246,0.56)';
    const borderCol = isLight ? 'rgba(17,18,23,0.1)' : 'rgba(255,255,255,0.12)';

    // Inner glass frame
    const pad = 88;
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 2;
    roundRect(ctx, pad, pad, W - pad * 2, H - pad * 2, 48);
    ctx.stroke();

    // Header: Album Art + Track Meta
    const artSize = 132;
    const artX = pad + 58;
    const artY = pad + 62;
    ctx.save();
    roundRect(ctx, artX, artY, artSize, artSize, 26);
    ctx.clip();
    if (coverImg) {
      ctx.drawImage(coverImg, artX, artY, artSize, artSize);
    } else {
      ctx.fillStyle = isLight ? '#e4e4e7' : '#1f2028';
      ctx.fillRect(artX, artY, artSize, artSize);
    }
    ctx.restore();

    ctx.fillStyle = fgPrimary;
    ctx.font = '700 38px "Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif';
    ctx.fillText(truncateText(ctx, track.title, 620), artX + artSize + 32, artY + 56);

    ctx.fillStyle = fgMuted;
    ctx.font = '500 28px "Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif';
    ctx.fillText(truncateText(ctx, track.artist, 620), artX + artSize + 32, artY + 102);

    // Lyrics quote body
    const textMaxWidth = W - (pad + 62) * 2;
    const fontSize = selectedText.join(' ').length > 120 ? 50 : selectedText.length >= 3 ? 58 : 66;
    const lineHeight = fontSize * 1.28;
    ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif`;
    ctx.fillStyle = fgPrimary;

    const wrapped: string[] = [];
    for (const rawLine of selectedText) {
      const words = rawLine.split(/\s+/);
      let current = '';
      for (const word of words) {
        const next = current ? `${current} ${word}` : word;
        if (ctx.measureText(next).width > textMaxWidth && current) {
          wrapped.push(current);
          current = word;
        } else {
          current = next;
        }
      }
      if (current) wrapped.push(current);
    }

    const totalTextHeight = wrapped.length * lineHeight;
    let y = Math.max(artY + artSize + 135, (H - totalTextHeight) / 2 + 24);
    for (const line of wrapped) {
      ctx.fillText(line, pad + 62, y);
      y += lineHeight;
    }

    // Subtle accent bar + Singularity signature
    ctx.fillStyle = isLight ? '#fa2d55' : 'rgba(250,45,85,0.85)';
    roundRect(ctx, pad + 62, H - pad - 96, 44, 5, 3);
    ctx.fill();

    ctx.fillStyle = fgMuted;
    ctx.font = '600 24px "Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif';
    ctx.fillText('Singularity Player', pad + 122, H - pad - 85);

    return canvas;
  }, [track, theme, selectedText]);

  useEffect(() => {
    let active = true;
    renderCard().then((canvas) => {
      if (active) setPreviewUrl(canvas.toDataURL('image/png'));
    });
    return () => { active = false; };
  }, [renderCard]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleDownload = async () => {
    const canvas = await renderCard();
    const link = document.createElement('a');
    link.download = `${track.title.replace(/[^\w\-]+/g, '_')}_quote.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  };

  const handleCopy = async () => {
    try {
      const canvas = await renderCard();
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (blob && 'ClipboardItem' in window) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      }
    } catch {
      handleDownload();
    }
  };

  return (
    <AnimatePresence>
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Share lyric quote card"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
      >
        <motion.div
          initial={{ scale: 0.96, opacity: 0, y: 12 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          exit={{ scale: 0.96, opacity: 0, y: 12 }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-4xl max-h-[90vh] rounded-2xl bg-[#101116] border border-white/10 shadow-2xl overflow-hidden flex flex-col md:flex-row text-white"
        >
          {/* Left: Preview */}
          <div className="md:w-1/2 p-6 flex items-center justify-center bg-black/40 border-b md:border-b-0 md:border-r border-white/10">
            {previewUrl ? (
              <img
                src={previewUrl}
                alt="Lyric quote card preview"
                className="max-h-[60vh] w-auto rounded-xl shadow-2xl border border-white/10"
              />
            ) : (
              <div className="w-64 h-80 rounded-xl bg-white/5 animate-pulse" />
            )}
          </div>

          {/* Right: Line Picker & Export */}
          <div className="md:w-1/2 p-6 flex flex-col gap-4 overflow-hidden">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold tracking-tight">Lyric Quote Card</h3>
                <p className="text-xs text-slate-400">Pick 1–4 lines to export</p>
              </div>
              <button
                onClick={onClose}
                aria-label="Close quote card modal"
                className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Theme switcher */}
            <div className="flex gap-2">
              {CARD_THEMES.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTheme(t.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                    theme === t.id
                      ? 'bg-[var(--primary)]/20 border-[var(--primary)]/60 text-white'
                      : 'bg-white/5 border-white/10 text-slate-400 hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* Line selector */}
            <div className="flex-1 overflow-y-auto space-y-1.5 pr-1 max-h-64 md:max-h-none">
              {cleanLines.map((line, idx) => {
                const selected = selectedIndices.includes(idx);
                return (
                  <button
                    key={idx}
                    onClick={() => toggleLine(idx)}
                    className={`w-full text-left px-3 py-2 rounded-xl text-xs transition-colors border ${
                      selected
                        ? 'bg-[var(--primary)]/15 border-[var(--primary)]/50 text-white font-medium'
                        : 'bg-white/[0.03] border-white/[0.06] text-slate-400 hover:text-white hover:bg-white/[0.06]'
                    }`}
                  >
                    {line}
                  </button>
                );
              })}
            </div>

            {/* Export buttons */}
            <div className="flex gap-2 pt-2 border-t border-white/10">
              <button
                onClick={handleCopy}
                className="flex-1 flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 text-xs font-semibold transition-colors"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied!' : 'Copy Image'}
              </button>
              <button
                onClick={handleDownload}
                className="flex-1 flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-[var(--primary)] hover:opacity-90 text-white text-xs font-semibold transition-opacity"
              >
                <Download className="w-3.5 h-3.5" />
                Save PNG
              </button>
            </div>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
};

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 0 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}
