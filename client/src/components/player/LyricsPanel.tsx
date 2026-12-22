import React, { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { 
  Mic2, 
  Save, 
  Edit3, 
  X, 
  Loader2, 
  Music, 
  RefreshCw, 
  Maximize2, 
  Minimize2, 
  Play, 
  Pause, 
  Check, 
  Sparkles,
  Shuffle,
  Repeat,
  Repeat1,
  Volume2,
  VolumeX,
  Star,
  MoreHorizontal,
  SkipForward,
  SkipBack,
  MessageSquare,
  Share2
} from 'lucide-react';
import { LyricQuoteCardModal } from './LyricQuoteCardModal';
import { motion, AnimatePresence } from 'framer-motion';
import { usePlayerStore } from '../../stores/playerStore';
import { useLibraryDB } from '../../hooks/useLibraryDB';
import { usePlaybackTime } from '../../hooks/usePlaybackTime';
import { useAudioEngine, timeStore } from '../../hooks/useAudioEngine';
import { api } from '../../utils/api';
import { IconButton, Typography } from '@mui/material';
import { parseTTML } from '../../utils/ttmlParser';
import { romanizeText, hasCjkCharacters } from '../../utils/romanization';

interface LyricsPanelProps {
  onClose: () => void;
}

interface WordInfo {
  word: string;
  start: number; // absolute time in milliseconds
  end: number;   // absolute time in milliseconds
  isBackground?: boolean;
  hasTrailingSpace?: boolean;
}

interface LrcLine {
  time: number; // seconds
  endTime?: number; // seconds
  text: string;
  words?: WordInfo[];
  backgroundWords?: WordInfo[];
  singer?: string; // 'v1' | 'v2'
  isBackground?: boolean; // ad-lib / backing vocal
  translation?: string;
  romanization?: string;
}

interface SyncLine {
  text: string;
  time: number | null;
}

const graphemeSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

function splitGraphemes(text: string): string[] {
  if (!text) return [];
  if (graphemeSegmenter) {
    return Array.from(graphemeSegmenter.segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

interface WordCache {
  el: HTMLElement;
  start: number;
  end: number;
  charIdx: number;
  charCount: number;
  visualP: number;
  visualLift: number;
  visualScale: number;
  visualGlow: number;
  state: 'pending' | 'active' | 'completed';
}

function smootherstep(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * x * (x * (x * 6 - 15) + 10);
}

function extractColorsFromImage(url: string): Promise<string[]> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'Anonymous';
    img.src = url;
    
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 10;
        canvas.height = 10;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve([]);
          return;
        }
        ctx.drawImage(img, 0, 0, 10, 10);
        const imgData = ctx.getImageData(0, 0, 10, 10).data;
        
        const colorCounts: { [key: string]: number } = {};
        for (let i = 0; i < imgData.length; i += 4) {
          const r = imgData[i];
          const g = imgData[i+1];
          const b = imgData[i+2];
          const a = imgData[i+3];
          if (a < 200) continue;
          
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const sat = max === 0 ? 0 : (max - min) / max;
          const lum = (max + min) / 510;
          if (lum < 0.15 || lum > 0.85) continue;
          
          const roundR = Math.round(r / 20) * 20;
          const roundG = Math.round(g / 20) * 20;
          const roundB = Math.round(b / 20) * 20;
          const key = `${roundR},${roundG},${roundB}`;
          colorCounts[key] = (colorCounts[key] || 0) + 1;
        }
        
        const uniqueKeys = Object.keys(colorCounts);
        const sortedColors = uniqueKeys.map(key => {
          const [r, g, b] = key.split(',').map(Number);
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const sat = max === 0 ? 0 : (max - min) / max;
          return { r, g, b, count: colorCounts[key], sat };
        });
        
        sortedColors.sort((a, b) => (b.sat * b.count) - (a.sat * a.count));
        
        const extracted: string[] = [];
        for (const col of sortedColors) {
          const isTooClose = extracted.some(existing => {
            const [exR, exG, exB] = existing.match(/\d+/g)!.map(Number);
            const dist = Math.sqrt(
              Math.pow(col.r - exR, 2) +
              Math.pow(col.g - exG, 2) +
              Math.pow(col.b - exB, 2)
            );
            return dist < 60;
          });
          if (!isTooClose) {
            extracted.push(`rgb(${col.r}, ${col.g}, ${col.b})`);
          }
          if (extracted.length >= 4) break;
        }
        
        const defaults = ['rgb(30, 30, 35)', 'rgb(15, 15, 20)', 'rgb(5, 5, 5)'];
        while (extracted.length < 3) {
          extracted.push(defaults[extracted.length]);
        }
        resolve(extracted);
      } catch (e) {
        console.error('Canvas color extraction error:', e);
        resolve([]);
      }
    };
    img.onerror = () => resolve([]);
  });
}

function segmentText(text: string): string[] {
  const isCJK = /[\u3000-\u303f\u3040-\u309f\u30a0-\u30ff\uff00-\uff9f\u4e00-\u9fff\u3400-\u4dbf\uac00-\ud7a3]/.test(text);
  if (isCJK) {
    const matches = text.match(/[\u3000-\u303f\u3040-\u309f\u30a0-\u30ff\uff00-\uff9f\u4e00-\u9fff\u3400-\u4dbf\uac00-\ud7a3]|[a-zA-Z0-9']+/g);
    return matches ? matches.filter(w => w.trim().length > 0) : [];
  }
  return text.split(/\s+/).filter(w => w.length > 0);
}

function computeVocalPresence(
  dataArray: Uint8Array,
  sampleRate: number,
  fftSize: number
): number {
  const binWidth = sampleRate / fftSize; // Hz per bin
  
  const fundLow  = Math.max(1, Math.round(200 / binWidth));
  const fundHigh = Math.min(dataArray.length - 1, Math.round(800 / binWidth));
  const formLow  = fundHigh;
  const formHigh = Math.min(dataArray.length - 1, Math.round(3000 / binWidth));

  let fundSq = 0, formSq = 0;
  for (let i = fundLow;  i <= fundHigh; i++) { const v = dataArray[i] / 255; fundSq += v * v; }
  for (let i = formLow;  i <= formHigh; i++) { const v = dataArray[i] / 255; formSq += v * v; }

  const fundRms = Math.sqrt(fundSq / Math.max(1, fundHigh - fundLow + 1));
  const formRms = Math.sqrt(formSq / Math.max(1, formHigh - formLow + 1));

  return Math.min(1, fundRms * 0.35 + formRms * 0.75);
}

function estimateWordsForLine(text: string, lineStartMs: number, lineEndMs: number): WordInfo[] {
  const wordsArray = segmentText(text);
  if (wordsArray.length === 0) return [];
  const totalChars = text.replace(/\s+/g, '').length || 1;
  const lineDuration = Math.max(400, lineEndMs - lineStartMs);

  const rawCharsPerSec = totalChars / (lineDuration / 1000 || 1);
  let msPerChar = 35;
  let msPerWord = 200;

  if (rawCharsPerSec > 12) {
    msPerChar = 18;
    msPerWord = 110;
  } else if (rawCharsPerSec > 8) {
    msPerChar = 24;
    msPerWord = 150;
  } else if (rawCharsPerSec < 4) {
    msPerChar = 48;
    msPerWord = 280;
  }

  const vocalDuration = wordsArray.length * msPerWord + totalChars * msPerChar;
  const minSingingFloor = Math.min(lineDuration, wordsArray.length * 160);
  const estimatedSingingDuration = Math.min(
    lineDuration,
    Math.max(minSingingFloor, vocalDuration)
  );

  let baseWeight = 160;
  let charWeight = 38;
  if (rawCharsPerSec > 12) {
    baseWeight = 220;
    charWeight = 10;
  } else if (rawCharsPerSec > 8) {
    baseWeight = 190;
    charWeight = 22;
  } else if (rawCharsPerSec < 4) {
    baseWeight = 110;
    charWeight = 55;
  }

  const wordWeights = wordsArray.map((w) => {
    const isLatin = /[a-z]/i.test(w);
    const vowelCount = isLatin
      ? (w.match(/[aeiouáéíóúàèìòùâêîôûäëïöü]/gi) || []).length
      : 0;
    const diphthongs = isLatin
      ? (w.match(/(ai|ay|ea|ee|ei|ey|oa|oe|oi|oo|ou|ow|au|aw|ie|ui)/gi) || []).length
      : 0;
    const consonantClusters = isLatin
      ? (w.match(/[^aeiouáéíóúàèìòùâêîôûäëïöü\s]{2,}/gi) || []).length
      : 0;

    let punctuationBonus = 0;
    if (/[,;:]$/.test(w)) punctuationBonus += 110;
    if (/[.!?—…]$/.test(w)) punctuationBonus += 220;

    return Math.max(
      100,
      baseWeight + vowelCount * 60 + diphthongs * 80 + w.length * charWeight - consonantClusters * 12 + punctuationBonus
    );
  });
  const totalWeight = wordWeights.reduce((sum, w) => sum + w, 0) || 1;

  let runningTime = lineStartMs;
  const words: WordInfo[] = [];
  for (let j = 0; j < wordsArray.length; j++) {
    const wordDuration = (wordWeights[j] / totalWeight) * estimatedSingingDuration;
    const wordEnd = runningTime + wordDuration;
    words.push({
      word: wordsArray[j],
      start: runningTime,
      end: wordEnd,
    });
    runningTime = wordEnd;
  }
  return words;
}

function parseLRC(lrc: string, estimateWordSync: boolean): LrcLine[] {
  if (!lrc) return [];
  const trimmed = lrc.trim();

  // 1. Check for TTML (Timed Text Markup Language from Better Lyrics / Apple Music)
  if (trimmed.includes('<tt') || (trimmed.includes('<p ') && (trimmed.includes('begin=') || trimmed.includes('<span')))) {
    const ttmlResult = parseTTML(trimmed);
    if (ttmlResult && ttmlResult.lines.length > 0) {
      return ttmlResult.lines.map((l, idx, arr) => {
        const startMs = l.time * 1000;
        const nextLineStartMs = arr[idx + 1] ? arr[idx + 1].time * 1000 : startMs + 5000;
        const endMs = l.endTime && l.endTime * 1000 > startMs ? l.endTime * 1000 : nextLineStartMs;
        const hasNativeWords = Array.isArray(l.words) && l.words.length > 0;
        const words = hasNativeWords
          ? l.words
          : estimateWordSync
            ? estimateWordsForLine(l.text, startMs, endMs)
            : undefined;
        return {
          ...l,
          endTime: endMs / 1000,
          words,
          romanization: hasCjkCharacters(l.text) ? romanizeText(l.text) : undefined,
        };
      });
    }
  }

  // 2. Try to parse as JSON
  try {
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      const parsed = JSON.parse(trimmed);
      const lines: LrcLine[] = [];
      const jsonLines = Array.isArray(parsed) ? parsed : (parsed.lines || []);
      
      for (const item of jsonLines) {
        const text = item.line || item.text || '';
        const startTimeMs = item.startTime !== undefined ? item.startTime : (item.start || item.time * 1000 || 0);
        const endTimeMs = item.endTime !== undefined ? item.endTime : (item.end || 0);
        
        const words: WordInfo[] = (item.words || []).map((w: any) => ({
          word: w.text || w.word || '',
          start: w.start !== undefined ? w.start : (w.startTime || 0),
          end: w.end !== undefined ? w.end : (w.endTime || 0),
          isBackground: w.isBackground || false
        }));
        
        lines.push({
          time: startTimeMs / 1000,
          endTime: endTimeMs > 0 ? endTimeMs / 1000 : undefined,
          text,
          words: words.length > 0 ? words : undefined,
          singer: item.singer || item.agent || undefined,
          isBackground: item.isBackground || false,
          translation: item.translation || undefined,
          romanization: hasCjkCharacters(text) ? romanizeText(text) : undefined
        });
      }
      if (lines.length > 0) {
        return lines.sort((a, b) => a.time - b.time);
      }
    }
  } catch (e) {
    // Fallback to standard LRC parser
  }

  const lines: LrcLine[] = [];
  // Parse global [offset:±ms] metadata tag if present
  let globalOffsetMs = 0;
  const offsetMatch = lrc.match(/\[offset:\s*([+-]?\d+)\s*\]/i);
  if (offsetMatch) {
    globalOffsetMs = parseInt(offsetMatch[1], 10) || 0;
  }

  // Matches [MM:SS.xx], [MM:SS.xxx], [MM:SS], [M:SS], [H:MM:SS] etc. with optional spaces
  const lineRegex = /^\[\s*(\d+)\s*:\s*(\d+)\s*(?:[.:]\s*(\d+))?\s*\](.*)/;
  const rawLines = lrc.split('\n');
  const tempParsed: { lineTime: number; content: string }[] = [];

  for (const raw of rawLines) {
    const trimmedRaw = raw.trim();
    if (!trimmedRaw) continue;

    const match = trimmedRaw.match(lineRegex);
    if (match) {
      const minutes = parseInt(match[1], 10);
      const seconds = parseInt(match[2], 10);
      const msVal = match[3] ? match[3].padEnd(3, '0').substring(0, 3) : '000';
      const ms = parseInt(msVal, 10);
      const lineTime = (minutes * 60 + seconds) * 1000 + ms + globalOffsetMs;
      const content = match[4].trim();
      if (content) {
        tempParsed.push({ lineTime, content });
      }
    }
  }

  tempParsed.sort((a, b) => a.lineTime - b.lineTime);

  for (let i = 0; i < tempParsed.length; i++) {
    const curr = tempParsed[i];
    const next = tempParsed[i + 1];
    const nextLineTime = next ? next.lineTime : curr.lineTime + 8000;
    
    // Check for Enhanced LRC word tags (e.g. <00:14.50>word <00:15.20>word)
    if (curr.content.includes('<')) {
      const words: WordInfo[] = [];
      const tagRegex = /<\s*(?:(\d+)\s*:\s*)?(\d+)\s*(?:[.:]\s*(\d+))?\s*>([^<]*)/g;
      let tagMatch;
      let matchedAny = false;

      while ((tagMatch = tagRegex.exec(curr.content)) !== null) {
        matchedAny = true;
        const tagMin = tagMatch[1] ? parseInt(tagMatch[1], 10) : 0;
        const tagSec = parseInt(tagMatch[2], 10);
        const tagMsVal = tagMatch[3] ? tagMatch[3].padEnd(3, '0').substring(0, 3) : '000';
        const tagMs = parseInt(tagMsVal, 10);
        const wordStart = (tagMin * 60 + tagSec) * 1000 + tagMs + globalOffsetMs;
        const rawWordText = tagMatch[4] || '';
        const hasTrailing = /\s$/.test(rawWordText);
        const wordText = rawWordText.trim();
        if (wordText) {
          words.push({
            word: wordText,
            start: wordStart,
            end: wordStart + 300,
            hasTrailingSpace: hasTrailing
          });
        }
      }

      if (matchedAny && words.length > 0) {
        for (let j = 0; j < words.length; j++) {
          const w = words[j];
          const nextW = words[j + 1];
          if (nextW) {
            w.end = nextW.start;
          } else {
            w.end = Math.min(nextLineTime, w.start + Math.max(350, w.word.length * 75));
          }
        }

        const cleanText = curr.content.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
        lines.push({
          time: curr.lineTime / 1000,
          endTime: nextLineTime / 1000,
          text: cleanText,
          words: words
        });
        continue;
      }
    }

    if (estimateWordSync) {
      const words = estimateWordsForLine(curr.content, curr.lineTime, nextLineTime);
      lines.push({
        time: curr.lineTime / 1000,
        endTime: nextLineTime / 1000,
        text: curr.content,
        words,
      });
    } else {
      lines.push({
        time: curr.lineTime / 1000,
        endTime: nextLineTime / 1000,
        text: curr.content,
        words: undefined,
      });
    }
  }

  return lines;
}

function formatLrcTime(time: number): string {
  const minutes = Math.floor(time / 60);
  const seconds = Math.floor(time % 60);
  const ms = Math.floor((time % 1) * 100);
  return `[${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}.${ms.toString().padStart(2, '0')}]`;
}

async function fetchiTunesCover(title: string, artist: string): Promise<string | null> {
  try {
    const cleanTitle = title.replace(/\(feat\..*?\)/i, '').replace(/\(ft\..*?\)/i, '').replace(/feat\..*/i, '').replace(/ft\..*/i, '').trim();
    const cleanArtist = artist.replace(/feat\..*/i, '').replace(/ft\..*/i, '').trim();
    const query = `${cleanArtist} ${cleanTitle}`;
    
    const res = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&limit=1`);
    if (!res.ok) return null;
    const json = await res.json();
    if (json.results && json.results.length > 0) {
      const artworkUrl = json.results[0].artworkUrl100;
      if (artworkUrl) {
        return artworkUrl.replace('100x100bb.jpg', '800x800bb.jpg');
      }
    }
  } catch (e) {
    console.error('iTunes high quality cover search failed:', e);
  }
  return null;
}

interface LyricsPlayerControlsProps {
  currentTrack: any;
  isPlaying: boolean;
  setPlaying: (p: boolean) => void;
  favorites: string[];
  handleFavToggle: () => void;
  handleStartEdit: () => void;
  shuffle: boolean;
  toggleShuffle: () => void;
  prevTrack: () => void;
  nextTrack: (f?: boolean) => void;
  repeat: 'off' | 'all' | 'one';
  handleRepeatClick: () => void;
  volume: number;
  setVolume: (v: number) => void;
  isMuted: boolean;
  toggleMute: () => void;
  wordHighlightEnabled: boolean;
  setWordHighlightEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  seek: (t: number) => void;
}

const LyricsPlayerControls: React.FC<LyricsPlayerControlsProps> = ({
  currentTrack,
  isPlaying,
  setPlaying,
  favorites,
  handleFavToggle,
  handleStartEdit,
  shuffle,
  toggleShuffle,
  prevTrack,
  nextTrack,
  repeat,
  handleRepeatClick,
  volume,
  setVolume,
  isMuted,
  toggleMute,
  wordHighlightEnabled,
  setWordHighlightEnabled,
  seek
}) => {
  const { currentTime, duration: liveDuration } = usePlaybackTime();
  const duration = currentTrack?.duration || liveDuration || 0;
  const remainingTime = duration - currentTime;
  const isFav = currentTrack ? favorites.includes(currentTrack.id) : false;

  const formatRemainingTime = (time: number) => {
    if (isNaN(time) || time < 0) return '-0:00';
    const mins = Math.floor(time / 60);
    const secs = Math.floor(time % 60);
    return `-${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const formatCurrentTime = (time: number) => {
    if (isNaN(time) || time < 0) return '0:00';
    const mins = Math.floor(time / 60);
    const secs = Math.floor(time % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  return (
    <div className="w-full max-w-[360px] flex flex-col gap-6">
      {/* Album Cover Art */}
      {currentTrack?.coverArtUrl ? (
        <img
          src={api.coverUrl(currentTrack.coverArtUrl, currentTrack.videoId) || ''}
          alt={currentTrack.title}
          onError={(e) => {
            const target = e.currentTarget;
            if (currentTrack.videoId && target.src !== `https://i.ytimg.com/vi/${currentTrack.videoId}/hqdefault.jpg`) {
              target.src = `https://i.ytimg.com/vi/${currentTrack.videoId}/hqdefault.jpg`;
            }
          }}
          className="w-full aspect-square rounded-2xl object-cover shadow-[0_20px_50px_rgba(0,0,0,0.6)] border border-white/10"
        />
      ) : (
        <div className="w-full aspect-square rounded-2xl bg-neutral-900 border border-white/10 flex items-center justify-center shadow-[0_20px_50px_rgba(0,0,0,0.6)]">
          <Music className="w-20 h-20 text-neutral-700" />
        </div>
      )}

      {/* Metadata Row */}
      <div className="flex justify-between items-center mt-2 w-full">
        <div className="flex flex-col min-w-0 pr-4">
          <h2 className="text-xl font-bold tracking-tight truncate text-white">
            {currentTrack?.title}
          </h2>
          <p className="text-sm text-neutral-400 truncate mt-1">
            {currentTrack?.artist} {currentTrack?.album ? `— ${currentTrack.album}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleFavToggle}
            className={`p-2 rounded-full transition-all active:scale-90 ${
              isFav ? 'text-primary' : 'text-neutral-400 hover:text-white'
            }`}
            title={isFav ? "Remove from Favorites" : "Add to Favorites"}
          >
            <Star className="w-5 h-5" fill={isFav ? "currentColor" : "none"} />
          </button>
          <button
            onClick={handleStartEdit}
            className="p-2 rounded-full text-neutral-400 hover:text-white transition-all active:scale-90"
            title="Edit Lyrics"
          >
            <MoreHorizontal className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Progress Slider */}
      <div className="flex flex-col gap-2 w-full">
        <div className="relative group flex items-center h-4 w-full">
          <input
            type="range"
            min="0"
            max={duration || 100}
            value={currentTime}
            onChange={(e) => seek(parseFloat(e.target.value))}
            className="w-full h-1 rounded-full cursor-pointer appearance-none focus:outline-none"
            style={{
              background: `linear-gradient(to right, var(--primary) 0%, var(--primary) ${
                duration > 0 ? (currentTime / duration) * 100 : 0
              }%, rgba(255,255,255,0.15) ${
                duration > 0 ? (currentTime / duration) * 100 : 0
              }%, rgba(255,255,255,0.15) 100%)`
            }}
          />
        </div>
        <div className="flex justify-between text-[10px] text-neutral-400 font-mono select-none px-0.5">
          <span>{formatCurrentTime(currentTime)}</span>
          <span>{formatRemainingTime(remainingTime)}</span>
        </div>
      </div>

      {/* Playback Control Deck */}
      <div className="flex items-center justify-between px-2 w-full">
        <button
          onClick={toggleShuffle}
          className={`p-2 transition-colors active:scale-90 ${
            shuffle ? 'text-primary' : 'text-neutral-400 hover:text-white'
          }`}
          aria-label="Toggle Shuffle"
        >
          <Shuffle className="w-5 h-5" />
        </button>

        <button
          onClick={prevTrack}
          className="p-2 text-neutral-400 hover:text-white active:scale-80 transition-all"
          aria-label="Previous Track"
        >
          <SkipBack className="w-6 h-6 fill-current" />
        </button>

        <button
          onClick={() => setPlaying(!isPlaying)}
          className="p-4 rounded-full bg-white text-black active:scale-90 transition-all shadow-lg flex items-center justify-center hover:bg-neutral-100"
          aria-label={isPlaying ? 'Pause' : 'Play'}
        >
          {isPlaying ? (
            <Pause className="w-6 h-6 fill-black text-black" />
          ) : (
            <Play className="w-6 h-6 fill-black text-black ml-0.5" />
          )}
        </button>

        <button
          onClick={() => nextTrack(true)}
          className="p-2 text-neutral-400 hover:text-white active:scale-80 transition-all"
          aria-label="Next Track"
        >
          <SkipForward className="w-6 h-6 fill-current" />
        </button>

        <button
          onClick={handleRepeatClick}
          className={`p-2 transition-colors active:scale-90 ${
            repeat !== 'off' ? 'text-primary' : 'text-neutral-400 hover:text-white'
          }`}
          aria-label={`Toggle Repeat, currently ${repeat}`}
        >
          {repeat === 'one' ? <Repeat1 className="w-5 h-5" /> : <Repeat className="w-5 h-5" />}
        </button>
      </div>

      {/* Volume Slider */}
      <div className="flex items-center gap-3 px-1 w-full mt-2">
        <button
          onClick={toggleMute}
          className="text-neutral-400 hover:text-white transition-colors"
          aria-label={isMuted ? 'Unmute' : 'Mute'}
        >
          {isMuted || volume === 0 ? (
            <VolumeX className="w-4 h-4" />
          ) : (
            <Volume2 className="w-4 h-4" />
          )}
        </button>
        <input
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={volume}
          onChange={(e) => setVolume(parseFloat(e.target.value))}
          className="flex-1 h-1 rounded-full cursor-pointer appearance-none"
          style={{
            background: `linear-gradient(to right, #fff 0%, #fff ${volume * 100}%, rgba(255,255,255,0.15) ${volume * 100}%, rgba(255,255,255,0.15) 100%)`
          }}
        />
      </div>

      {/* Highlight Mode Toggle Switcher */}
      <div className="flex justify-center mt-6 w-full">
        <button
          onClick={() => setWordHighlightEnabled(prev => !prev)}
          className="px-4 py-2 rounded-full bg-white/5 border border-white/10 text-neutral-300 hover:text-white hover:bg-white/10 text-xs font-semibold tracking-wide transition-all active:scale-95 shadow-md"
          title="Toggle between character-by-character and line-by-line highlights"
        >
          {wordHighlightEnabled ? 'Highlighting: Character-by-Character' : 'Highlighting: Line-by-Line'}
        </button>
      </div>
    </div>
  );
};

export const LyricsPanel: React.FC<LyricsPanelProps> = ({ onClose }) => {
  const currentTrack = usePlayerStore(state => state.currentTrack);
  const isPlaying = usePlayerStore(state => state.isPlaying);
  const playbackSpeed = usePlayerStore(state => state.playbackSpeed);
  const setPlaying = usePlayerStore(state => state.setPlaying);
  const volume = usePlayerStore(state => state.volume);
  const shuffle = usePlayerStore(state => state.shuffle);
  const repeat = usePlayerStore(state => state.repeat);
  const isMuted = usePlayerStore(state => state.isMuted);
  const favorites = usePlayerStore(state => state.favorites);
  const isBuffering = usePlayerStore(state => state.isBuffering);

  const nextTrack = usePlayerStore(state => state.nextTrack);
  const prevTrack = usePlayerStore(state => state.prevTrack);
  const toggleShuffle = usePlayerStore(state => state.toggleShuffle);
  const setRepeat = usePlayerStore(state => state.setRepeat);
  const setVolume = usePlayerStore(state => state.setVolume);
  const toggleMute = usePlayerStore(state => state.toggleMute);

  const { saveTrack, toggleFavorite } = useLibraryDB();
  const { seek, getAnalyser } = useAudioEngine();

  const [rawLrcText, setRawLrcText] = useState('');
  const [providerName, setProviderName] = useState<string | null>(null);
  const [showRomanization, setShowRomanization] = useState<boolean>(() => {
    return localStorage.getItem('lyrics_show_romanization') !== 'false';
  });
  const [showTranslation, setShowTranslation] = useState<boolean>(() => {
    return localStorage.getItem('lyrics_show_translation') === 'true';
  });
  const [syncOffset, setSyncOffset] = useState(() => {
    const stored = localStorage.getItem('lyrics_sync_offset_v2');
    if (stored !== null) {
      const parsed = parseInt(stored, 10);
      if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
  });
  const [estimateWordSync, setEstimateWordSync] = useState(() => {
    return localStorage.getItem('lyrics_estimate_word_sync') === 'true';
  });

  // Load per-track sync offset when track changes (defaults to 0ms, no artificial bias)
  useEffect(() => {
    if (!currentTrack?.id) return;
    const perTrack = localStorage.getItem(`lyrics_sync_offset:${currentTrack.id}`);
    if (perTrack !== null) {
      const parsed = parseInt(perTrack, 10);
      if (Number.isFinite(parsed)) {
        setSyncOffset(parsed);
        return;
      }
    }
    const globalStored = localStorage.getItem('lyrics_sync_offset_v2');
    if (globalStored !== null) {
      const parsed = parseInt(globalStored, 10);
      if (Number.isFinite(parsed)) {
        setSyncOffset(parsed);
        return;
      }
    }
    setSyncOffset(0);
  }, [currentTrack?.id]);

  const adjustSyncOffset = (deltaMs: number) => {
    setSyncOffset((prev) => {
      const next = Math.max(-10000, Math.min(10000, prev + deltaMs));
      if (currentTrack?.id) {
        localStorage.setItem(`lyrics_sync_offset:${currentTrack.id}`, String(next));
      } else {
        localStorage.setItem('lyrics_sync_offset_v2', String(next));
      }
      return next;
    });
  };

  const resetSyncOffset = () => {
    setSyncOffset(0);
    if (currentTrack?.id) {
      localStorage.removeItem(`lyrics_sync_offset:${currentTrack.id}`);
    } else {
      localStorage.setItem('lyrics_sync_offset_v2', '0');
    }
  };

  useEffect(() => {
    localStorage.setItem('lyrics_estimate_word_sync', estimateWordSync.toString());
  }, [estimateWordSync]);

  const [wordHighlightEnabled, setWordHighlightEnabled] = useState(() => {
    return localStorage.getItem('lyrics_word_highlight_enabled') !== 'false';
  });

  useEffect(() => {
    localStorage.setItem('lyrics_word_highlight_enabled', wordHighlightEnabled.toString());
  }, [wordHighlightEnabled]);

  const syncedLines = useMemo(() => {
    return parseLRC(rawLrcText, wordHighlightEnabled);
  }, [rawLrcText, wordHighlightEnabled]);

  const hasNativeWordTags = useMemo(() => {
    return rawLrcText.includes('<') && /<(?:(\d+):)?(\d+)(?:\s*[.:]\s*(\d+))?\s*>/.test(rawLrcText);
  }, [rawLrcText]);

  const [plainLyrics, setPlainLyrics] = useState('');
  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState('');
  const [loading, setLoading] = useState(false);
  const [hasLyrics, setHasLyrics] = useState(false);
  const [fetchError, setFetchError] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showQuoteCard, setShowQuoteCard] = useState(false);
  const [fontSize, setFontSize] = useState(26); // px

  const quoteLines = useMemo(() => {
    if (syncedLines.length > 0) return syncedLines.map((l) => l.text);
    return plainLyrics.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  }, [syncedLines, plainLyrics]);

  // Body class to hide player bar when fullscreen lyrics are open
  useEffect(() => {
    if (isFullscreen) {
      document.body.classList.add('fullscreen-lyrics-active');
    } else {
      document.body.classList.remove('fullscreen-lyrics-active');
    }
    return () => {
      document.body.classList.remove('fullscreen-lyrics-active');
    };
  }, [isFullscreen]);

  // Fetch iTunes high quality cover art (cancelled on track change; does not mutate global currentTrack)
  const [fallbackCoverUrl, setFallbackCoverUrl] = useState<string | null>(null);
  useEffect(() => {
    setFallbackCoverUrl(null);
    if (!currentTrack?.id) return;
    if (currentTrack.coverArtUrl && currentTrack.coverArtUrl.includes('800x800bb.jpg')) {
      return;
    }
    let cancelled = false;
    fetchiTunesCover(currentTrack.title, currentTrack.artist).then((url) => {
      if (!cancelled && url) setFallbackCoverUrl(url);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [currentTrack?.id, currentTrack?.title, currentTrack?.artist, currentTrack?.album, currentTrack?.duration]);

  // Real-time album cover ambient colors state (only computed in fullscreen when no cover art is rendered)
  const [ambientColors, setAmbientColors] = useState<string[]>([
    'rgb(30, 30, 35)',
    'rgb(15, 15, 20)',
    'rgb(5, 5, 5)'
  ]);

  useEffect(() => {
    if (!isFullscreen || !currentTrack?.coverArtUrl) return;
    let cancelled = false;
    const fullUrl = api.coverUrl(currentTrack.coverArtUrl, currentTrack.videoId);
    if (!fullUrl) return;
    const proxyUrl = `${api.baseUrl}/api/proxy-image?url=${encodeURIComponent(fullUrl)}`;
    extractColorsFromImage(proxyUrl).then((colors) => {
      if (!cancelled && colors && colors.length >= 3) {
        setAmbientColors(colors);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isFullscreen, currentTrack?.coverArtUrl, currentTrack?.videoId]);

  const handleFavToggle = async () => {
    if (currentTrack) {
      await toggleFavorite(currentTrack.id);
    }
  };

  const handleRepeatClick = () => {
    if (repeat === 'off') setRepeat('all');
    else if (repeat === 'all') setRepeat('one');
    else setRepeat('off');
  };

  // LRC Sync Creator State
  const [isSyncMode, setIsSyncMode] = useState(false);
  const [syncLines, setSyncLines] = useState<SyncLine[]>([]);
  const [syncIndex, setSyncIndex] = useState(0);

  const lyricsContainerRef = useRef<HTMLDivElement>(null);
  const fullLyricsContainerRef = useRef<HTMLDivElement>(null);
  const scrollWrapperRef = useRef<HTMLDivElement>(null);
  const syncContainerRef = useRef<HTMLDivElement>(null);
  
  const activeLineRef = useRef<HTMLDivElement>(null);
  const activeFullLineRef = useRef<HTMLDivElement>(null);
  const syncActiveLineRef = useRef<HTMLDivElement>(null);
  
  const wordCacheRef = useRef<WordCache[]>([]);
  const attemptedCacheLineRef = useRef<number>(-1);
  const analyserBufferRef = useRef<Uint8Array | null>(null);
  
  const lastTrackIdRef = useRef<string | null>(null);
  const wordEnergyRef = useRef(0);

  // Throttled active line index state (updated from RAF loop only on change)
  const [activeLineIndex, setActiveLineIndex] = useState(-1);
  const activeLineIndexRef = useRef(-1);

  const maxTimeMsRef = useRef(0);
  const lastTimeMsRef = useRef(0);
  const lastTrackIdForMonotonicRef = useRef<string | null>(null);

  // Center active line using native smooth scrolling in side panel
  useEffect(() => {
    if (!isFullscreen && !isSyncMode && lyricsContainerRef.current && activeLineRef.current) {
      const container = lyricsContainerRef.current;
      const activeLine = activeLineRef.current;
      const scrollTarget = activeLine.offsetTop - container.clientHeight / 2 + activeLine.clientHeight / 2;
      container.scrollTo({ top: Math.max(0, scrollTarget), behavior: 'smooth' });
    }
  }, [activeLineIndex, isFullscreen, isSyncMode]);

  // Center active line using native smooth scrolling in fullscreen mode
  useEffect(() => {
    if (isFullscreen && !isSyncMode && fullLyricsContainerRef.current && activeFullLineRef.current) {
      const container = fullLyricsContainerRef.current;
      const activeLine = activeFullLineRef.current;
      const scrollTarget = activeLine.offsetTop - container.clientHeight / 2 + activeLine.clientHeight / 2;
      container.scrollTo({ top: Math.max(0, scrollTarget), behavior: 'smooth' });
    }
  }, [activeLineIndex, isFullscreen, isSyncMode]);

  // Auto-scroll to current sync line in creator mode
  useEffect(() => {
    if (isSyncMode && syncActiveLineRef.current && syncContainerRef.current) {
      const container = syncContainerRef.current;
      const activeLine = syncActiveLineRef.current;
      const containerHeight = container.clientHeight;
      const lineTop = activeLine.offsetTop;
      const lineHeight = activeLine.clientHeight;
      const scrollTarget = lineTop - containerHeight / 2 + lineHeight / 2;

      container.scrollTo({
        top: Math.max(0, scrollTarget),
        behavior: 'smooth'
      });
    }
  }, [syncIndex, isSyncMode]);

  // Word highlighting and active line loop — suspends when paused, hidden, editing, or in sync mode
  useEffect(() => {
    if (!isPlaying || isEditing || isSyncMode || syncedLines.length === 0) {
      return;
    }

    let rafId: number | null = null;
    let lastFrameNow = performance.now();
    let smoothTimeMs = timeStore.getCurrentTime() * 1000 + syncOffset;
    // Reset monotonic locks whenever syncOffset or active track re-runs the loop so nudges apply immediately
    maxTimeMsRef.current = smoothTimeMs;
    lastTimeMsRef.current = smoothTimeMs;
    const activeTrackId = currentTrack?.id || null;
    // Always re-bind DOM character spans when syncedLines, fullscreen, or highlight mode changes
    attemptedCacheLineRef.current = -1;

    const getActiveContainer = () =>
      isFullscreen ? fullLyricsContainerRef.current : lyricsContainerRef.current;

    const resetCharEl = (el: HTMLElement) => {
      el.style.setProperty('--char-lift', '0px');
      el.style.setProperty('--char-scale', '1');
      el.style.setProperty('--char-alpha', '1');
      el.style.setProperty('--char-glow', '0px');
      el.style.setProperty('--char-glow-alpha', '0');
      el.style.setProperty('--char-halo-alpha', '0');
    };

    const cacheCharsForLine = (lineIdx: number) => {
      const container = getActiveContainer();
      const newActiveLine = syncedLines[lineIdx];
      const lineEl = container?.querySelector(`[data-line-index="${lineIdx}"]`) || null;
      if (!wordHighlightEnabled || !lineEl || !newActiveLine?.words || newActiveLine.words.length === 0) {
        attemptedCacheLineRef.current = wordHighlightEnabled ? -1 : lineIdx;
        wordCacheRef.current = [];
        return;
      }

      const charEls = Array.from(
        lineEl.querySelectorAll('.karaoke-word-group .karaoke-char')
      ) as HTMLElement[];

      // Build expected flattened character metadata using the exact same grapheme splitter as JSX
      const meta: { start: number; end: number; charIdx: number; charCount: number }[] = [];
      for (const w of newActiveLine.words) {
        const chars = splitGraphemes(w.word);
        for (let ci = 0; ci < chars.length; ci++) {
          meta.push({
            start: w.start,
            end: w.end,
            charIdx: ci,
            charCount: chars.length,
          });
        }
      }

      // React may not have committed the new active line's character spans yet on the exact frame
      // setActiveLineIndex fires; leave attemptedCacheLineRef stale so the next frame binds immediately.
      if (charEls.length === 0 || charEls.length !== meta.length) {
        attemptedCacheLineRef.current = -1;
        wordCacheRef.current = [];
        return;
      }

      attemptedCacheLineRef.current = lineIdx;
      for (const el of charEls) {
        el.classList.remove('completed', 'active');
        resetCharEl(el);
      }

      wordCacheRef.current = meta
        .map((m, i) => ({
          el: charEls[i],
          start: m.start,
          end: m.end,
          charIdx: m.charIdx,
          charCount: m.charCount,
          visualP: 0,
          visualLift: 0,
          visualScale: 1,
          visualGlow: 0,
          state: 'pending' as const,
        }))
        .filter((item) => Boolean(item.el && item.el.style));
    };

    const tick = (now: number) => {
      rafId = null;
      if (document.hidden) return;

      // Clamp dt (handles tab resume gracefully without teleporting springs)
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameNow) / 1000));
      lastFrameNow = now;

      const rawTime = timeStore.getCurrentTime();
      const stampedAt = timeStore.getStampedAt();
      const msSinceRead = now - stampedAt;
      const measuredTimeMs =
        rawTime * 1000 + (!isBuffering ? Math.min(120, msSinceRead) * playbackSpeed : 0) + syncOffset;

      if (activeTrackId !== lastTrackIdForMonotonicRef.current) {
        lastTrackIdForMonotonicRef.current = activeTrackId;
        maxTimeMsRef.current = 0;
        lastTimeMsRef.current = 0;
        smoothTimeMs = measuredTimeMs;
        attemptedCacheLineRef.current = -1;
      }

      // Smooth phase-locked clock eliminates jitter from coarse audio.currentTime updates
      const drift = measuredTimeMs - smoothTimeMs;
      const isSeeking = Math.abs(drift) > 450 || measuredTimeMs < lastTimeMsRef.current - 200;
      if (isSeeking) {
        smoothTimeMs = measuredTimeMs;
        maxTimeMsRef.current = measuredTimeMs;
        wordCacheRef.current.forEach((c) => {
          if (c.el && c.el.style) {
            c.visualP = 0;
            c.visualLift = 0;
            c.visualScale = 1;
            c.visualGlow = 0;
            c.state = 'pending';
            c.el.classList.remove('completed', 'active');
            resetCharEl(c.el);
          }
        });
      } else {
        if (!isBuffering) {
          smoothTimeMs += dt * 1000 * playbackSpeed;
        }
        // Gently pull smooth clock toward real playback time (no sudden clamps or snaps)
        smoothTimeMs += (measuredTimeMs - smoothTimeMs) * Math.min(1, dt * 6);
        if (smoothTimeMs < maxTimeMsRef.current) {
          smoothTimeMs = maxTimeMsRef.current;
        } else {
          maxTimeMsRef.current = smoothTimeMs;
        }
      }
      const timeMs = smoothTimeMs;
      lastTimeMsRef.current = measuredTimeMs;

      const analyser = getAnalyser();
      let vocalPresence = 0;
      if (analyser) {
        if (!analyserBufferRef.current || analyserBufferRef.current.length !== analyser.frequencyBinCount) {
          analyserBufferRef.current = new Uint8Array(analyser.frequencyBinCount);
        }
        analyser.getByteFrequencyData(analyserBufferRef.current as any);
        vocalPresence = computeVocalPresence(
          analyserBufferRef.current,
          analyser.context?.sampleRate || 48000,
          analyser.fftSize
        );
      }
      // Heavy low-pass smoothing prevents beat spikes from twitching characters
      wordEnergyRef.current = wordEnergyRef.current * 0.94 + vocalPresence * 0.06;

      // Binary search for active line index
      let newActiveIdx = -1;
      let low = 0;
      let high = syncedLines.length - 1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if (syncedLines[mid].time * 1000 <= timeMs) {
          newActiveIdx = mid;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }

      if (newActiveIdx !== activeLineIndexRef.current) {
        activeLineIndexRef.current = newActiveIdx;
        setActiveLineIndex(newActiveIdx);
        cacheCharsForLine(newActiveIdx);
      } else if (newActiveIdx !== -1 && attemptedCacheLineRef.current !== newActiveIdx) {
        cacheCharsForLine(newActiveIdx);
      }

      // Frame-rate-independent exponential damping factors (velvet silk feel at 60/120/144Hz)
      // WAVE_LEAD_MS (≈ 1000 / DAMP_RATE) cancels the low-pass filter's perceptual group delay
      // so each character crosses 50% brightness right on the vocal syllable.
      const DAMP_RATE = 10.5;
      const WAVE_LEAD_MS = 1000 / DAMP_RATE;
      const pLerp = 1 - Math.exp(-dt * DAMP_RATE);
      const riseLerp = 1 - Math.exp(-dt * 8.0);
      const settleLerp = 1 - Math.exp(-dt * 4.2);
      const energyBoost = Math.min(0.6, wordEnergyRef.current * 0.6);

      for (let i = 0; i < wordCacheRef.current.length; i++) {
        const ch = wordCacheRef.current[i];
        if (!ch || !ch.el || !ch.el.style) continue;

        let targetP = 0;
        const leadTimeMs = timeMs + WAVE_LEAD_MS;
        if (timeMs >= ch.end) {
          targetP = 1;
        } else if (leadTimeMs > ch.start) {
          const duration = Math.max(1, ch.end - ch.start);
          const waveWordP = (leadTimeMs - ch.start) / duration;
          // Center wave precisely on each grapheme slice (charIdx + 0.5) / charCount
          const span = ch.charCount <= 1 ? 1.0 : Math.max(1.8, Math.min(3.0, ch.charCount * 0.55));
          const spread = ch.charCount <= 1 ? 1.0 : ch.charCount;
          const center = ch.charIdx + 0.5;
          const rawCharP = (waveWordP * spread - (center - span * 0.5)) / span;
          targetP = smootherstep(rawCharP);
        }

        // Smoothly glide visual brightness, lift, scale, and glow (NEVER snap at word.end)
        ch.visualP += (targetP - ch.visualP) * pLerp;
        const wave = Math.sin(Math.max(0, Math.min(1, ch.visualP)) * Math.PI);
        const targetLift = -wave * (2.1 + energyBoost * 1.1);
        const targetScale = 1 + wave * (0.036 + energyBoost * 0.022);
        const targetGlow = wave * (10 + energyBoost * 7);

        ch.visualLift += (targetLift - ch.visualLift) * (targetLift < ch.visualLift ? riseLerp : settleLerp);
        ch.visualScale += (targetScale - ch.visualScale) * (targetScale > ch.visualScale ? riseLerp : settleLerp);
        ch.visualGlow += (targetGlow - ch.visualGlow) * (targetGlow > ch.visualGlow ? riseLerp : settleLerp);

        const isFullyLit =
          targetP >= 1 &&
          ch.visualP >= 0.996 &&
          Math.abs(ch.visualLift) < 0.04 &&
          Math.abs(ch.visualScale - 1) < 0.001 &&
          ch.visualGlow < 0.15;

        const isStillPending =
          targetP <= 0 &&
          ch.visualP <= 0.003 &&
          Math.abs(ch.visualLift) < 0.04 &&
          ch.visualGlow < 0.15;

        if (isStillPending) {
          if (ch.state !== 'pending') {
            ch.visualP = 0;
            ch.visualLift = 0;
            ch.visualScale = 1;
            ch.visualGlow = 0;
            resetCharEl(ch.el);
            ch.el.classList.remove('active', 'completed');
            ch.state = 'pending';
          }
          continue;
        }

        if (isFullyLit) {
          if (ch.state !== 'completed') {
            ch.visualP = 1;
            ch.visualLift = 0;
            ch.visualScale = 1;
            ch.visualGlow = 0;
            resetCharEl(ch.el);
            ch.el.classList.remove('active');
            ch.el.classList.add('completed');
            ch.state = 'completed';
          }
          continue;
        }

        const alpha = 0.28 + 0.72 * ch.visualP;
        const glowNorm = Math.min(1, ch.visualGlow / 12);
        ch.el.style.setProperty('--char-alpha', alpha.toFixed(3));
        ch.el.style.setProperty('--char-lift', `${ch.visualLift.toFixed(2)}px`);
        ch.el.style.setProperty('--char-scale', ch.visualScale.toFixed(4));
        ch.el.style.setProperty('--char-glow', `${ch.visualGlow.toFixed(1)}px`);
        ch.el.style.setProperty('--char-glow-alpha', (glowNorm * 0.44).toFixed(3));
        ch.el.style.setProperty('--char-halo-alpha', (glowNorm * 0.18).toFixed(3));
        if (ch.state !== 'active') {
          ch.el.classList.add('active');
          ch.el.classList.remove('completed');
          ch.state = 'active';
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    const handleVisibility = () => {
      if (document.hidden) {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
      } else if (rafId === null) {
        lastFrameNow = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    if (!document.hidden) {
      rafId = requestAnimationFrame(tick);
    }
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [isPlaying, syncedLines, playbackSpeed, isFullscreen, syncOffset, isBuffering, isEditing, isSyncMode, currentTrack?.id, wordHighlightEnabled, getAnalyser]);

  // Fetch lyrics when track changes (with AbortController & race guard)
  const fetchAbortRef = useRef<AbortController | null>(null);
  const fetchLyrics = useCallback(async (force = false) => {
    if (!currentTrack) return;
    if (!force && lastTrackIdRef.current === currentTrack.id) return;
    lastTrackIdRef.current = currentTrack.id;

    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    setRawLrcText('');
    setPlainLyrics('');
    setHasLyrics(false);
    setFetchError(false);
    setIsEditing(false);
    setIsSyncMode(false);
    setLoading(true);
    activeLineIndexRef.current = -1;
    attemptedCacheLineRef.current = -1;
    maxTimeMsRef.current = 0;
    lastTimeMsRef.current = 0;
    wordCacheRef.current = [];
    setActiveLineIndex(-1);

    const manualLyrics = (currentTrack as any).lyrics;
    if (manualLyrics) {
      if (/\[\d+:\d+/.test(manualLyrics)) {
        setRawLrcText(manualLyrics);
      }
      setPlainLyrics(manualLyrics.replace(/\[\d+:\d+\.\d+\]/g, ''));
      setHasLyrics(true);
      setLoading(false);
      return;
    }

    try {
      const params = new URLSearchParams({
        track: currentTrack.title,
        artist: currentTrack.artist,
      });
      if (currentTrack.album && currentTrack.album !== 'Single' && currentTrack.album !== 'YouTube') {
        params.set('album', currentTrack.album);
      }
      if (currentTrack.duration > 0) {
        params.set('duration', currentTrack.duration.toString());
      }

      const res = await fetch(`${api.baseUrl}/api/lyrics?${params.toString()}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (res.ok) {
        const data = await res.json();
        if (controller.signal.aborted) return;
        let loadedSynced = false;
        
        if (data.provider) {
          const names: Record<string, string> = {
            'better-lyrics': 'Better Lyrics ⚡',
            'apple-music': 'Apple Music 🎵',
            'musixmatch': 'Musixmatch',
            'lrclib': 'LRCLIB 📝',
            'netease': 'NetEase',
            'youtube': 'YouTube Captions',
          };
          setProviderName(names[data.provider] || data.provider);
        } else {
          setProviderName(null);
        }

        const effectiveSynced = data.ttml || data.syncedLyrics;
        if (effectiveSynced) {
          const cleanFallbackPlain =
            data.plainLyrics ||
            effectiveSynced
              .replace(/<[^>]+>/g, '')
              .replace(/\[\d+:\d+(?:[.:]\d+)?\]/g, '')
              .trim();
          const candidateParsed = parseLRC(effectiveSynced, false);
          if (candidateParsed.length > 0) {
            setRawLrcText(effectiveSynced);
            setPlainLyrics(cleanFallbackPlain);
            setHasLyrics(true);
            loadedSynced = true;
          } else if (data.syncedLyrics && data.syncedLyrics !== effectiveSynced) {
            const lrcParsed = parseLRC(data.syncedLyrics, false);
            if (lrcParsed.length > 0) {
              setRawLrcText(data.syncedLyrics);
              setPlainLyrics(cleanFallbackPlain);
              setHasLyrics(true);
              loadedSynced = true;
            }
          }
        }
        
        if (!loadedSynced && data.plainLyrics) {
          setPlainLyrics(data.plainLyrics);
          setHasLyrics(true);
        }
      } else {
        setFetchError(true);
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') return;
      console.error('Lyrics fetch error:', e);
      setFetchError(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [currentTrack?.id, currentTrack?.title, currentTrack?.artist, currentTrack?.album, currentTrack?.duration]);

  useEffect(() => {
    fetchLyrics();
    return () => { fetchAbortRef.current?.abort(); };
  }, [fetchLyrics]);

  const handleRetry = () => {
    fetchLyrics(true);
  };

  const handleStartEdit = () => {
    setEditText(plainLyrics);
    setIsEditing(true);
  };

  const handleSave = async () => {
    if (!currentTrack) return;
    const updatedTrack = { ...currentTrack, lyrics: editText };
    await saveTrack(updatedTrack);
    
    // Notify server to save in permanent cache
    try {
      await fetch(`${api.baseUrl}/api/lyrics/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          track: currentTrack.title,
          artist: currentTrack.artist,
          plainLyrics: editText,
          albumName: currentTrack.album,
          duration: currentTrack.duration
        })
      });
    } catch (e) {
      console.error('Server save error:', e);
    }

    usePlayerStore.setState({ currentTrack: updatedTrack });
    setPlainLyrics(editText);
    
    if (editText.includes('[00:')) {
      setRawLrcText(editText);
    } else {
      setRawLrcText('');
    }

    setHasLyrics(!!editText);
    setIsEditing(false);
  };

  const handleLineClick = (time: number) => {
    console.log('[LyricsPanel] Clicked line at time:', time);
    if (typeof time === 'number' && !isNaN(time)) {
      seek(time);
    }
  };

  // --- LRC Sync Creator Logic ---

  const startLyricsSync = () => {
    // Split lyrics by line and clean up
    const lines = plainLyrics
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.length > 0);

    const syncItems = lines.map(line => ({ text: line, time: null as number | null }));
    setSyncLines(syncItems);
    setSyncIndex(0);
    setIsSyncMode(true);
    setIsFullscreen(true); // Always sync in full screen for immersive feedback
  };

  const syncCurrentLine = () => {
    if (syncIndex >= syncLines.length) return;
    
    const updated = [...syncLines];
    updated[syncIndex].time = timeStore.getCurrentTime();
    setSyncLines(updated);
    setSyncIndex(prev => prev + 1);
  };

  const undoLastSync = () => {
    if (syncIndex === 0) return;
    const prevIdx = syncIndex - 1;
    const updated = [...syncLines];
    updated[prevIdx].time = null;
    setSyncLines(updated);
    setSyncIndex(prevIdx);
  };

  const skipCurrentLine = () => {
    if (syncIndex >= syncLines.length) return;
    setSyncIndex(prev => prev + 1);
  };

  const resetSync = () => {
    const resetLines = syncLines.map(l => ({ ...l, time: null }));
    setSyncLines(resetLines);
    setSyncIndex(0);
  };

  const saveSyncedLyrics = async () => {
    if (!currentTrack) return;

    // Filter out lines that don't have a timestamp
    const timestampedLines = syncLines.filter(l => l.time !== null);
    if (timestampedLines.length === 0) {
      alert('Sync at least one line before saving.');
      return;
    }

    // Compile into standard LRC format
    const lrcString = syncLines
      .map(l => (l.time !== null ? `${formatLrcTime(l.time)}${l.text}` : l.text))
      .join('\n');

    const updatedTrack = { ...currentTrack, lyrics: lrcString };
    await saveTrack(updatedTrack);

    // Save permanently on server disk cache
    try {
      await fetch(`${api.baseUrl}/api/lyrics/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          track: currentTrack.title,
          artist: currentTrack.artist,
          syncedLyrics: lrcString,
          plainLyrics: plainLyrics,
          albumName: currentTrack.album,
          duration: currentTrack.duration
        })
      });
    } catch (e) {
      console.error('Server save synced error:', e);
    }

    usePlayerStore.setState({ currentTrack: updatedTrack });
    setRawLrcText(lrcString);
    setIsSyncMode(false);
    setIsFullscreen(false);
  };

  // Listen to keyboard Space/Enter only while sync mode is active
  useEffect(() => {
    if (!isSyncMode) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.code === 'Enter') {
        e.preventDefault();
        syncCurrentLine();
      } else if (e.code === 'KeyZ' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        undoLastSync();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSyncMode, syncIndex, syncLines]);

  return (
    <>
      {/* Side-Panel View Mode */}
      {!isFullscreen && (
        <motion.div
          initial={{ x: 320, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: 320, opacity: 0 }}
          transition={{ duration: 0.48, ease: [0.16, 1, 0.3, 1] }}
          className="w-full sm:w-80 h-full fixed sm:relative right-0 top-0 bottom-0 bg-neutral-950 sm:bg-neutral-900/90 sm:backdrop-blur-2xl flex flex-col py-6 px-4 text-white shrink-0 z-50 sm:z-40 border-l border-white/10 shadow-2xl overflow-hidden"
        >
          <div className="flex flex-col gap-5 h-full overflow-hidden">
            {/* Header */}
            <div className="flex justify-between items-center px-2 shrink-0">
              <div className="flex items-center gap-2 flex-wrap">
                <Mic2 className="w-4 h-4 text-white" />
                <h3 className="text-sm font-semibold tracking-wide">Lyrics</h3>
                {providerName && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-400 text-[9px] font-bold tracking-wider border border-amber-500/30">
                    {providerName}
                  </span>
                )}
                {syncedLines.length > 0 && !providerName && (
                  <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 text-[9px] font-bold uppercase tracking-wider flex items-center gap-1">
                    <Sparkles className="w-2.5 h-2.5 animate-pulse" />
                    Synced
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1">
                {quoteLines.length > 0 && currentTrack && (
                  <button
                    onClick={() => setShowQuoteCard(true)}
                    className="px-3 py-1 rounded-full text-xs font-bold transition-all border bg-white/5 text-neutral-300 border-white/10 hover:text-white hover:bg-white/15 flex items-center gap-1.5"
                    title="Create shareable lyric quote card"
                  >
                    <Share2 size={12} />
                    Quote Card
                  </button>
                )}
                <button
                  onClick={() => setShowRomanization(!showRomanization)}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold transition-all border ${
                    showRomanization
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-sm'
                      : 'bg-white/5 text-neutral-400 border-white/10 hover:text-white'
                  }`}
                  title="Toggle Romaji / Pinyin transliteration"
                >
                  あ/A
                </button>
                {quoteLines.length > 0 && currentTrack && (
                  <button
                    onClick={() => setShowQuoteCard(true)}
                    className="p-1 rounded hover:bg-white/10 text-neutral-400 hover:text-white transition-colors"
                    title="Share lyric quote card"
                    aria-label="Share lyric quote card"
                  >
                    <Share2 size={14} />
                  </button>
                )}
                <IconButton onClick={() => setIsFullscreen(true)} size="small" sx={{ color: 'neutral.400' }} title="Full Screen View">
                  <Maximize2 size={14} />
                </IconButton>
                <IconButton onClick={onClose} size="small" sx={{ color: 'neutral.400' }}>
                  <X size={16} />
                </IconButton>
              </div>
            </div>

            {currentTrack ? (
              <div className="flex-1 flex flex-col gap-4 overflow-hidden pt-2">
                {/* Song Meta */}
                <div className="px-2 shrink-0">
                  <h4 className="text-xs font-semibold truncate">{currentTrack.title}</h4>
                  <p className="text-[10px] text-neutral-400 truncate mt-0.5">{currentTrack.artist}</p>
                </div>

                {/* Loading State */}
                {loading && (
                  <div className="flex-1 flex flex-col items-center justify-center gap-3 animate-fade-in">
                    <Loader2 className="w-6 h-6 text-neutral-400 animate-spin" />
                    <span className="text-xs text-neutral-500">Searching for lyrics...</span>
                  </div>
                )}

                {/* Editor Mode */}
                {isEditing && !loading && (
                  <div className="flex-1 flex flex-col gap-3 overflow-hidden animate-fade-in">
                    <textarea
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                      placeholder="Paste or write lyrics here..."
                      className="w-full flex-1 p-3.5 rounded-xl bg-neutral-900/80 border border-neutral-700 text-xs text-white placeholder-neutral-600 focus:outline-none focus:ring-1 focus:ring-white/30 resize-none font-sans leading-relaxed"
                    />
                    <div className="flex gap-2">
                      <button
                        onClick={() => setIsEditing(false)}
                        className="flex-1 py-2.5 rounded-xl bg-neutral-800 border border-neutral-700 hover:bg-neutral-700 text-xs font-medium transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={handleSave}
                        className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-xl bg-white text-black hover:bg-neutral-200 font-medium text-xs transition-all"
                      >
                        <Save className="w-3.5 h-3.5" />
                        Save
                      </button>
                    </div>
                  </div>
                )}

                {/* Synced Lyrics Display */}
                {!loading && !isEditing && syncedLines.length > 0 && (
                  <div
                    ref={lyricsContainerRef}
                    className="flex-1 overflow-y-auto px-2 relative no-scrollbar"
                  >
                    <div className="h-32" />
                    {syncedLines.map((line, idx) => {
                      const isActive = idx === activeLineIndex;
                      const isBg = line.isBackground || line.singer === 'v2';
                      const dist = Math.abs(idx - activeLineIndex);
                      let lineOpacity = 0.18;
                      let lineBlur = 1.4;
                      if (isActive) {
                        lineOpacity = 1;
                        lineBlur = 0;
                      } else if (dist === 1) {
                        lineOpacity = 0.56;
                        lineBlur = 0.4;
                      } else if (dist === 2) {
                        lineOpacity = 0.34;
                        lineBlur = 0.85;
                      }

                      return (
                        <React.Fragment key={idx}>
                          <div
                            ref={isActive ? activeLineRef : undefined}
                            onClick={() => handleLineClick(line.time)}
                            data-line-index={idx}
                            className={`lyrics-line py-2.5 px-2 cursor-pointer rounded-lg relative ${
                              isBg ? 'text-right pl-6 italic' : 'text-left'
                            } ${
                              isActive
                                ? 'active active-line text-white font-bold bg-white/[0.04]'
                                : 'text-neutral-400 hover:text-white font-semibold'
                            }`}
                            style={{ 
                              fontSize: `${fontSize - 2}px`,
                              lineHeight: 1.42,
                              transform: isActive ? 'scale(1.035) translate3d(0, 0, 0)' : 'scale(0.96) translate3d(0, 0, 0)',
                              transformOrigin: isBg ? 'right center' : 'left center',
                              opacity: lineOpacity,
                              filter: lineBlur > 0 ? `blur(${lineBlur}px)` : 'none',
                              contentVisibility: 'auto',
                              containIntrinsicSize: '0 40px',
                            }}
                          >
                            {isBg && (
                              <span className="inline-block mr-1.5 px-1 py-0.2 rounded bg-white/10 text-[9px] font-mono not-italic text-amber-300/90 align-middle">
                                BG
                              </span>
                            )}
                            {isActive && line.words && line.words.length > 0 && wordHighlightEnabled ? (
                              <span className="karaoke-word-group">
                                {line.words.map((wordInfo, wIdx) => (
                                  <React.Fragment key={wIdx}>
                                    <span
                                      className={`inline-block whitespace-nowrap ${wordInfo.isBackground ? 'italic opacity-80' : ''}`}
                                    >
                                      {splitGraphemes(wordInfo.word).map((ch, cIdx) => (
                                        <span key={cIdx} className="karaoke-char">
                                          {ch}
                                        </span>
                                      ))}
                                    </span>
                                    {wordInfo.hasTrailingSpace !== false && (wIdx < line.words!.length - 1) ? ' ' : ''}
                                  </React.Fragment>
                                ))}
                              </span>
                            ) : (
                              line.text
                            )}

                            {/* Secondary Background Vocal Track */}
                            {line.backgroundWords && line.backgroundWords.length > 0 && (
                              <div className="text-right text-xs italic text-amber-200/80 mt-1 pl-6">
                                {line.backgroundWords.map((bw, bwIdx) => (
                                  <span key={bwIdx} className="karaoke-word" data-start={bw.start} data-end={bw.end}>
                                    {bw.word}{bw.hasTrailingSpace ? ' ' : ''}
                                  </span>
                                ))}
                              </div>
                            )}

                            {/* Real-time Romanization / Romaji Subtitle */}
                            {showRomanization && line.romanization && (
                              <div className="text-[10px] font-mono text-amber-300/80 tracking-wide mt-0.5 opacity-90 not-italic">
                                {line.romanization}
                              </div>
                            )}
                            {/* Real-time Translation Subtitle */}
                            {showTranslation && line.translation && (
                              <div className="text-[10px] font-sans text-sky-300/80 mt-0.5 opacity-90 not-italic">
                                {line.translation}
                              </div>
                            )}
                          </div>

                          {/* Instrumental Break Dots Indicator */}
                          {idx < syncedLines.length - 1 && (syncedLines[idx + 1].time - (line.endTime || line.time)) > 4.5 && (
                            <div className="flex items-center gap-1.5 py-2 px-3 text-neutral-500 opacity-60">
                              <span className="w-1.5 h-1.5 rounded-full bg-white/40 animate-pulse" />
                              <span className="w-1.5 h-1.5 rounded-full bg-white/40 animate-pulse [animation-delay:0.2s]" />
                              <span className="w-1.5 h-1.5 rounded-full bg-white/40 animate-pulse [animation-delay:0.4s]" />
                            </div>
                          )}
                        </React.Fragment>
                      );
                    })}
                    <div className="h-40" />
                  </div>
                )}

                {/* Plain Lyrics Display (no sync) */}
                {!loading && !isEditing && syncedLines.length === 0 && hasLyrics && plainLyrics && (
                  <div className="flex-1 flex flex-col gap-3 overflow-hidden">
                    <div className="lyrics-plain-aesthetic flex-1 overflow-y-auto px-2 text-[14px] text-neutral-200/90 whitespace-pre-wrap">
                      {plainLyrics}
                    </div>
                    <div className="flex flex-col gap-2 shrink-0">
                      <button
                        onClick={startLyricsSync}
                        className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-white text-black hover:bg-neutral-200 font-semibold text-xs transition-all shadow-md"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        Sync Lyrics (LRC Creator)
                      </button>
                      <button
                        onClick={handleStartEdit}
                        className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-neutral-800/80 border border-neutral-700 hover:bg-neutral-700 font-semibold text-xs transition-colors"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        Edit Lyrics Text
                      </button>
                    </div>
                  </div>
                )}

                {/* No Lyrics Found State */}
                {!loading && !isEditing && !hasLyrics && (
                  <div className="flex-1 flex flex-col items-center justify-center text-center px-4 gap-4 animate-fade-in">
                    <div className="w-14 h-14 rounded-full bg-neutral-800/60 border border-neutral-700 flex items-center justify-center">
                      <Music className="w-7 h-7 text-neutral-500" />
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-neutral-400 mb-1">No lyrics found</p>
                      <p className="text-[10px] text-neutral-600 leading-relaxed">
                        We couldn't find lyrics for this track. You can add them manually or try again.
                      </p>
                    </div>
                    <div className="flex gap-2 w-full">
                      {fetchError && (
                        <button
                          onClick={handleRetry}
                          className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl bg-neutral-800 border border-neutral-700 hover:bg-neutral-700 text-xs font-medium transition-colors"
                        >
                          <RefreshCw className="w-3 h-3" />
                          Retry
                        </button>
                      )}
                      <button
                        onClick={handleStartEdit}
                        className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl bg-white text-black hover:bg-neutral-200 text-xs font-medium transition-all"
                      >
                        <Edit3 className="w-3 h-3" />
                        Add Manually
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="flex-1 flex items-center justify-center text-center py-20 text-xs text-neutral-500 italic animate-fade-in">
                Select a track to view lyrics
              </div>
            )}
          </div>
        </motion.div>
      )}

      {/* Full-Screen Immersive Karaoke / Sync Creator Mode */}
      <AnimatePresence>        {isFullscreen && (
          <motion.div
            initial={{ opacity: 0, scale: 0.98, y: 16 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 16 }}
            transition={{ duration: 0.52, ease: [0.16, 1, 0.3, 1] }}
            className="fixed inset-0 z-[100] flex flex-col bg-black text-white"
          >
            {/* High-End Apple Music-style Frosted Glass Album Aura Backdrop (single blur pass) */}
            <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
              {(api.coverUrl(fallbackCoverUrl || currentTrack?.coverArtUrl, currentTrack?.videoId)) ? (
                <img
                  src={api.coverUrl(fallbackCoverUrl || currentTrack?.coverArtUrl, currentTrack?.videoId)!}
                  alt=""
                  decoding="async"
                  className="w-full h-full object-cover blur-[72px] scale-125 opacity-30 brightness-75 contrast-125 transition-opacity duration-700"
                />
              ) : (
                <div 
                  className="w-full h-full"
                  style={{
                    background: ambientColors && ambientColors.length >= 2
                      ? `radial-gradient(circle at 30% 40%, ${ambientColors[0]} 0%, ${ambientColors[1]} 60%, #050508 100%)`
                      : 'linear-gradient(135deg, #18181f 0%, #09090b 100%)',
                    opacity: 0.75
                  }}
                />
              )}
              <div className="absolute inset-0 bg-neutral-950/65" />
            </div>

            {/* Top Bar: Close Button top-left, Settings/Toggles top-right */}
            <div className="absolute top-6 left-6 right-6 z-30 flex items-center justify-between pointer-events-none">
              <button
                onClick={() => { setIsFullscreen(false); setIsSyncMode(false); }}
                className="p-3 rounded-full bg-white/10 hover:bg-white/20 active:scale-95 transition-all text-neutral-300 hover:text-white pointer-events-auto backdrop-blur-md border border-white/10"
                title="Close Fullscreen"
              >
                <X size={20} />
              </button>

              <div className="flex items-center gap-2 pointer-events-auto backdrop-blur-md bg-black/30 p-1.5 rounded-full border border-white/10">
                {providerName && (
                  <span className="px-3 py-1 rounded-full bg-amber-500/20 text-amber-300 text-xs font-bold tracking-wider border border-amber-500/30 flex items-center gap-1.5">
                    <Sparkles className="w-3 h-3 text-amber-400" />
                    {providerName}
                  </span>
                )}
                {/* Compact per-track timing calibration (Shift+click for ±0.5s, click value to reset) */}
                <div
                  className="flex items-center gap-0.5 px-1 py-0.5 rounded-full bg-white/5 border border-white/10 text-[11px] font-mono text-neutral-300"
                  title="Lyrics timing offset (Shift+click for ±0.5s; click value to reset)"
                >
                  <button
                    onClick={(e) => adjustSyncOffset(e.shiftKey ? -500 : -100)}
                    className="px-1.5 py-0.5 rounded-full hover:bg-white/15 hover:text-white transition-colors"
                    aria-label="Delay lyrics"
                  >
                    −
                  </button>
                  <button
                    onClick={resetSyncOffset}
                    className={`min-w-[44px] text-center px-1 py-0.5 rounded-full hover:bg-white/10 transition-colors ${
                      syncOffset !== 0 ? 'text-amber-300 font-bold' : 'text-neutral-300'
                    }`}
                    aria-label="Reset lyrics timing offset"
                  >
                    {syncOffset > 0 ? `+${(syncOffset / 1000).toFixed(1)}s` : `${(syncOffset / 1000).toFixed(1)}s`}
                  </button>
                  <button
                    onClick={(e) => adjustSyncOffset(e.shiftKey ? 500 : 100)}
                    className="px-1.5 py-0.5 rounded-full hover:bg-white/15 hover:text-white transition-colors"
                    aria-label="Advance lyrics"
                  >
                    +
                  </button>
                </div>
                {quoteLines.length > 0 && currentTrack && (
                  <button
                    onClick={() => setShowQuoteCard(true)}
                    className="px-3 py-1 rounded-full text-xs font-bold transition-all border bg-white/5 text-neutral-300 border-white/10 hover:text-white hover:bg-white/15 flex items-center gap-1.5"
                    title="Create shareable lyric quote card"
                  >
                    <Share2 size={12} />
                    Quote Card
                  </button>
                )}
                <button
                  onClick={() => setShowRomanization(!showRomanization)}
                  className={`px-3 py-1 rounded-full text-xs font-bold transition-all border ${
                    showRomanization
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-sm'
                      : 'bg-white/5 text-neutral-400 border-white/10 hover:text-white'
                  }`}
                  title="Toggle CJK Romaji / Pinyin transliteration"
                >
                  あ/A Romaji
                </button>
                <button
                  onClick={() => setShowTranslation(!showTranslation)}
                  className={`px-3 py-1 rounded-full text-xs font-bold transition-all border ${
                    showTranslation
                      ? 'bg-sky-500/20 text-sky-300 border-sky-500/40 shadow-sm'
                      : 'bg-white/5 text-neutral-400 border-white/10 hover:text-white'
                  }`}
                  title="Toggle real-time lyrics translation"
                >
                  文/A Subtitles
                </button>
              </div>
            </div>

            {/* Immersive Lyrics Scrolling View (Standard Split Screen) */}
            {!isSyncMode && (
              <div className="relative z-10 flex-1 flex flex-col md:flex-row h-full w-full overflow-hidden">
                {/* Left Side: Large Album Cover & Playback Controls */}
                <div className="w-full md:w-[38%] flex flex-col justify-center items-center px-8 md:px-16 py-8 md:py-16 select-none h-full bg-transparent">
                  <LyricsPlayerControls
                    currentTrack={currentTrack}
                    isPlaying={isPlaying}
                    setPlaying={setPlaying}
                    favorites={favorites}
                    handleFavToggle={handleFavToggle}
                    handleStartEdit={handleStartEdit}
                    shuffle={shuffle}
                    toggleShuffle={toggleShuffle}
                    prevTrack={prevTrack}
                    nextTrack={nextTrack}
                    repeat={repeat}
                    handleRepeatClick={handleRepeatClick}
                    volume={volume}
                    setVolume={setVolume}
                    isMuted={isMuted}
                    toggleMute={toggleMute}
                    wordHighlightEnabled={wordHighlightEnabled}
                    setWordHighlightEnabled={setWordHighlightEnabled}
                    seek={seek}
                  />
                </div>

                {/* Right Side: Interactive Scrolling Lyrics */}
                <div className="w-full md:w-[62%] flex flex-col relative overflow-hidden h-full">
                  <div
                    ref={fullLyricsContainerRef}
                    className="flex-1 overflow-y-auto px-6 md:pl-2 md:pr-12 py-20 mask-fade-gradient bg-transparent no-scrollbar"
                  >
                    <div ref={scrollWrapperRef} className="w-full text-left">
                      <div style={{ height: '35vh' }} />
                      {syncedLines.length > 0 ? (
                        syncedLines.map((line, idx) => {
                          const isActive = idx === activeLineIndex;
                          const isBg = line.isBackground || line.singer === 'v2';
                          const dist = Math.abs(idx - activeLineIndex);
                          let lineOpacity = 0.18;
                          let lineBlur = 1.6;
                          if (isActive) {
                            lineOpacity = 1.0;
                            lineBlur = 0;
                          } else if (dist === 1) {
                            lineOpacity = 0.56;
                            lineBlur = 0.45;
                          } else if (dist === 2) {
                            lineOpacity = 0.32;
                            lineBlur = 1.0;
                          }

                          return (
                            <React.Fragment key={idx}>
                              <div
                                ref={isActive ? activeFullLineRef : undefined}
                                onClick={() => handleLineClick(line.time)}
                                data-line-index={idx}
                                className={`lyrics-line py-4 px-3 cursor-pointer select-none my-6 flex flex-col ${
                                  isBg ? 'items-end text-right origin-right' : 'items-start text-left origin-left'
                                } ${
                                  isActive ? 'active active-line' : ''
                                }`}
                                style={{
                                  fontSize: `${fontSize + 12}px`,
                                  lineHeight: 1.42,
                                  opacity: lineOpacity,
                                  filter: lineBlur > 0 ? `blur(${lineBlur}px)` : 'none',
                                  transform: isActive ? 'scale(1.035) translate3d(0, 0, 0)' : 'scale(0.955) translate3d(0, 0, 0)',
                                  color: 'white',
                                  fontWeight: isActive ? 800 : 700,
                                  letterSpacing: '-0.025em',
                                  contentVisibility: 'auto',
                                  containIntrinsicSize: '0 64px',
                                }}
                              >
                                <div className="flex items-center gap-2">
                                  {isBg && (
                                    <span className="px-2 py-0.5 rounded-full bg-white/10 text-[11px] font-mono font-medium not-italic text-amber-300/90 border border-white/10">
                                      Ad-lib / Harmony
                                    </span>
                                  )}
                                  <div className={isBg ? 'italic' : ''}>
                                    {isActive && line.words && line.words.length > 0 && wordHighlightEnabled ? (
                                      <span className="karaoke-word-group">
                                        {line.words.map((wordInfo, wIdx) => (
                                          <React.Fragment key={wIdx}>
                                            <span
                                              className={`inline-block whitespace-nowrap ${wordInfo.isBackground ? 'italic opacity-85' : ''}`}
                                            >
                                              {splitGraphemes(wordInfo.word).map((ch, cIdx) => (
                                                <span key={cIdx} className="karaoke-char">
                                                  {ch}
                                                </span>
                                              ))}
                                            </span>
                                            {wordInfo.hasTrailingSpace !== false && (wIdx < line.words!.length - 1) ? ' ' : ''}
                                          </React.Fragment>
                                        ))}
                                      </span>
                                    ) : (
                                      line.text
                                    )}
                                  </div>
                                </div>

                                {/* Secondary Background Vocal Track */}
                                {line.backgroundWords && line.backgroundWords.length > 0 && (
                                  <div className="text-right text-base italic text-amber-200/80 mt-2 pl-12">
                                    {line.backgroundWords.map((bw, bwIdx) => (
                                      <span key={bwIdx} className="karaoke-word" data-start={bw.start} data-end={bw.end}>
                                        {bw.word}{bw.hasTrailingSpace ? ' ' : ''}
                                      </span>
                                    ))}
                                  </div>
                                )}

                                {/* Real-time Romanization / Romaji Subtitle */}
                                {showRomanization && line.romanization && (
                                  <div className="text-sm font-mono text-amber-300/80 tracking-wide mt-1 opacity-90 not-italic font-normal">
                                    {line.romanization}
                                  </div>
                                )}

                                {/* Real-time Translation Subtitle */}
                                {showTranslation && line.translation && (
                                  <div className="text-sm font-sans text-sky-300/85 mt-1 opacity-90 not-italic font-normal">
                                    {line.translation}
                                  </div>
                                )}
                              </div>

                              {/* Instrumental Break Dots Indicator */}
                              {idx < syncedLines.length - 1 && (syncedLines[idx + 1].time - (line.endTime || line.time)) > 4.5 && (
                                <div className="flex items-center gap-2.5 py-4 px-3 text-neutral-500 opacity-60 my-2">
                                  <span className="w-2.5 h-2.5 rounded-full bg-white/50 animate-pulse" />
                                  <span className="w-2.5 h-2.5 rounded-full bg-white/50 animate-pulse [animation-delay:0.2s]" />
                                  <span className="w-2.5 h-2.5 rounded-full bg-white/50 animate-pulse [animation-delay:0.4s]" />
                                </div>
                              )}
                            </React.Fragment>
                          );
                        })
                      ) : (
                        <div className="lyrics-plain-aesthetic text-left text-neutral-200/90 font-semibold mt-20 text-2xl px-3 whitespace-pre-wrap">
                          {loading ? 'Fetching lyrics...' : plainLyrics || 'No synced lyrics available for this track.'}
                        </div>
                      )}
                      <div style={{ height: '35vh' }} />
                    </div>
                  </div>
                </div>

                {/* Speech Bubble Icon in bottom-right for Sync Creator Toggling */}
                <button
                  onClick={startLyricsSync}
                  className="absolute bottom-6 right-8 z-30 p-3.5 rounded-full bg-white/5 hover:bg-white/10 active:scale-95 transition-all text-neutral-400 hover:text-white"
                  title="Lyrics Sync Creator"
                >
                  <MessageSquare size={20} />
                </button>
              </div>
            )}

            {/* LRC Sync Creator Mode Layout */}
            {isSyncMode && (
              <div className="relative z-10 flex-1 flex flex-col h-full overflow-hidden">
                {/* Clean Custom Header specifically for Sync Creator Mode */}
                <div className="flex justify-between items-center px-8 py-5 border-b border-white/5 backdrop-blur-md bg-black/30">
                  <div className="flex items-center gap-4">
                    {currentTrack?.coverArtUrl && (
                      <img
                        src={api.coverUrl(currentTrack.coverArtUrl, currentTrack.videoId) || ''}
                        alt=""
                        className="w-12 h-12 rounded-lg object-cover shadow-lg animate-[spin_20s_linear_infinite]"
                        style={{ animationPlayState: isPlaying ? 'running' : 'paused' }}
                        onError={(e) => {
                          const target = e.currentTarget;
                          if (currentTrack.videoId && target.src !== `https://i.ytimg.com/vi/${currentTrack.videoId}/hqdefault.jpg`) {
                            target.src = `https://i.ytimg.com/vi/${currentTrack.videoId}/hqdefault.jpg`;
                          }
                        }}
                      />
                    )}
                    <div>
                      <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>{currentTrack?.title}</Typography>
                      <Typography variant="caption" sx={{ color: 'neutral.400' }}>{currentTrack?.artist}</Typography>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 px-4 py-1.5 rounded-full bg-red-500/20 border border-red-500/30 text-red-400 text-xs font-bold uppercase tracking-wider animate-pulse">
                    <span>Lyrics Sync Creator Mode</span>
                  </div>

                  <div className="flex items-center gap-2">
                    <IconButton onClick={() => { setIsFullscreen(false); setIsSyncMode(false); }} sx={{ color: 'white', bgcolor: 'white/10', '&:hover': { bgcolor: 'white/20' } }}>
                      <Minimize2 size={18} />
                    </IconButton>
                    <IconButton onClick={() => { setIsFullscreen(false); setIsSyncMode(false); onClose(); }} sx={{ color: 'white', bgcolor: 'white/10', '&:hover': { bgcolor: 'white/20' } }}>
                      <X size={18} />
                    </IconButton>
                  </div>
                </div>

                <div className="flex-1 flex flex-col md:flex-row overflow-hidden">
                  {/* Left side: Timeline list of lyrics */}
                  <div 
                    ref={syncContainerRef}
                    className="flex-1 overflow-y-auto px-6 md:px-12 py-10 scroll-smooth border-r border-white/5"
                  >
                    <div className="h-48" />
                    {syncLines.map((line, idx) => {
                      const isSynced = line.time !== null;
                      const isCurrent = idx === syncIndex;
                      return (
                        <div
                          key={idx}
                          ref={isCurrent ? syncActiveLineRef : undefined}
                          className={`py-3.5 px-6 my-2 rounded-xl transition-all duration-300 flex justify-between items-center ${
                            isCurrent
                              ? 'bg-red-500/20 text-white font-extrabold border border-red-500/30 scale-102'
                              : isSynced
                                ? 'text-neutral-400 font-medium opacity-50 bg-emerald-500/5'
                                  : 'text-neutral-500 font-normal opacity-30'
                          }`}
                        >
                          <span className="text-sm md:text-base">{line.text}</span>
                          {isSynced && (
                            <span className="text-xs font-mono bg-emerald-500/20 text-emerald-400 px-2 py-0.5 rounded-md flex items-center gap-1">
                              <Check className="w-3 h-3" />
                              {formatLrcTime(line.time!).replace('[', '').replace(']', '')}
                            </span>
                          )}
                          {isCurrent && (
                            <span className="text-[10px] uppercase font-bold text-red-400 tracking-wider animate-pulse">
                              Active
                            </span>
                          )}
                        </div>
                      );
                    })}
                    <div className="h-64" />
                  </div>

                  {/* Right side: Control buttons */}
                  <div className="w-full md:w-80 p-6 flex flex-col justify-center gap-4 bg-black/40 backdrop-blur-md shrink-0">
                    <div className="text-center mb-6">
                      <Typography variant="h6" sx={{ fontWeight: 700, color: 'white' }}>
                        Interactive Sync
                      </Typography>
                      <Typography variant="caption" sx={{ color: 'neutral-400', display: 'block', mt: 1 }}>
                        Press <strong>Space</strong> or <strong>Enter</strong> to sync the active line when it is sung.
                      </Typography>
                    </div>

                    {/* Playback indicator */}
                    <div className="flex items-center justify-between p-3.5 rounded-xl bg-white/5 border border-white/10 text-xs font-mono">
                      <span className="text-neutral-400">Audio Track:</span>
                      <button 
                        onClick={() => setPlaying(!isPlaying)}
                        className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-white text-black font-semibold hover:bg-neutral-200 transition-all text-[11px]"
                      >
                        {isPlaying ? <Pause size={10} /> : <Play size={10} />}
                        {isPlaying ? 'Pause' : 'Play'}
                      </button>
                    </div>

                    <button
                      onClick={syncCurrentLine}
                      className="w-full py-4 rounded-xl bg-red-600 hover:bg-red-500 text-white font-extrabold text-sm transition-all shadow-lg shadow-red-600/20 active:scale-97"
                    >
                      Sync Current Line (Space)
                    </button>

                    <div className="flex gap-2">
                      <button
                        onClick={undoLastSync}
                        disabled={syncIndex === 0}
                        className="flex-1 py-2.5 rounded-xl bg-neutral-800 border border-neutral-700 hover:bg-neutral-700 text-xs font-semibold transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                      >
                        Undo (Ctrl+Z)
                      </button>
                      <button
                        onClick={skipCurrentLine}
                        disabled={syncIndex >= syncLines.length}
                        className="flex-1 py-2.5 rounded-xl bg-neutral-800 border border-neutral-700 hover:bg-neutral-700 text-xs font-semibold transition-colors disabled:opacity-30"
                      >
                        Skip Line
                      </button>
                    </div>

                    <hr className="border-white/5 my-2" />

                    <button
                      onClick={saveSyncedLyrics}
                      className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs transition-all shadow-lg active:scale-97"
                    >
                      Save & Apply Synced LRC
                    </button>
                    
                    <button
                      onClick={resetSync}
                      className="w-full py-2.5 rounded-xl bg-neutral-900 border border-neutral-800 text-neutral-400 hover:text-white text-xs font-semibold transition-colors"
                    >
                      Reset Timestamps
                    </button>

                    <button
                      onClick={() => { setIsSyncMode(false); setIsFullscreen(false); }}
                      className="w-full py-2.5 rounded-xl bg-neutral-900 border border-red-900/30 text-red-400 hover:bg-red-500/10 text-xs font-semibold transition-colors"
                    >
                      Exit Creator Mode
                    </button>
                  </div>
                </div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {showQuoteCard && currentTrack && quoteLines.length > 0 && (
        <LyricQuoteCardModal
          track={currentTrack}
          lines={quoteLines}
          initialIndex={Math.max(0, activeLineIndex)}
          onClose={() => setShowQuoteCard(false)}
        />
      )}
    </>
  );
};

export default LyricsPanel;
