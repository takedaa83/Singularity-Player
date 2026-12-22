import type { StateStorage } from 'zustand/middleware';

/**
 * Wraps localStorage with a trailing debounce so rapid slider drags / volume changes
 * do not synchronously block the main thread on every tick. Flushes on pagehide.
 */
export function createDebouncedStorage(delayMs = 250): StateStorage {
  const pending = new Map<string, string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const flushKey = (name: string) => {
    const timer = timers.get(name);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(name);
    }
    const val = pending.get(name);
    if (val !== undefined) {
      pending.delete(name);
      try {
        localStorage.setItem(name, val);
      } catch {}
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => {
      for (const key of Array.from(pending.keys())) {
        flushKey(key);
      }
    });
  }

  return {
    getItem: (name: string) => {
      if (pending.has(name)) return pending.get(name)!;
      try {
        return localStorage.getItem(name);
      } catch {
        return null;
      }
    },
    setItem: (name: string, value: string) => {
      pending.set(name, value);
      const existing = timers.get(name);
      if (existing !== undefined) clearTimeout(existing);
      const timer = setTimeout(() => flushKey(name), delayMs);
      timers.set(name, timer);
    },
    removeItem: (name: string) => {
      const existing = timers.get(name);
      if (existing !== undefined) {
        clearTimeout(existing);
        timers.delete(name);
      }
      pending.delete(name);
      try {
        localStorage.removeItem(name);
      } catch {}
    },
  };
}
