import { useEffect, useRef } from 'react';

/**
 * ScrollUnfold
 * Continuous 60fps spring-smoothed scroll-linked 3D unfolding wrapper.
 * Drives `--unfold` (0 -> 1) directly from viewport scroll position so
 * sections and cards open smoothly in one fluid motion as the user scrolls.
 */
export default function ScrollUnfold({
  children,
  className = '',
  delay = 0,
  variant = 'section',
}) {
  const ref = useRef(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced) {
      node.style.setProperty('--unfold', '1');
      return undefined;
    }

    let animId;
    let current = 0;
    let initialized = false;
    const staggerShift = Math.min(delay * 0.00055, 0.22);

    const computeTarget = () => {
      const rect = node.getBoundingClientRect();
      const vh = window.innerHeight || 900;
      // Continuous flow window: begins opening at 96% viewport height, fully open by 52%
      const startY = vh * 0.96;
      const endY = vh * (variant === 'card' ? 0.56 : 0.48);
      const raw = (startY - rect.top) / Math.max(120, startY - endY);
      const staggered = (raw - staggerShift) / Math.max(0.35, 1 - staggerShift);
      return Math.max(0, Math.min(1, staggered));
    };

    const tick = () => {
      const target = computeTarget();

      if (!initialized) {
        current = target;
        initialized = true;
      } else {
        // Silky spring damping so scroll ticks flow seamlessly
        current += (target - current) * 0.14;
        if (Math.abs(target - current) < 0.001) {
          current = target;
        }
      }

      // Smooth ease-out curve for luxury deceleration
      const eased = 1 - Math.pow(1 - current, 2.2);
      node.style.setProperty('--unfold', eased.toFixed(4));

      animId = requestAnimationFrame(tick);
    };

    animId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animId);
  }, [delay, variant]);

  const variantClass = variant === 'card' ? 'rb-unfold-card' : 'rb-unfold-section';

  return (
    <div ref={ref} className={`${variantClass} ${className}`.trim()}>
      {children}
    </div>
  );
}
