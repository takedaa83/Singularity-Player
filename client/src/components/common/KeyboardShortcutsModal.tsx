import React, { useEffect } from 'react';
import { motion } from 'framer-motion';
import { X, Keyboard } from 'lucide-react';

interface KeyboardShortcutsModalProps {
  onClose: () => void;
}

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent);
const modKey = isMac ? '⌘' : 'Ctrl';

const SHORTCUT_GROUPS = [
  {
    title: 'Playback',
    items: [
      { keys: ['Space'], desc: 'Play / Pause' },
      { keys: ['←', '→'], desc: 'Seek ±5 seconds' },
      { keys: ['Shift', '←/→'], desc: 'Seek ±10 seconds' },
      { keys: ['Home', 'End'], desc: 'Jump to start / end' },
      { keys: ['N'], desc: 'Next track' },
      { keys: ['P'], desc: 'Previous track' },
      { keys: ['S'], desc: 'Toggle shuffle' },
      { keys: ['R'], desc: 'Cycle repeat mode' },
    ],
  },
  {
    title: 'Audio & Interface',
    items: [
      { keys: ['↑', '↓'], desc: 'Volume ±5%' },
      { keys: ['M'], desc: 'Toggle mute' },
      { keys: ['L'], desc: 'Toggle lyrics panel' },
      { keys: ['Q'], desc: 'Toggle queue drawer' },
      { keys: ['E'], desc: 'Toggle equalizer' },
      { keys: ['F'], desc: 'Favorite current track' },
      { keys: [`${modKey}+K`], desc: 'Open Command Palette' },
      { keys: ['?'], desc: 'Show this shortcut guide' },
    ],
  },
];

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = ({ onClose }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={onClose}
      className="fixed inset-0 z-[90] bg-black/75 backdrop-blur-md flex items-center justify-center p-4"
    >
      <motion.div
        initial={{ scale: 0.96, opacity: 0, y: 10 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.96, opacity: 0, y: 10 }}
        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-2xl bg-[var(--bg-secondary)] border border-[var(--border-primary)] shadow-2xl p-6 text-[var(--text-primary)]"
      >
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-2.5">
            <Keyboard className="w-5 h-5 text-[var(--primary)]" />
            <h2 className="text-base font-semibold tracking-tight">Keyboard Shortcuts</h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            className="p-1.5 rounded-lg hover:bg-white/10 text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid sm:grid-cols-2 gap-6">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title}>
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-tertiary)] mb-3">
                {group.title}
              </h3>
              <div className="space-y-2">
                {group.items.map((item) => (
                  <div key={item.desc} className="flex items-center justify-between text-xs gap-3">
                    <span className="text-[var(--text-secondary)]">{item.desc}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      {item.keys.map((k) => (
                        <kbd
                          key={k}
                          className="px-2 py-0.5 rounded-md bg-[var(--bg-tertiary)] border border-[var(--border-primary)] font-mono text-[10px] text-[var(--text-primary)]"
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </motion.div>
    </motion.div>
  );
};
