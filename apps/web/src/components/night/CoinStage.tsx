"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { CoinHandle } from "./coin-scene";

/// The $TRIDENT coin at the top of every page except Home (which keeps its
/// storm): full size on /trident, compact elsewhere so the tools stay in view.
/// It lives in the layout, so the coin keeps turning across page changes and
/// grows or shrinks smoothly when you open or leave the Trident page.
export function CoinStage() {
  const path = usePathname();
  if (path === "/") return null;
  return <Stage full={path === "/trident"} />;
}

function Stage({ full }: { full: boolean }) {
  const rings = useRef<HTMLCanvasElement>(null);
  const coin = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);

  // The 3D coin, loaded after the page so the tools come first.
  useEffect(() => {
    let handle: CoinHandle | undefined;
    let gone = false;
    const host = coin.current;
    if (!host || !webglOk()) return;
    import("./coin-scene").then((m) => {
      if (gone) return;
      handle = m.mountCoin(host, () => setReady(true));
    });
    return () => {
      gone = true;
      handle?.dispose();
    };
  }, []);

  // Orbit rings: dashed circles turning at their own speeds, specks riding them.
  useEffect(() => {
    const canvas = rings.current;
    const host = coin.current;
    if (!canvas || !host) return;
    return drawRings(canvas, host);
  }, []);

  return (
    <div className={`coin-stage${full ? " full" : ""}${ready ? " ready" : ""}`} aria-hidden>
      <canvas ref={rings} className="coin-rings" />
      <div ref={coin} className="coin-wrap">
        <div className="coin-fallback">
          <svg viewBox="0 0 24 24">
            <path d="M12 21V7M12 3.5l-1.7 3.3h3.4ZM6 5v3a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4V5M6 5 5 7M6 5l1 2M18 5l-1 2M18 5l1 2" />
          </svg>
        </div>
      </div>
    </div>
  );
}

function webglOk() {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

type Ring = { r: number; dash: number[]; speed: number; alpha: number; lavender: boolean; ticks: boolean; width: number };
type Speck = { ring: number; a: number; speed: number; size: number; alpha: number };

function drawRings(canvas: HTMLCanvasElement, coinHost: HTMLElement) {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ctx = canvas.getContext("2d")!;
  // Radii in coin radii; fixed values so every visit looks the same.
  const RINGS: Ring[] = [
    { r: 1.32, dash: [2, 5], speed: 0.05, alpha: 0.61, lavender: false, ticks: false, width: 1 },
    { r: 1.55, dash: [10, 7], speed: -0.03, alpha: 0.42, lavender: true, ticks: false, width: 1.2 },
    { r: 1.82, dash: [1, 9], speed: 0.02, alpha: 0.85, lavender: false, ticks: true, width: 1 },
    { r: 2.1, dash: [26, 12], speed: -0.018, alpha: 0.30, lavender: false, ticks: false, width: 1 },
    { r: 2.45, dash: [3, 6], speed: 0.012, alpha: 0.42, lavender: true, ticks: false, width: 1 },
    { r: 2.85, dash: [40, 18], speed: -0.009, alpha: 0.23, lavender: false, ticks: false, width: 1 },
    { r: 3.3, dash: [2, 10], speed: 0.007, alpha: 0.38, lavender: false, ticks: true, width: 1 },
    { r: 3.85, dash: [60, 30], speed: -0.005, alpha: 0.17, lavender: true, ticks: false, width: 1 },
  ];
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const SPECKS: Speck[] = Array.from({ length: 70 }, () => ({
    ring: Math.floor(rand() * RINGS.length),
    a: rand() * Math.PI * 2,
    speed: (rand() - 0.5) * 0.25,
    size: 0.6 + rand() * 1.4,
    alpha: 0.35 + rand() * 0.6,
  }));

  let w = 0;
  let h = 0;
  let dpr = 1;
  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  let visible = true;
  const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
  io.observe(canvas);

  const start = performance.now();
  let raf = 0;
  const draw = (t: number) => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const R = coinHost.clientWidth / 2 / 1.45; // the coin's radius on screen
    const cx = w / 2;
    const cy = h / 2; // the rings canvas is centred on the coin
    // A gentle perspective tilt, like orbits seen slightly from above.
    const squash = 0.9 + Math.sin(t * 0.12) * 0.05;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, squash);
    for (const ring of RINGS) {
      const r = ring.r * R;
      ctx.save();
      ctx.rotate(t * ring.speed * Math.PI * 2);
      ctx.setLineDash(ring.dash);
      ctx.lineWidth = ring.width;
      ctx.strokeStyle = ring.lavender ? `rgba(185, 164, 255, ${ring.alpha})` : `rgba(235, 232, 245, ${ring.alpha})`;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();
      if (ring.ticks) {
        ctx.setLineDash([]);
        ctx.strokeStyle = `rgba(235, 232, 245, ${ring.alpha * 0.55})`;
        for (let i = 0; i < 120; i++) {
          const a = (i / 120) * Math.PI * 2;
          const len = i % 10 === 0 ? 7 : 3;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
          ctx.lineTo(Math.cos(a) * (r + len), Math.sin(a) * (r + len));
          ctx.stroke();
        }
      }
      ctx.restore();
    }
    for (const s of SPECKS) {
      const ring = RINGS[s.ring];
      const a = s.a + t * (ring.speed * 2 + s.speed) * 0.6;
      const r = ring.r * R;
      const twinkle = 0.6 + 0.4 * Math.sin(t * 1.7 + s.a * 9);
      ctx.fillStyle = `rgba(245, 243, 255, ${s.alpha * twinkle})`;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * r, Math.sin(a) * r, s.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    if (!visible || document.hidden) return;
    draw((now - start) / 1000);
  };
  if (reduce) {
    draw(4);
    const redraw = () => draw(4);
    ro.disconnect();
    const ro2 = new ResizeObserver(() => {
      resize();
      redraw();
    });
    ro2.observe(canvas);
    return () => {
      ro2.disconnect();
      io.disconnect();
    };
  }
  raf = requestAnimationFrame(frame);
  return () => {
    cancelAnimationFrame(raf);
    ro.disconnect();
    io.disconnect();
  };
}
