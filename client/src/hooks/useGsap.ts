import { useEffect, useRef } from 'react';
import { gsap } from 'gsap';

const MAX_STAGGER_ITEMS = 16;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Staggered fade-in for the first visible items matching a selector (capped to avoid long stagger queues on large lists).
 */
export const useGsapFadeIn = (
  selector: string,
  triggerDependency: any,
  staggerDelay: number = 0.03
) => {
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const ctx = gsap.context(() => {
      const all = document.querySelectorAll(selector);
      if (all.length === 0) return;
      const elements = Array.from(all).slice(0, MAX_STAGGER_ITEMS);

      gsap.fromTo(
        elements,
        { opacity: 0, y: 12 },
        {
          opacity: 1,
          y: 0,
          duration: 0.35,
          stagger: staggerDelay,
          ease: 'power3.out',
          clearProps: 'transform,opacity',
        }
      );
    });

    return () => ctx.revert();
  }, [triggerDependency, selector, staggerDelay]);
};

/**
 * Lightweight hover lift that clears GPU promotion on mouseleave (avoids pinning hundreds of compositor layers).
 */
export const useGsapHover = <T extends HTMLElement = HTMLDivElement>(
  scale: number = 1.02,
  yOffset: number = -2
) => {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || prefersReducedMotion()) return;

    const onMouseEnter = () => {
      gsap.to(el, {
        scale,
        y: yOffset,
        duration: 0.22,
        ease: 'power3.out',
        overwrite: 'auto',
      });
    };

    const onMouseLeave = () => {
      gsap.to(el, {
        scale: 1,
        y: 0,
        duration: 0.2,
        ease: 'power2.out',
        clearProps: 'transform',
        overwrite: 'auto',
      });
    };

    el.addEventListener('mouseenter', onMouseEnter);
    el.addEventListener('mouseleave', onMouseLeave);

    return () => {
      el.removeEventListener('mouseenter', onMouseEnter);
      el.removeEventListener('mouseleave', onMouseLeave);
      gsap.killTweensOf(el);
    };
  }, [scale, yOffset]);

  return ref;
};
