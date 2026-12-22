import { Router, Request, Response } from 'express';
import { fetchLyrics, saveLyrics, clearLyricsCache } from '../services/lyricsService';
import { SearchService } from '../services/searchService';

const router = Router();

// GET /api/lyrics?track=...&artist=...&album=...&duration=...
router.get('/', async (req: Request, res: Response) => {
  const track = typeof req.query.track === 'string' ? req.query.track.trim() : '';
  const artist = typeof req.query.artist === 'string' ? req.query.artist.trim() : '';
  const album = typeof req.query.album === 'string' ? req.query.album.trim() : undefined;
  const parsedDuration = typeof req.query.duration === 'string' ? parseFloat(req.query.duration) : undefined;
  const duration = parsedDuration !== undefined && Number.isFinite(parsedDuration) && parsedDuration >= 0 ? parsedDuration : undefined;

  if (!track || !artist) {
    res.status(400).json({ error: 'track and artist parameters are required' });
    return;
  }

  try {
    const result = await fetchLyrics(track, artist, album, duration);
    if (result) {
      res.json(result);
    } else {
      res.status(404).json({ error: 'No lyrics found' });
    }
  } catch (error) {
    console.error('[Lyrics Route] Error:', error);
    res.status(500).json({ error: 'Failed to fetch lyrics' });
  }
});

const MAX_LYRICS_FIELD_LENGTH = 512 * 1024; // 512 KB cap per lyrics field

// POST /api/lyrics/save
router.post('/save', async (req: Request, res: Response) => {
  const { track, artist, syncedLyrics, plainLyrics, albumName, duration } = req.body;

  if (typeof track !== 'string' || !track.trim() || typeof artist !== 'string' || !artist.trim()) {
    res.status(400).json({ error: 'track and artist are required' });
    return;
  }

  if (
    (typeof syncedLyrics === 'string' && syncedLyrics.length > MAX_LYRICS_FIELD_LENGTH) ||
    (typeof plainLyrics === 'string' && plainLyrics.length > MAX_LYRICS_FIELD_LENGTH)
  ) {
    res.status(413).json({ error: 'Lyrics payload exceeds maximum allowed size' });
    return;
  }

  try {
    const data = {
      syncedLyrics: typeof syncedLyrics === 'string' ? syncedLyrics : null,
      plainLyrics: typeof plainLyrics === 'string' ? plainLyrics : null,
      provider: 'manual',
      trackName: track.trim(),
      artistName: artist.trim(),
      albumName: typeof albumName === 'string' ? albumName : '',
      duration: typeof duration === 'number' && Number.isFinite(duration) && duration >= 0 ? duration : 0
    };
    await saveLyrics(data.trackName, data.artistName, data);
    res.json({ success: true, message: 'Lyrics saved successfully' });
  } catch (error) {
    console.error('[Lyrics Route] Save error:', error);
    res.status(500).json({ error: 'Failed to save lyrics' });
  }
});

// POST /api/lyrics/clear
router.post('/clear', async (req: Request, res: Response) => {
  try {
    await clearLyricsCache();
    SearchService.clearSearchCache();
    res.json({ success: true, message: 'Server-side lyrics and search caches cleared successfully' });
  } catch (error) {
    console.error('[Lyrics Route] Clear cache error:', error);
    res.status(500).json({ error: 'Failed to clear cache' });
  }
});

export default router;
