import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Home, Search, Library, Download, Settings } from 'lucide-react';

const NAV_ITEMS = [
  { label: 'Home', path: '/', icon: Home },
  { label: 'Search', path: '/search', icon: Search },
  { label: 'Library', path: '/library', icon: Library },
  { label: 'Downloads', path: '/downloads', icon: Download },
  { label: 'Settings', path: '/settings', icon: Settings },
];

export const MobileNav: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);

  useEffect(() => {
    const viewport = window.visualViewport;
    let rafId: number | null = null;
    const updateKeyboardState = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (viewport) {
          const keyboardHeight = window.innerHeight - viewport.height;
          setIsKeyboardOpen(keyboardHeight > 150);
        } else {
          setIsKeyboardOpen(window.innerHeight < 500);
        }
      });
    };

    viewport?.addEventListener('resize', updateKeyboardState);
    viewport?.addEventListener('scroll', updateKeyboardState);
    window.addEventListener('resize', updateKeyboardState);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      viewport?.removeEventListener('resize', updateKeyboardState);
      viewport?.removeEventListener('scroll', updateKeyboardState);
      window.removeEventListener('resize', updateKeyboardState);
    };
  }, []);

  if (isKeyboardOpen) return null;

  const triggerHaptic = () => {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try { navigator.vibrate(8); } catch {}
    }
  };

  return (
    <nav className="block md:hidden fixed bottom-1.5 left-2.5 right-2.5 z-40 pb-[max(0.25rem,env(safe-area-inset-bottom))]">
      <div className="flex items-center justify-around h-16 px-1 rounded-2xl border border-[var(--border-primary)] shadow-[0_12px_40px_rgba(0,0,0,0.4)] backdrop-blur-md bg-[var(--surface-glass-strong)]">
        {NAV_ITEMS.map((item) => {
          const isActive = location.pathname === item.path;
          const Icon = item.icon;
          return (
            <button
              key={item.path}
              onClick={() => {
                triggerHaptic();
                navigate(item.path);
              }}
              aria-label={`Navigate to ${item.label}`}
              className={`relative flex flex-col items-center justify-center gap-0.5 flex-1 h-full py-1 active:scale-95 transition-all duration-200 ${
                isActive ? 'text-primary font-bold' : 'text-neutral-400 hover:text-neutral-200'
              }`}
            >
              {isActive && (
                <motion.div
                  layoutId="activeTabGlow"
                  className="absolute inset-x-1 inset-y-0.5 bg-primary/15 rounded-xl border border-primary/30 shadow-[0_0_12px_var(--primary)]"
                  transition={{ duration: 0.38, ease: [0.16, 1, 0.3, 1] }}
                />
              )}
              <Icon className={`w-5 h-5 relative z-10 transition-transform ${isActive ? 'scale-110 text-primary' : ''}`} />
              <span className="text-[10px] mt-0.5 tracking-tight relative z-10 font-semibold select-none">
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};

export default MobileNav;
