const crypto = require('crypto');
const net = require('net');
const EventEmitter = require('events');

const DEFAULT_COVER_URL =
  'https://raw.githubusercontent.com/takedaa83/Singularity-Player/master/client/public/icon-512.png';
const BASE_RECONNECT_MS = 15_000;
const MAX_RECONNECT_MS = 300_000;

/**
 * Lightweight, zero-dependency Discord Rich Presence client.
 * Connects directly to Discord's local IPC pipe (`\\.\pipe\discord-ipc-0`)
 * with exponential-backoff reconnection and zero-crash guarantees.
 */
class DiscordRpcClient extends EventEmitter {
  constructor(clientId = '123456789012345678') {
    super();
    this.clientId = clientId;
    this.socket = null;
    this.connected = false;
    this.connecting = false;
    this.destroyed = false;
    this.reconnectTimer = null;
    this.reconnectDelayMs = BASE_RECONNECT_MS;
    this.currentActivity = null;
  }

  connect() {
    if (this.destroyed || this.socket || this.connected || this.connecting) return;
    this.connecting = true;

    // Discord pipes range from discord-ipc-0 to discord-ipc-9
    let pipeIndex = 0;
    const tryNextPipe = () => {
      if (this.destroyed) {
        this.connecting = false;
        return;
      }
      if (pipeIndex > 9) {
        this.connecting = false;
        this.scheduleReconnect();
        return;
      }

      const pipePath =
        process.platform === 'win32'
          ? `\\\\.\\pipe\\discord-ipc-${pipeIndex}`
          : `${process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || '/tmp'}/discord-ipc-${pipeIndex}`;

      const socket = net.createConnection(pipePath);

      socket.on('connect', () => {
        if (this.destroyed) {
          socket.destroy();
          this.connecting = false;
          return;
        }
        this.connecting = false;
        this.socket = socket;
        this.connected = true;
        this.reconnectDelayMs = BASE_RECONNECT_MS;
        this.sendHandshake();
        this.setupSocketListeners();
        console.log(`[DiscordRPC] Connected to Discord via ${pipePath}`);
        if (this.currentActivity) {
          this.setActivity(this.currentActivity);
        }
      });

      socket.on('error', () => {
        socket.destroy();
        if (this.destroyed) {
          this.connecting = false;
          return;
        }
        pipeIndex++;
        tryNextPipe();
      });
    };

    tryNextPipe();
  }

  setupSocketListeners() {
    if (!this.socket) return;

    this.socket.on('close', () => {
      this.cleanup();
      if (!this.destroyed) this.scheduleReconnect();
    });

    this.socket.on('error', () => {
      this.cleanup();
      if (!this.destroyed) this.scheduleReconnect();
    });

    this.socket.on('data', () => {
      // Handle Discord responses silently
    });
  }

  sendHandshake() {
    this.send(0, {
      v: 1,
      client_id: this.clientId,
    });
  }

  send(op, data) {
    if (this.destroyed || !this.socket || !this.connected) return;
    try {
      const payload = JSON.stringify(data);
      const len = Buffer.byteLength(payload);
      const packet = Buffer.alloc(8 + len);
      packet.writeInt32LE(op, 0);
      packet.writeInt32LE(len, 4);
      packet.write(payload, 8, len, 'utf8');
      this.socket.write(packet);
    } catch {
      // Ignore transient socket write errors
    }
  }

  setActivity(activity) {
    this.currentActivity = activity;
    if (this.destroyed || !this.connected) return;

    const now = Date.now();
    const startMs = Math.floor(now - (activity.progress || 0) * 1000);
    const largeImage =
      activity.coverUrl && !String(activity.coverUrl).toLowerCase().endsWith('.svg')
        ? activity.coverUrl
        : DEFAULT_COVER_URL;

    const payload = {
      cmd: 'SET_ACTIVITY',
      args: {
        pid: process.pid,
        activity: {
          details: activity.title || 'Listening to Music',
          state: activity.artist ? `by ${activity.artist}` : 'Singularity Player',
          assets: {
            large_image: largeImage,
            large_text: activity.album || 'Singularity Player Pro',
            small_image: activity.isPlaying ? 'play_icon' : 'pause_icon',
            small_text: activity.isPlaying ? 'Playing' : 'Paused',
          },
          timestamps:
            activity.isPlaying && activity.duration
              ? {
                  start: startMs,
                  end: Math.floor(startMs + (activity.duration || 0) * 1000),
                }
              : undefined,
          instance: false,
        },
      },
      nonce: crypto.randomUUID(),
    };

    this.send(1, payload);
  }

  clearActivity() {
    this.currentActivity = null;
    if (this.destroyed || !this.connected) return;

    this.send(1, {
      cmd: 'SET_ACTIVITY',
      args: {
        pid: process.pid,
        activity: null,
      },
      nonce: crypto.randomUUID(),
    });
  }

  scheduleReconnect() {
    if (this.destroyed || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, MAX_RECONNECT_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    if (typeof this.reconnectTimer.unref === 'function') {
      this.reconnectTimer.unref();
    }
  }

  cleanup() {
    this.connected = false;
    this.connecting = false;
    if (this.socket) {
      try {
        this.socket.removeAllListeners();
        this.socket.destroy();
      } catch {}
      this.socket = null;
    }
  }

  destroy() {
    this.destroyed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanup();
  }
}

module.exports = { DiscordRpcClient };
