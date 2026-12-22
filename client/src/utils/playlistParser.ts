export interface ParsedPlaylistEntry {
  title: string;
  artist: string;
  urlOrPath: string;
  duration: number;
}

/**
 * Parses standard .m3u / .m3u8 and .pls playlist files into normalized track entries.
 */
export function parseExternalPlaylist(fileName: string, content: string): { name: string; entries: ParsedPlaylistEntry[] } {
  const baseName = fileName.replace(/\.(m3u8?|pls)$/i, '').replace(/[_-]+/g, ' ').trim() || 'Imported Playlist';
  const lower = fileName.toLowerCase();
  const entries: ParsedPlaylistEntry[] = [];

  if (lower.endsWith('.pls')) {
    const fileMap = new Map<string, string>();
    const titleMap = new Map<string, string>();
    const lenMap = new Map<string, number>();

    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      const fMatch = line.match(/^File(\d+)=(.+)$/i);
      if (fMatch) fileMap.set(fMatch[1], fMatch[2].trim());
      const tMatch = line.match(/^Title(\d+)=(.+)$/i);
      if (tMatch) titleMap.set(tMatch[1], tMatch[2].trim());
      const lMatch = line.match(/^Length(\d+)=(-?\d+)$/i);
      if (lMatch) lenMap.set(lMatch[1], Math.max(0, parseInt(lMatch[2], 10) || 0));
    }

    for (const [idx, urlOrPath] of fileMap.entries()) {
      const rawTitle = titleMap.get(idx) || urlOrPath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || 'Unknown Track';
      const [artist, title] = splitArtistTitle(rawTitle);
      entries.push({ artist, title, urlOrPath, duration: lenMap.get(idx) || 0 });
    }
    return { name: baseName, entries };
  }

  // .m3u / .m3u8
  let pendingDuration = 0;
  let pendingTitle: string | null = null;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const info = line.slice('#EXTINF:'.length);
      const commaIdx = info.indexOf(',');
      if (commaIdx !== -1) {
        pendingDuration = Math.max(0, parseInt(info.slice(0, commaIdx), 10) || 0);
        pendingTitle = info.slice(commaIdx + 1).trim();
      }
      continue;
    }
    if (line.startsWith('#')) continue;

    const fallback = line.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || 'Unknown Track';
    const [artist, title] = splitArtistTitle(pendingTitle || fallback);
    entries.push({ artist, title, urlOrPath: line, duration: pendingDuration });
    pendingDuration = 0;
    pendingTitle = null;
  }

  return { name: baseName, entries };
}

function splitArtistTitle(raw: string): [string, string] {
  const clean = raw.replace(/\s+/g, ' ').trim();
  const sepIdx = clean.indexOf(' - ');
  if (sepIdx > 0) {
    return [clean.slice(0, sepIdx).trim(), clean.slice(sepIdx + 3).trim()];
  }
  return ['Unknown Artist', clean || 'Unknown Track'];
}
