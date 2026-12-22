import { Router, Request, Response } from 'express';
import * as path from 'path';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import { getSyncDataDir } from '../utils/paths';

const router = Router();

const DATA_DIR = getSyncDataDir();
const SYNC_FILE = path.join(DATA_DIR, 'library_sync.json');
const SYNC_BACKUP_FILE = path.join(DATA_DIR, 'library_sync.backup.json');
const ROOMS_FILE = path.join(DATA_DIR, 'active_rooms.json');

const ROOM_TTL_MS = 4 * 60 * 60 * 1000;
const LISTENER_TTL_MS = 45 * 1000;
const MAX_ACTIVE_ROOMS = 200;
const MAX_LISTENERS_PER_ROOM = 50;
const MAX_QUEUE_ITEMS = 250;

let cachedSyncStatus: {
  exists: boolean;
  syncedAt: number;
  sizeBytes: number;
  trackCount: number;
  playlistCount: number;
} | null = null;

// Serialize concurrent sync pushes to avoid corrupting library_sync.json or backup.
let pushLock: Promise<void> = Promise.resolve();

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fsPromises.writeFile(tmpPath, content, 'utf-8');
  await fsPromises.rename(tmpPath, filePath);
}

// POST /api/sync/push
router.post('/push', async (req: Request, res: Response) => {
  const data = req.body;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    res.status(400).json({ error: 'Invalid library sync data structure' });
    return;
  }

  let releaseLock!: () => void;
  const previous = pushLock;
  pushLock = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });

  await previous;
  try {
    try {
      await fsPromises.access(SYNC_FILE);
      try {
        await fsPromises.copyFile(SYNC_FILE, SYNC_BACKUP_FILE);
      } catch (backupErr) {
        console.warn('[Sync Route] Failed to create sync backup:', backupErr);
      }
    } catch {
      // No existing sync file to back up yet
    }

    const payload = {
      ...data,
      syncedAt: Date.now(),
    };
    const serialized = JSON.stringify(payload);
    await atomicWriteFile(SYNC_FILE, serialized);

    cachedSyncStatus = {
      exists: true,
      syncedAt: payload.syncedAt,
      sizeBytes: Buffer.byteLength(serialized, 'utf-8'),
      trackCount: Array.isArray(payload.tracks) ? payload.tracks.length : 0,
      playlistCount: Array.isArray(payload.playlists) ? payload.playlists.length : 0,
    };

    res.json({
      success: true,
      message: 'Library synced to server successfully',
      syncedAt: payload.syncedAt,
    });
  } catch (error) {
    console.error('[Sync Route] Push error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to save sync file on server' });
    }
  } finally {
    releaseLock();
  }
});

// GET /api/sync/pull (streamed directly from disk without JSON parse+re-stringify)
router.get('/pull', async (req: Request, res: Response) => {
  try {
    await fsPromises.access(SYNC_FILE);
  } catch {
    res.status(404).json({ error: 'No synced library found on server' });
    return;
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const stream = fs.createReadStream(SYNC_FILE);
  stream.on('error', (error) => {
    console.error('[Sync Route] Pull stream error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to read sync file from server' });
    } else {
      res.destroy(error);
    }
  });
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.pipe(res);
});

// GET /api/sync/status (uses cached metadata when mtime/size unchanged)
router.get('/status', async (req: Request, res: Response) => {
  try {
    let stats: fs.Stats;
    try {
      stats = await fsPromises.stat(SYNC_FILE);
    } catch {
      cachedSyncStatus = { exists: false, syncedAt: 0, sizeBytes: 0, trackCount: 0, playlistCount: 0 };
      res.json({ exists: false });
      return;
    }

    if (cachedSyncStatus && cachedSyncStatus.exists && cachedSyncStatus.sizeBytes === stats.size) {
      res.json(cachedSyncStatus);
      return;
    }

    const content = await fsPromises.readFile(SYNC_FILE, 'utf-8');
    const parsed = JSON.parse(content);
    cachedSyncStatus = {
      exists: true,
      syncedAt: parsed.syncedAt || stats.mtimeMs,
      sizeBytes: stats.size,
      trackCount: Array.isArray(parsed.tracks) ? parsed.tracks.length : 0,
      playlistCount: Array.isArray(parsed.playlists) ? parsed.playlists.length : 0,
    };
    res.json(cachedSyncStatus);
  } catch (error) {
    console.error('[Sync Route] Status error:', error);
    res.status(500).json({ error: 'Failed to retrieve sync status' });
  }
});

// ─── Listen Together Synchronized Rooms Architecture ───────────────────

interface RoomState {
  currentTrack: any | null;
  currentTime: number;
  isPlaying: boolean;
  queue: any[];
  activeQueueIndex: number;
  updatedAt: number;
}

interface ListenerInfo {
  name: string;
  lastSeen: number;
}

interface SyncRoom {
  id: string;
  hostId: string;
  createdAt: number;
  lastActiveAt: number;
  state: RoomState;
  listeners: Map<string, ListenerInfo>;
}

const activeRooms = new Map<string, SyncRoom>();
let saveRoomsTimer: ReturnType<typeof setTimeout> | null = null;
let saveRoomsInFlight = false;
let saveRoomsPending = false;

function serializeRooms(): string {
  const obj: Record<string, any> = {};
  for (const [id, r] of activeRooms.entries()) {
    obj[id] = {
      ...r,
      listeners: Object.fromEntries(r.listeners.entries()),
    };
  }
  return JSON.stringify(obj);
}

async function flushRoomsToDisk(): Promise<void> {
  if (saveRoomsInFlight) {
    saveRoomsPending = true;
    return;
  }
  saveRoomsInFlight = true;
  try {
    do {
      saveRoomsPending = false;
      await atomicWriteFile(ROOMS_FILE, serializeRooms());
    } while (saveRoomsPending);
  } catch (e) {
    console.warn('[Sync Route] Failed to save active rooms to disk:', e);
  } finally {
    saveRoomsInFlight = false;
  }
}

function scheduleSaveRooms(): void {
  if (saveRoomsTimer) return;
  saveRoomsTimer = setTimeout(() => {
    saveRoomsTimer = null;
    void flushRoomsToDisk();
  }, 500);
  saveRoomsTimer.unref?.();
}

function loadRoomsFromDisk(): void {
  try {
    if (!fs.existsSync(ROOMS_FILE)) return;
    const content = fs.readFileSync(ROOMS_FILE, 'utf-8');
    const obj = JSON.parse(content);
    if (!obj || typeof obj !== 'object') return;
    const now = Date.now();
    for (const [id, raw] of Object.entries(obj)) {
      const r = raw as any;
      if (!r || typeof r !== 'object' || now - r.lastActiveAt >= ROOM_TTL_MS) continue;
      if (activeRooms.size >= MAX_ACTIVE_ROOMS) break;
      const listeners = new Map<string, ListenerInfo>();
      if (r.listeners && typeof r.listeners === 'object') {
        for (const [clientId, info] of Object.entries(r.listeners)) {
          if (listeners.size >= MAX_LISTENERS_PER_ROOM) break;
          if (info && typeof info === 'object') {
            const li = info as ListenerInfo;
            listeners.set(clientId, { name: String(li.name || 'Listener').slice(0, 64), lastSeen: Number(li.lastSeen) || now });
          }
        }
      }
      activeRooms.set(id, {
        id: String(r.id || id),
        hostId: String(r.hostId || ''),
        createdAt: Number(r.createdAt) || now,
        lastActiveAt: Number(r.lastActiveAt) || now,
        state: {
          currentTrack: r.state?.currentTrack ?? null,
          currentTime: Number(r.state?.currentTime) || 0,
          isPlaying: Boolean(r.state?.isPlaying),
          queue: Array.isArray(r.state?.queue) ? r.state.queue.slice(0, MAX_QUEUE_ITEMS) : [],
          activeQueueIndex: Number(r.state?.activeQueueIndex) || 0,
          updatedAt: Number(r.state?.updatedAt) || now,
        },
        listeners,
      });
    }
    if (activeRooms.size > 0) {
      console.log(`[Sync Route] Restored ${activeRooms.size} active rooms from disk storage 🔄`);
    }
  } catch (e) {
    console.warn('[Sync Route] Failed to load active rooms from disk:', e);
  }
}

loadRoomsFromDisk();

const cleanupInterval = setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const [roomId, room] of activeRooms.entries()) {
    if (now - room.lastActiveAt > ROOM_TTL_MS) {
      activeRooms.delete(roomId);
      changed = true;
    }
  }
  if (changed) scheduleSaveRooms();
}, 15 * 60 * 1000);
cleanupInterval.unref?.();

function toRoomSummary(room: SyncRoom) {
  return {
    id: room.id,
    hostId: room.hostId,
    state: room.state,
    listenerCount: room.listeners.size,
    listeners: Array.from(room.listeners.values(), (l) => l.name),
  };
}

// POST /api/sync/room/create
router.post('/room/create', (req: Request, res: Response) => {
  const { hostId, hostName, initialTrack, isPlaying, queue, activeQueueIndex } = req.body;
  if (!hostId || typeof hostId !== 'string') {
    res.status(400).json({ error: 'hostId is required' });
    return;
  }

  if (activeRooms.size >= MAX_ACTIVE_ROOMS) {
    res.status(503).json({ error: 'Maximum active rooms reached. Please try again later.' });
    return;
  }

  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let roomId = '';
  for (let attempt = 0; attempt < 20; attempt++) {
    let candidate = 'SING-';
    for (let i = 0; i < 4; i++) {
      candidate += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    if (!activeRooms.has(candidate)) {
      roomId = candidate;
      break;
    }
  }
  if (!roomId) {
    res.status(503).json({ error: 'Unable to allocate unique room code' });
    return;
  }

  const now = Date.now();
  const safeHostId = hostId.slice(0, 128);
  const listeners = new Map<string, ListenerInfo>();
  listeners.set(safeHostId, {
    name: typeof hostName === 'string' && hostName.trim() ? hostName.trim().slice(0, 64) : 'Host',
    lastSeen: now,
  });

  const room: SyncRoom = {
    id: roomId,
    hostId: safeHostId,
    createdAt: now,
    lastActiveAt: now,
    state: {
      currentTrack: initialTrack || null,
      currentTime: 0,
      isPlaying: Boolean(isPlaying),
      queue: Array.isArray(queue) ? queue.slice(0, MAX_QUEUE_ITEMS) : [],
      activeQueueIndex: typeof activeQueueIndex === 'number' ? activeQueueIndex : 0,
      updatedAt: now,
    },
    listeners,
  };

  activeRooms.set(roomId, room);
  scheduleSaveRooms();
  res.json({ success: true, roomId, room: toRoomSummary(room) });
});

// POST /api/sync/room/join
router.post('/room/join', (req: Request, res: Response) => {
  const { roomId, clientId, clientName } = req.body;
  if (!roomId || !clientId || typeof clientId !== 'string') {
    res.status(400).json({ error: 'roomId and clientId are required' });
    return;
  }

  const cleanRoomId = String(roomId).trim().toUpperCase();
  const room = activeRooms.get(cleanRoomId);
  if (!room) {
    res.status(404).json({ error: 'Room not found or expired' });
    return;
  }

  const safeClientId = clientId.slice(0, 128);
  if (!room.listeners.has(safeClientId) && room.listeners.size >= MAX_LISTENERS_PER_ROOM) {
    res.status(503).json({ error: 'Room is full' });
    return;
  }

  const now = Date.now();
  room.lastActiveAt = now;
  room.listeners.set(safeClientId, {
    name: typeof clientName === 'string' && clientName.trim() ? clientName.trim().slice(0, 64) : 'Listener',
    lastSeen: now,
  });
  scheduleSaveRooms();

  res.json({
    success: true,
    roomId: cleanRoomId,
    isHost: room.hostId === safeClientId,
    room: toRoomSummary(room),
  });
});

// POST /api/sync/room/:roomId/state (Host broadcast update)
router.post('/room/:roomId/state', (req: Request, res: Response) => {
  const { roomId } = req.params;
  const { hostId, currentTrack, currentTime, isPlaying, queue, activeQueueIndex } = req.body;

  const room = activeRooms.get(String(roomId).toUpperCase());
  if (!room) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }

  if (typeof hostId !== 'string' || room.hostId !== hostId) {
    res.status(403).json({ error: 'Only the room host can broadcast state' });
    return;
  }

  const now = Date.now();
  room.lastActiveAt = now;
  const hostListener = room.listeners.get(hostId);
  if (hostListener) {
    hostListener.lastSeen = now;
  }

  room.state = {
    currentTrack: currentTrack !== undefined ? currentTrack : room.state.currentTrack,
    currentTime: typeof currentTime === 'number' && Number.isFinite(currentTime) ? currentTime : room.state.currentTime,
    isPlaying: typeof isPlaying === 'boolean' ? isPlaying : room.state.isPlaying,
    queue: Array.isArray(queue) ? queue.slice(0, MAX_QUEUE_ITEMS) : room.state.queue,
    activeQueueIndex: typeof activeQueueIndex === 'number' ? activeQueueIndex : room.state.activeQueueIndex,
    updatedAt: now,
  };

  scheduleSaveRooms();
  res.json({ success: true, updatedAt: now });
});

// GET /api/sync/room/:roomId/poll (Listener polling & synchronization)
router.get('/room/:roomId/poll', (req: Request, res: Response) => {
  const { roomId } = req.params;
  const clientId = String(req.query.clientId || '');

  const room = activeRooms.get(String(roomId).toUpperCase());
  if (!room) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }

  const now = Date.now();
  room.lastActiveAt = now;
  const listener = clientId ? room.listeners.get(clientId) : undefined;
  if (listener) {
    listener.lastSeen = now;
  }

  let removed = false;
  for (const [id, info] of room.listeners.entries()) {
    if (now - info.lastSeen > LISTENER_TTL_MS && id !== room.hostId) {
      room.listeners.delete(id);
      removed = true;
    }
  }
  if (removed) scheduleSaveRooms();

  res.json({
    success: true,
    roomId: room.id,
    isHost: room.hostId === clientId,
    state: room.state,
    listenerCount: room.listeners.size,
    listeners: Array.from(room.listeners.values(), (l) => l.name),
    serverTime: now,
  });
});

export default router;
