export interface AudioFormatLike {
  url?: string;
  itag?: number;
  bitrate?: number | string;
  averageBitrate?: number | string;
  mimeType?: string;
  type?: string;
  codecs?: string;
  codec?: string;
  audioSampleRate?: number | string;
  audioQuality?: string;
  audioChannels?: number;
  audioTrack?: {
    id?: string;
    displayName?: string;
    audioIsDefault?: boolean;
  };
  contentLength?: string | number;
  content_length?: string | number;
  clen?: string | number;
}

const OPUS_ITAGS = new Set([774, 251, 250, 249, 338]);
const AAC_HIGH_ITAGS = new Set([141, 258, 256, 140]);
const HE_AAC_ITAGS = new Set([139, 599]);
const VORBIS_ITAGS = new Set([171, 172]);

function parseNum(value: number | string | undefined): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const parsed = parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export function detectAudioCodec(format: AudioFormatLike): 'lossless' | 'opus' | 'vorbis' | 'aac' | 'he-aac' | 'mp3' | 'unknown' {
  const mime = `${format.mimeType || ''} ${format.type || ''} ${format.codecs || ''} ${format.codec || ''}`.toLowerCase();
  const itag = Number(format.itag) || 0;

  if (mime.includes('flac') || mime.includes('alac') || mime.includes('audio/wav') || mime.includes('audio/x-wav')) {
    return 'lossless';
  }
  if (mime.includes('opus') || OPUS_ITAGS.has(itag)) {
    return 'opus';
  }
  if (mime.includes('vorbis') || VORBIS_ITAGS.has(itag)) {
    return 'vorbis';
  }
  if (mime.includes('mp4a.40.5') || HE_AAC_ITAGS.has(itag)) {
    return 'he-aac';
  }
  if (mime.includes('mp4a') || mime.includes('aac') || mime.includes('audio/mp4') || mime.includes('m4a') || AAC_HIGH_ITAGS.has(itag)) {
    return 'aac';
  }
  if (mime.includes('mpeg') || mime.includes('mp3')) {
    return 'mp3';
  }
  return 'unknown';
}

function getCodecEfficiency(codec: ReturnType<typeof detectAudioCodec>): number {
  // Realistic psychoacoustic efficiency relative to AAC-LC (1.00):
  // - 160 kbps Opus (~205 eff) beats 128-160 kbps AAC, while 256 kbps AAC still beats 160 kbps Opus
  // - 256 kbps Opus (itag 774, ~328 eff) beats 256 kbps AAC (itag 141, 256 eff)
  switch (codec) {
    case 'lossless': return 10.0;
    case 'opus': return 1.28;
    case 'vorbis': return 1.10;
    case 'aac': return 1.0;
    case 'he-aac': return 0.82;
    case 'mp3': return 0.78;
    default: return 0.9;
  }
}

function isDubbedTrack(format: AudioFormatLike): boolean {
  const track = format.audioTrack;
  if (!track) return false;
  if (track.audioIsDefault === false) return true;
  const label = (track.displayName || '').toLowerCase();
  if (label.includes('dubbed') || label.includes('auto-dubbed') || label.includes('descriptive')) return true;
  return false;
}

/**
 * Returns a perceptual audio quality score (higher is better).
 * Strongly prefers lossless and original/default tracks, favors Opus over equivalent-bitrate AAC,
 * prefers 48 kHz over lower sample rates, and avoids mono/low-bandwidth streams.
 */
export function scoreAudioFormat(format: AudioFormatLike): number {
  const avgBr = parseNum(format.averageBitrate);
  const peakBr = parseNum(format.bitrate);
  const rawBitrate = avgBr > 0 ? avgBr : peakBr;
  const kbps = rawBitrate > 1000 ? rawBitrate / 1000 : rawBitrate;

  const codec = detectAudioCodec(format);
  const efficiency = getCodecEfficiency(codec);

  // Baseline for unknown bitrate using known YouTube itags
  let baseKbps = kbps;
  if (baseKbps <= 0) {
    const itag = Number(format.itag) || 0;
    if (itag === 774 || itag === 141) baseKbps = 256;
    else if (itag === 251) baseKbps = 160;
    else if (itag === 140 || itag === 171) baseKbps = 128;
    else if (itag === 250) baseKbps = 70;
    else if (itag === 249 || itag === 139) baseKbps = 48;
    else baseKbps = 64;
  }

  let score = baseKbps * efficiency;

  const sampleRate = parseNum(format.audioSampleRate);
  if (sampleRate >= 48000) score *= 1.02;
  else if (sampleRate > 0 && sampleRate < 32000) score *= 0.6;

  const aq = (format.audioQuality || '').toUpperCase();
  if (aq.includes('HIGH')) score *= 1.05;
  else if (aq.includes('ULTRALOW') || aq.includes('LOW')) score *= 0.85;

  if (typeof format.audioChannels === 'number' && format.audioChannels === 1) {
    score *= 0.7;
  }

  // Keep original/default language tracks ahead of auto-dubbed tracks
  if (isDubbedTrack(format)) {
    score *= 0.1;
  }

  return score;
}

export function sortAudioFormatsByQuality<T extends AudioFormatLike>(formats: T[]): T[] {
  const hasOriginal = formats.some((f) => f.audioTrack?.audioIsDefault === true);
  const pool = hasOriginal
    ? formats.filter((f) => f.audioTrack?.audioIsDefault !== false)
    : formats;
  const source = pool.length > 0 ? pool : formats;
  return [...source].sort((a, b) => scoreAudioFormat(b) - scoreAudioFormat(a));
}

export function formatAudioSummary(format: AudioFormatLike): string {
  const codec = detectAudioCodec(format);
  const rawBr = parseNum(format.averageBitrate) || parseNum(format.bitrate);
  const kbps = rawBr > 1000 ? Math.round(rawBr / 1000) : Math.round(rawBr);
  const sr = parseNum(format.audioSampleRate);
  const srLabel = sr > 0 ? `${(sr / 1000).toFixed(sr % 1000 === 0 ? 0 : 1)}kHz` : 'auto';
  const itag = format.itag != null ? `itag=${format.itag}` : 'itag=?';
  return `${itag} ${codec.toUpperCase()} ${kbps > 0 ? `${kbps}kbps` : '?kbps'} ${srLabel}`;
}
