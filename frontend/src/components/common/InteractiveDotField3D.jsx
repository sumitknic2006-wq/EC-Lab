import { useEffect, useRef } from 'react';

/**
 * InteractiveDotField3D
 * Renders a continuous 3D-projected halftone dot matrix canvas that:
 * 1. Continuously transforms via multi-layered 3D sine/cosine traveling waves.
 * 2. Reacts in real time to cursor proximity with 3D Z-axis elevation,
 *    radial swirl displacement, perspective scaling, and violet-to-cyan luminance.
 */
export default function InteractiveDotField3D({ mousePosRef }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    let animId;
    let width = 0;
    let height = 0;
    let dpr = 1;
    let smoothMouse = { x: -9999, y: -9999, active: 0 };

    const SPACING = 16;
    const FOCAL_LENGTH = 420;
    const INFLUENCE_RADIUS = 185;

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = rect.width;
      height = rect.height;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    window.addEventListener('resize', resize);

    const render = (now) => {
      const t = now * 0.001;
      ctx.clearRect(0, 0, width, height);

      // Smoothly interpolate cursor position for silky 3D inertia
      const target = mousePosRef?.current;
      if (target && target.inside) {
        if (smoothMouse.x < -1000) {
          smoothMouse.x = target.x;
          smoothMouse.y = target.y;
        } else {
          smoothMouse.x += (target.x - smoothMouse.x) * 0.14;
          smoothMouse.y += (target.y - smoothMouse.y) * 0.14;
        }
        smoothMouse.active += (1 - smoothMouse.active) * 0.12;
      } else {
        smoothMouse.active += (0 - smoothMouse.active) * 0.06;
      }

      const cols = Math.ceil(width / SPACING) + 2;
      const rows = Math.ceil(height / SPACING) + 2;
      const centerX = width * 0.5;
      const centerY = height * 0.42;

      for (let row = 0; row < rows; row++) {
        const baseY = row * SPACING;
        for (let col = 0; col < cols; col++) {
          const baseX = col * SPACING;

          // Keep left hero headline crisp while letting dots bloom strongly across right & cursor
          const xNorm = width > 0 ? baseX / width : 0;
          const yNorm = height > 0 ? baseY / height : 0;
          const ambientMask = Math.max(
            0.08,
            Math.min(1, (xNorm - 0.12) * 1.35) * (1 - Math.abs(yNorm - 0.48) * 0.95)
          );

          // Continuous multi-wave 3D harmonic morphing ("bunde bunde lagatar transform")
          const waveA = Math.sin(col * 0.24 + t * 1.55) * Math.cos(row * 0.22 - t * 1.15);
          const waveB = Math.sin((col + row) * 0.16 - t * 1.9);
          let z = (waveA * 18 + waveB * 12);
          let ox = Math.cos(row * 0.2 + t * 1.3) * 1.6;
          let oy = Math.sin(col * 0.2 + t * 1.3) * 1.6;

          // Cursor-reactive 3D elevation, vortex twist & scale bloom
          let cursorStrength = 0;
          if (smoothMouse.active > 0.01) {
            const dx = baseX - smoothMouse.x;
            const dy = baseY - smoothMouse.y;
            const dist = Math.hypot(dx, dy);

            if (dist < INFLUENCE_RADIUS) {
              const norm = 1 - dist / INFLUENCE_RADIUS;
              cursorStrength = norm * norm * smoothMouse.active;
              const angle = Math.atan2(dy, dx);

              // Lift dramatically in 3D Z + subtle radial swirl push
              z += cursorStrength * 115;
              const push = cursorStrength * 14;
              const swirl = cursorStrength * 0.45;
              ox += Math.cos(angle + swirl) * push;
              oy += Math.sin(angle + swirl) * push;
            }
          }

          // True 3D perspective projection
          const persp = FOCAL_LENGTH / Math.max(120, FOCAL_LENGTH - z);
          const px = centerX + (baseX + ox - centerX) * persp;
          const py = centerY + (baseY + oy - centerY) * persp;

          const baseRadius = 1.65 + (waveA + 1) * 0.48;
          const radius = baseRadius * persp * (1 + cursorStrength * 1.55);

          // Dynamic alpha & violet -> electric purple -> cyan glow on transform
          const visibility = Math.min(1, ambientMask + cursorStrength * 0.92);
          const alpha = Math.min(0.95, visibility * (0.28 + (waveB + 1) * 0.14 + cursorStrength * 0.68));

          if (alpha <= 0.025) continue;

          if (cursorStrength > 0.12) {
            const r = Math.round(124 - cursorStrength * 45);
            const g = Math.round(58 + cursorStrength * 115);
            const b = Math.round(237 + cursorStrength * 15);
            ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
          } else {
            const shift = (waveA + 1) * 0.5;
            const r = Math.round(124 + shift * 35);
            const g = Math.round(58 + shift * 40);
            const b = 237;
            ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
          }

          ctx.beginPath();
          ctx.arc(px, py, Math.max(0.7, radius), 0, Math.PI * 2);
          ctx.fill();
        }
      }

      animId = requestAnimationFrame(render);
    };

    animId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', resize);
    };
  }, [mousePosRef]);

  return (
    <canvas
      ref={canvasRef}
      className="rb-dot-canvas-3d"
      aria-hidden="true"
    />
  );
}
