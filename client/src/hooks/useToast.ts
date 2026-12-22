import { create } from 'zustand';

export interface ToastMessage {
  id: string;
  message: string;
  type: 'success' | 'error' | 'info';
  duration?: number;
}

interface ToastStore {
  toasts: ToastMessage[];
  addToast: (message: string, type?: 'success' | 'error' | 'info', duration?: number) => void;
  removeToast: (id: string) => void;
}

const dismissTimers = new Map<string, ReturnType<typeof setTimeout>>();

export const useToastStore = create<ToastStore>((set) => ({
  toasts: [],
  addToast: (message, type = 'success', duration = 3000) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    set((state) => {
      const kept = state.toasts.slice(-4);
      const evictedCount = state.toasts.length - kept.length;
      for (let i = 0; i < evictedCount; i++) {
        const evictedId = state.toasts[i].id;
        const timer = dismissTimers.get(evictedId);
        if (timer) {
          clearTimeout(timer);
          dismissTimers.delete(evictedId);
        }
      }
      return {
        toasts: [...kept, { id, message, type, duration }],
      };
    });
    // Auto-remove with tracked timer
    const timer = setTimeout(() => {
      dismissTimers.delete(id);
      set((state) => ({
        toasts: state.toasts.filter((t) => t.id !== id),
      }));
    }, duration);
    dismissTimers.set(id, timer);
  },
  removeToast: (id) => {
    const timer = dismissTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      dismissTimers.delete(id);
    }
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    }));
  },
}));

export const useToast = () => {
  const addToast = useToastStore((s) => s.addToast);
  return { toast: addToast };
};
