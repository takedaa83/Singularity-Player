/**
 * Singularity Live Diagnostic Logger Service
 * Captures, formats, categorizes, and streams application logs and telemetry in real time.
 */

export type LogLevel = 'info' | 'warn' | 'error' | 'success' | 'debug';
export type LogCategory = 'all' | 'system' | 'audio' | 'network' | 'server' | 'desktop' | 'database';

export interface LogEntry {
  id: string;
  timestamp: number;
  level: LogLevel;
  category: LogCategory;
  tag: string;
  message: string;
  data?: any;
}

type LogListener = (logs: LogEntry[]) => void;

class LoggerService {
  private readonly maxLogs = 1000;
  private buffer: (LogEntry | undefined)[] = new Array(1000);
  private writeIndex = 0;
  private count = 0;
  private listeners = new Set<LogListener>();
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  private originalConsole = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    info: console.info,
    debug: console.debug,
  };
  private isHooked = false;

  constructor() {
    this.initConsoleHook();
    this.addSystemLog('system', 'info', '[Singularity] Diagnostic Logger initialized.');
  }

  private detectCategory(tagOrMsg: string): LogCategory {
    const lower = tagOrMsg.toLowerCase();
    if (lower.includes('audio') || lower.includes('singularityengine') || lower.includes('dsp') || lower.includes('equalizer')) {
      return 'audio';
    }
    if (lower.includes('api') || lower.includes('stream') || lower.includes('network') || lower.includes('youtube') || lower.includes('deezer') || lower.includes('itunes') || lower.includes('innertube')) {
      return 'network';
    }
    if (lower.includes('server') || lower.includes('keep-alive') || lower.includes('express')) {
      return 'server';
    }
    if (lower.includes('electron') || lower.includes('discord') || lower.includes('tray') || lower.includes('desktop') || lower.includes('obs')) {
      return 'desktop';
    }
    if (lower.includes('db') || lower.includes('indexeddb') || lower.includes('database') || lower.includes('librarydb') || lower.includes('cache')) {
      return 'database';
    }
    return 'system';
  }

  private formatArgument(arg: any): string {
    if (arg === null) return 'null';
    if (arg === undefined) return 'undefined';
    if (arg instanceof Error) {
      return `${arg.name}: ${arg.message}${arg.stack ? `\n${arg.stack}` : ''}`;
    }
    if (typeof arg === 'string') return arg;
    if (typeof arg === 'number' || typeof arg === 'boolean') return String(arg);
    if (typeof arg === 'object') {
      try {
        const str = JSON.stringify(arg, (_k, v) => {
          if (v instanceof Error) {
            return { name: v.name, message: v.message };
          }
          return v;
        });
        if (!str || str === '{}') return Object.prototype.toString.call(arg);
        return str.length > 500 ? `${str.slice(0, 500)}…` : str;
      } catch {
        return Object.prototype.toString.call(arg);
      }
    }
    return String(arg);
  }

  public initConsoleHook() {
    if (this.isHooked || typeof window === 'undefined') return;
    this.isHooked = true;

    const capture = (level: LogLevel, originalFn: Function, args: any[]) => {
      originalFn.apply(console, args);

      try {
        const firstArg = args[0];
        let tag = 'APP';
        if (typeof firstArg === 'string') {
          const match = firstArg.match(/^\[(.*?)\]/);
          if (match) tag = match[1];
        }
        const message = args.map((a) => this.formatArgument(a)).join(' ');
        const category = this.detectCategory(`${tag} ${message}`);

        // Do not retain raw object references (prevents GC pinning)
        this.pushLog({
          id: Math.random().toString(36).substring(2, 9) + Date.now().toString(36),
          timestamp: Date.now(),
          level,
          category,
          tag,
          message,
        });
      } catch {
        // Fallback silently if formatting fails
      }
    };

    console.log = (...args) => capture('info', this.originalConsole.log, args);
    console.info = (...args) => capture('info', this.originalConsole.info, args);
    console.warn = (...args) => capture('warn', this.originalConsole.warn, args);
    console.error = (...args) => capture('error', this.originalConsole.error, args);
    console.debug = (...args) => capture('debug', this.originalConsole.debug, args);
  }

  public unhook() {
    if (!this.isHooked) return;
    this.isHooked = false;
    console.log = this.originalConsole.log;
    console.info = this.originalConsole.info;
    console.warn = this.originalConsole.warn;
    console.error = this.originalConsole.error;
    console.debug = this.originalConsole.debug;
  }

  private pushLog(entry: LogEntry) {
    this.buffer[this.writeIndex] = entry;
    this.writeIndex = (this.writeIndex + 1) % this.maxLogs;
    if (this.count < this.maxLogs) this.count++;
    this.scheduleNotify();
  }

  public addSystemLog(category: LogCategory, level: LogLevel, message: string, data?: any) {
    this.pushLog({
      id: Math.random().toString(36).substring(2, 9) + Date.now().toString(36),
      timestamp: Date.now(),
      level,
      category,
      tag: 'SYSTEM',
      message,
      data: data !== undefined ? this.formatArgument(data) : undefined,
    });
  }

  public getLogs(): LogEntry[] {
    if (this.count === 0) return [];
    const result: LogEntry[] = new Array(this.count);
    const start = this.count < this.maxLogs ? 0 : this.writeIndex;
    for (let i = 0; i < this.count; i++) {
      result[i] = this.buffer[(start + i) % this.maxLogs] as LogEntry;
    }
    return result;
  }

  public clear() {
    this.buffer = new Array(this.maxLogs);
    this.writeIndex = 0;
    this.count = 0;
    this.scheduleNotify();
  }

  public subscribe(listener: LogListener): () => void {
    this.listeners.add(listener);
    listener(this.getLogs());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private scheduleNotify() {
    if (this.listeners.size === 0 || this.notifyTimer !== null) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.notify();
    }, 100);
  }

  private notify() {
    if (this.listeners.size === 0) return;
    const copy = this.getLogs();
    for (const listener of this.listeners) {
      try {
        listener(copy);
      } catch (err) {
        this.originalConsole.error('[LoggerService] Listener error:', err);
      }
    }
  }
}

export const loggerService = new LoggerService();
