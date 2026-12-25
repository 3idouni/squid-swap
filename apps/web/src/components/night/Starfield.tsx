"use client";

import { useEffect, useRef } from "react";

/// The night sky behind every page except Home (whose storm hides it, like the
/// old ocean): a faint lavender glow and slowly twinkling stars on near-black.
/// One still frame under prefers-reduced-motion.
export function Starfield() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let seed = 11;
    const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    type Star = { x: number; y: number; r: number; a: number; tw: number; ph: number };
    let stars: Star[] = [];
    let w = 0;
    let h = 0;
    let dpr = 1;
    const build = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      seed = 11;
      const n = Math.round((w * h) / 5200);
      stars = Array.from({ length: n }, () => {
        const big = rand() < 0.06;
        return { x: rand() * w, y: rand() * h, r: big ? 0.9 + rand() * 0.8 : 0.35 + rand() * 0.55, a: 0.25 + rand() * 0.65, tw: 0.4 + rand() * 1.6, ph: rand() * 6.3 };
      });
    };
    const draw = (t: number) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      for (const s of stars) {
        const k = 0.55 + 0.45 * Math.sin(t * s.tw + s.ph);
        ctx.fillStyle = `rgba(236, 232, 255, ${s.a * k})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    build();
    let raf = 0;
    let last = 0;
    const start = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (document.hidden || now - last < 50) return; // ~20 fps is plenty for twinkling
      last = now;
      draw((now - start) / 1000);
    };
    const onResize = () => {
      build();
      if (reduce) draw(0);
    };
    window.addEventListener("resize", onResize);
    if (reduce) draw(0);
    else raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return (
    <div className="ocean night-sky" aria-hidden>
      <canvas ref={ref} />
    </div>
  );
}
