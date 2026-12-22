import { Track } from '../types';

export const DUPLICATE_VARIANT_KEYWORDS = [
  'lofi', 'lo-fi', 'lo fi',
  'slowed', 'reverb', 'slowed reverb', 'slowed + reverb',
  'nightcore',
  'remix', 'remixed',
  'instrumental',
  'karaoke',
  'live', 'live version', 'live at', 'live from',
  'acoustic', 'acoustic version',
  'extended', 'extended version', 'extended mix',
  'radio edit', 'radio version',
  'fan edit', 'fan made',
  'reupload', 're-upload',
  'cover', 'covered by',
  'sped up', 'speed up', 'pitched up', 'pitched down',
  'bass boosted', 'bass boost',
  'reverbed', 'slowed down',
  '8d audio', '8d',
  'choir version', 'orchestral version',
  'piano version', 'guitar version',
];

const CLEAN_BRACKETS_RE = /[()[\]{}]/g;
const CLEAN_TAGS_RE = /\b(official video|official audio|lyric video|lyrics|audio|video|official|hd|4k|hq|remastered|remaster)\b/g;
const MULTI_SPACE_RE = /\s+/g;
const STRIP_PAREN_CONTENT_RE = /\s*[([{][^)\]}]*[)\]}]/g;
const NON_ALNUM_SPACE_RE = /[^a-z0-9\s]/g;

// Single precompiled alternation regex (longest phrases first) replacing 30+ per-call RegExp allocations
const VARIANT_KEYWORDS_RE = new RegExp(
  `\\b(?:${[...DUPLICATE_VARIANT_KEYWORDS]
    .sort((a, b) => b.length - a.length)
    .map((kw) => kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')})\\b`,
  'gi'
);

export function cleanString(str: string): string {
  return (str || '')
    .toLowerCase()
    .replace(CLEAN_BRACKETS_RE, '')
    .replace(MULTI_SPACE_RE, ' ')
    .replace(CLEAN_TAGS_RE, '')
    .replace(MULTI_SPACE_RE, ' ')
    .trim();
}

export function normalizeTitleForDuplication(title: string): string {
  return (title || '')
    .toLowerCase()
    .replace(STRIP_PAREN_CONTENT_RE, '')
    .replace(VARIANT_KEYWORDS_RE, '')
    .replace(NON_ALNUM_SPACE_RE, '')
    .replace(MULTI_SPACE_RE, ' ')
    .trim();
}

/**
 * Memory-efficient 1D DP Levenshtein distance (O(min(m, n)) space instead of O(m * n)).
 */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  // Ensure `short` is the shorter string to minimize array size
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const m = short.length;
  const n = long.length;
  const row = new Int32Array(m + 1);
  for (let i = 0; i <= m; i++) row[i] = i;

  for (let j = 1; j <= n; j++) {
    let prevDiag = row[0];
    row[0] = j;
    const chB = long.charCodeAt(j - 1);
    for (let i = 1; i <= m; i++) {
      const temp = row[i];
      const cost = short.charCodeAt(i - 1) === chB ? 0 : 1;
      const insertCost = row[i] + 1;
      const deleteCost = row[i - 1] + 1;
      const replaceCost = prevDiag + cost;
      row[i] = insertCost < deleteCost
        ? (insertCost < replaceCost ? insertCost : replaceCost)
        : (deleteCost < replaceCost ? deleteCost : replaceCost);
      prevDiag = temp;
    }
  }
  return row[m];
}

export function isDuplicateTrack(trackA: Track, trackB: Track): boolean {
  const titleA = normalizeTitleForDuplication(trackA.title || '');
  const titleB = normalizeTitleForDuplication(trackB.title || '');
  const artistA = cleanString(trackA.artist || '');
  const artistB = cleanString(trackB.artist || '');

  const sameArtist = artistA === artistB || artistA.includes(artistB) || artistB.includes(artistA);
  if (titleA === titleB && sameArtist) return true;
  if (sameArtist && titleA.length > 0 && titleB.length > 0) {
    const maxLen = Math.max(titleA.length, titleB.length);
    if (Math.abs(titleA.length - titleB.length) / maxLen >= 0.15) return false;
    const distance = levenshteinDistance(titleA, titleB);
    if (maxLen > 0 && distance / maxLen < 0.15) return true;
  }
  return false;
}
