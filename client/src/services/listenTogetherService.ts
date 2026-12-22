/**
 * LISTEN TOGETHER: REAL-TIME SYNCHRONIZED LISTENING ROOMS
 */

import { Track } from '../types';
import { getApiBaseUrl } from '../utils/api';
import { usePlayerStore } from '../stores/playerStore';
import { audioEngine, timeStore } from '../hooks/useAudioEngine';

export interface RoomState {
  currentTrack: Track | null;
  currentTime: number;
  isPlaying: boolean;
  queue: Track[];
  activeQueueIndex: number;
  updatedAt: number;
}

export interface RoomInfo {
  id: string;
  hostId: string;
  isHost: boolean;
  listenerCount: number;
  listeners: string[];
  state: RoomState;
}

function compactTrack(track: Track | null): Partial<Track> | null {
  if (!track) return null;
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    duration: track.duration,
    coverArtUrl: track.coverArtUrl,
    source: track.source,
    streamUrl: track.streamUrl,
    videoId: track.videoId,
    genre: track.genre,
    year: track.year,
    addedAt: track.addedAt,
    filePath: track.filePath,
    mimeType: track.mimeType,
  };
}

class ListenTogetherService {
  private clientId: string;
  private clientName: string;
  private currentRoomId: string | null = null;
  private isHost = false;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private pollAbortController: AbortController | null = null;
  private hostBroadcastThrottle: ReturnType<typeof setTimeout> | null = null;
  private isSyncingFromHost = false;
  private consecutiveFailures = 0;
  private clockOffsetMs = 0;
  private pageHideBound = false;

  constructor() {
    let storedId = localStorage.getItem('singularity_client_id');
    if (!storedId) {
      storedId = 'client_' + (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2, 11));
      localStorage.setItem('singularity_client_id', storedId);
    }
    this.clientId = storedId;
    this.clientName = localStorage.getItem('singularity_client_name') || 'Music Explorer';

    if (typeof window !== 'undefined' && !this.pageHideBound) {
      this.pageHideBound = true;
      window.addEventListener('pagehide', () => {
        if (this.currentRoomId) {
          this.stopPolling();
        }
      });
    }
  }

  public getClientId(): string {
    return this.clientId;
  }

  public getClientName(): string {
    return this.clientName;
  }

  public setClientName(name: string): void {
    this.clientName = name.trim() || 'Music Explorer';
    localStorage.setItem('singularity_client_name', this.clientName);
  }

  public getActiveRoomId(): string | null {
    return this.currentRoomId;
  }

  public getIsHost(): boolean {
    return this.isHost;
  }

  public async createRoom(hostName?: string): Promise<{ success: boolean; roomId?: string; error?: string }> {
    if (hostName) this.setClientName(hostName);
    const playerState = usePlayerStore.getState();

    try {
      const res = await fetch(`${getApiBaseUrl()}/api/sync/room/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hostId: this.clientId,
          hostName: this.clientName,
          initialTrack: compactTrack(playerState.currentTrack),
          isPlaying: playerState.isPlaying,
          queue: playerState.queue.slice(0, 50).map(compactTrack),
          activeQueueIndex: playerState.activeQueueIndex,
        }),
      });

      const data = await res.json();
      if (data.success && data.roomId) {
        this.currentRoomId = data.roomId;
        this.isHost = true;
        this.consecutiveFailures = 0;
        this.startHostBroadcasting();
        return { success: true, roomId: data.roomId };
      }
      return { success: false, error: data.error || 'Failed to create room' };
    } catch (err: any) {
      console.error('[ListenTogether] Create room failed:', err);
      return { success: false, error: err.message || 'Network error' };
    }
  }

  public async joinRoom(roomId: string, listenerName?: string): Promise<{ success: boolean; error?: string; room?: RoomInfo }> {
    if (listenerName) this.setClientName(listenerName);
    const cleanId = roomId.trim().toUpperCase();

    try {
      const res = await fetch(`${getApiBaseUrl()}/api/sync/room/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomId: cleanId,
          clientId: this.clientId,
          clientName: this.clientName,
        }),
      });

      const data = await res.json();
      if (data.success && data.room) {
        this.currentRoomId = cleanId;
        this.isHost = Boolean(data.isHost);
        this.consecutiveFailures = 0;

        if (!this.isHost) {
          this.applyHostStateToPlayer(data.room.state);
          this.startListenerPolling();
        } else {
          this.startHostBroadcasting();
        }

        return { success: true, room: data.room };
      }
      return { success: false, error: data.error || 'Room not found' };
    } catch (err: any) {
      console.error('[ListenTogether] Join room failed:', err);
      return { success: false, error: err.message || 'Network error' };
    }
  }

  public leaveRoom(): void {
    this.stopPolling();
    this.currentRoomId = null;
    this.isHost = false;
    this.consecutiveFailures = 0;
    this.clockOffsetMs = 0;
  }

  public broadcastHostState(force = false): void {
    if (!this.isHost || !this.currentRoomId) return;
    if (this.hostBroadcastThrottle && !force) return;
    if (force && this.hostBroadcastThrottle) {
      clearTimeout(this.hostBroadcastThrottle);
      this.hostBroadcastThrottle = null;
    }

    this.hostBroadcastThrottle = setTimeout(async () => {
      this.hostBroadcastThrottle = null;
      if (!this.isHost || !this.currentRoomId) return;

      const playerState = usePlayerStore.getState();
      try {
        await fetch(`${getApiBaseUrl()}/api/sync/room/${this.currentRoomId}/state`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            hostId: this.clientId,
            currentTrack: compactTrack(playerState.currentTrack),
            currentTime: timeStore.getCurrentTime(),
            isPlaying: playerState.isPlaying,
            queue: playerState.queue.slice(0, 50).map(compactTrack),
            activeQueueIndex: playerState.activeQueueIndex,
          }),
        });
      } catch (err) {
        console.error('[ListenTogether] Host broadcast failed:', err);
      }
    }, force ? 0 : 400);
  }

  private scheduleNextPoll(fn: () => Promise<void>, baseDelayMs: number): void {
    if (!this.currentRoomId) return;
    const hiddenMultiplier = typeof document !== 'undefined' && document.hidden ? 3 : 1;
    const backoffMultiplier = Math.min(8, Math.pow(2, this.consecutiveFailures));
    const delay = baseDelayMs * hiddenMultiplier * backoffMultiplier;
    this.pollTimer = setTimeout(async () => {
      this.pollTimer = null;
      if (!this.currentRoomId) return;
      await fn();
      this.scheduleNextPoll(fn, baseDelayMs);
    }, delay);
  }

  private startHostBroadcasting(): void {
    this.stopPolling();
    const tick = async () => {
      if (!this.currentRoomId || !this.isHost) return;
      const controller = new AbortController();
      this.pollAbortController = controller;
      try {
        const res = await fetch(
          `${getApiBaseUrl()}/api/sync/room/${this.currentRoomId}/poll?clientId=${encodeURIComponent(this.clientId)}`,
          { signal: controller.signal }
        );
        if (res.ok) this.consecutiveFailures = 0;
        else if (res.status === 404) this.leaveRoom();
        else this.consecutiveFailures++;
      } catch {
        if (!controller.signal.aborted) this.consecutiveFailures++;
      } finally {
        if (this.pollAbortController === controller) this.pollAbortController = null;
      }
    };
    this.scheduleNextPoll(tick, 4000);
  }

  private startListenerPolling(): void {
    this.stopPolling();
    const tick = async () => {
      if (!this.currentRoomId || this.isHost) return;
      const controller = new AbortController();
      this.pollAbortController = controller;
      const pollStart = performance.now();
      const clientSendMs = Date.now();
      try {
        const res = await fetch(
          `${getApiBaseUrl()}/api/sync/room/${this.currentRoomId}/poll?clientId=${encodeURIComponent(this.clientId)}`,
          { signal: controller.signal }
        );
        if (!res.ok) {
          if (res.status === 404) this.leaveRoom();
          else this.consecutiveFailures++;
          return;
        }

        const data = await res.json();
        const roundTripMs = performance.now() - pollStart;
        this.consecutiveFailures = 0;
        if (typeof data.serverTime === 'number') {
          const clientMidMs = clientSendMs + roundTripMs / 2;
          this.clockOffsetMs = data.serverTime - clientMidMs;
        }
        if (data.success && data.state) {
          this.applyHostStateToPlayer(data.state, roundTripMs / 2);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          this.consecutiveFailures++;
          console.error('[ListenTogether] Listener poll failed:', err);
        }
      } finally {
        if (this.pollAbortController === controller) this.pollAbortController = null;
      }
    };
    this.scheduleNextPoll(tick, 1200);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.hostBroadcastThrottle) {
      clearTimeout(this.hostBroadcastThrottle);
      this.hostBroadcastThrottle = null;
    }
    if (this.pollAbortController) {
      this.pollAbortController.abort();
      this.pollAbortController = null;
    }
  }

  private applyHostStateToPlayer(state: RoomState, networkLatencyMs = 50): void {
    if (this.isSyncingFromHost) return;
    this.isSyncingFromHost = true;

    try {
      const playerStore = usePlayerStore.getState();
      const currentTrack = playerStore.currentTrack;

      if (state.currentTrack && (!currentTrack || currentTrack.id !== state.currentTrack.id)) {
        playerStore.playTrack(state.currentTrack);
      }

      if (playerStore.isPlaying !== state.isPlaying) {
        playerStore.setPlaying(state.isPlaying);
      }

      const estimatedServerNow = Date.now() + this.clockOffsetMs;
      const timeSinceHostUpdate = Math.max(0, (estimatedServerNow - state.updatedAt + networkLatencyMs) / 1000);
      const targetTime = state.currentTime + (state.isPlaying ? timeSinceHostUpdate : 0);

      const localTime = timeStore.getCurrentTime();
      const drift = Math.abs(localTime - targetTime);

      if (drift > 1.5 && state.currentTrack) {
        audioEngine.seek(Math.max(0, targetTime));
      }
    } finally {
      this.isSyncingFromHost = false;
    }
  }
}

export const listenTogetherService = new ListenTogetherService();
