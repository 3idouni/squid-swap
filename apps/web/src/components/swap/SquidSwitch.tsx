"use client";

import { useEffect, useRef } from "react";

/// The button between the two tokens: a squid with one tentacle up and one
/// down. Each click swings them to the other side, from the root to the tip.

const JOINTS = 22;
const LENGTH = 29;
const ROOT = { x: 18, y: 25 };
const CENTER = 24;

/// How far each joint has turned: 0 points sideways, 1 fully up or down. The
/// arm leaves the body sideways, stands up, then the tip leans back in.
const BEND = Array.from({ length: JOINTS }, (_, i) => {
  const s = i / (JOINTS - 1);
  return 1.1 * Math.min(1, s / 0.5) - 0.3 * Math.max(0, (s - 0.62) / 0.38);
});
/// Half width along the arm: tapered, then the leaf-shaped club of a squid.
const WIDTH = Array.from({ length: JOINTS + 1 }, (_, i) => {
  const s = i / JOINTS;
  if (s < 0.64) return 3.3 - 1.4 * (s / 0.64);
  if (s < 0.76) return 1.9 + 2.3 * ((s - 0.64) / 0.12);
  return 4.2 * Math.sqrt(Math.max(0, 1 - (s - 0.76) / 0.24));
});

/// The left arm: its closed outline, and the middle line that carries the
/// suckers. `pose[i]` runs from 1 (up) to -1 (down); the right arm is the same
/// shape turned half way round the body.
function arm(pose: number[]): { outline: string; middle: string } {
  let { x, y } = ROOT;
  const left: string[] = [];
  const right: string[] = [];
  const mid: string[] = [];
  const at = (px: number, py: number) => `${px.toFixed(2)} ${py.toFixed(2)}`;
  for (let i = 0; i <= JOINTS; i++) {
    const j = Math.min(i, JOINTS - 1);
    // 180° is straight out to the left; the pose bends it up or down from there.
    const a = Math.PI + pose[j] * BEND[j] * (Math.PI / 2);
    const nx = -Math.sin(a) * WIDTH[i];
    const ny = Math.cos(a) * WIDTH[i];
    left.push(at(x + nx, y + ny));
    right.push(at(x - nx, y - ny));
    if (i > 5 && i < JOINTS - 1) mid.push(at(x, y));
    // Shorter while it sweeps past the side, so it stays close to the button.
    const step = (LENGTH / JOINTS) * (0.62 + 0.38 * Math.min(1, Math.abs(pose[j])));
    x += Math.cos(a) * step;
    y += Math.sin(a) * step;
  }
  return { outline: `M${left.join("L")}L${right.reverse().join("L")}Z`, middle: `M${mid.join("L")}` };
}

const UP = Array<number>(JOINTS).fill(1);
const START = arm(UP);

export function SquidSwitch({ onClick, label }: { onClick: () => void; label: string }) {
  const svg = useRef<SVGSVGElement>(null);
  const target = useRef(1);
  const pose = useRef([...UP]);
  const speed = useRef(Array<number>(JOINTS).fill(0));
  const frame = useRef(0);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function draw() {
    const { outline, middle } = arm(pose.current);
    svg.current?.querySelectorAll(".squid-arm").forEach((p) => p.setAttribute("d", outline));
    svg.current?.querySelectorAll(".squid-suckers").forEach((p) => p.setAttribute("d", middle));
    const lean = pose.current[2];
    svg.current?.querySelector(".squid-head")?.setAttribute("transform", `rotate(${(lean * 7).toFixed(2)} ${CENTER} ${CENTER})`);
    svg.current?.querySelector(".squid-pupils")?.setAttribute("transform", `translate(0 ${(-lean * 0.9).toFixed(2)})`);
  }

  function swing() {
    target.current *= -1;
    cancelAnimationFrame(frame.current);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      pose.current.fill(target.current);
      speed.current.fill(0);
      return draw();
    }
    let last = performance.now();
    const tick = (now: number) => {
      // Small fixed steps keep the springs stable at any frame rate.
      const steps = Math.min(12, Math.max(1, Math.round((now - last) / 4)));
      last = now;
      const p = pose.current;
      const v = speed.current;
      for (let n = 0; n < steps; n++) {
        for (let i = 0; i < JOINTS; i++) {
          // The root springs to the new side; every joint follows the one before.
          const goal = i === 0 ? target.current : p[i - 1];
          const [stiff, damp] = i === 0 ? [260, 24] : [5200, 95];
          v[i] += (stiff * (goal - p[i]) - damp * v[i]) * 0.004;
          p[i] += v[i] * 0.004;
        }
      }
      if (p.some((x, i) => Math.abs(x - target.current) > 0.002 || Math.abs(v[i]) > 0.02)) {
        frame.current = requestAnimationFrame(tick);
      } else {
        p.fill(target.current);
        v.fill(0);
      }
      draw();
    };
    frame.current = requestAnimationFrame(tick);
  }

  return (
    <button
      type="button"
      className="flip"
      aria-label={label}
      onClick={() => {
        swing();
        onClick();
      }}
    >
      <svg ref={svg} viewBox="0 0 48 48" aria-hidden>
        {[0, 180].map((turn) => (
          <g key={turn} transform={`rotate(${turn} ${CENTER} ${CENTER})`} strokeLinejoin="round" strokeLinecap="round">
            <path className="squid-arm" d={START.outline} fill="#C93A58" stroke="#171719" strokeWidth="1.5" />
            <path className="squid-suckers" d={START.middle} fill="none" stroke="#F5F2C8" strokeWidth="1.5" strokeDasharray="0.1 3.1" />
          </g>
        ))}
        <g className="squid-head" transform={`rotate(7 ${CENTER} ${CENTER})`}>
          <path d="M24 5.6C20 7.6 14.6 10.6 11.8 15.8c1.9 1.8 3.9 3 6.2 3.8h12c2.3-.8 4.3-2 6.2-3.8C33.4 10.6 28 7.6 24 5.6Z" fill="#C93A58" stroke="#171719" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M24 9.5C18.6 13 15.4 18.4 15.4 25.2c0 6.2 3.4 10 8.6 10s8.6-3.8 8.6-10c0-6.8-3.2-12.2-8.6-15.7Z" fill="#EF383D" stroke="#171719" strokeWidth="1.8" strokeLinejoin="round" />
          <path d="M19.2 18.5c.7-1.9 1.7-3.4 3-4.7" fill="none" stroke="#F5F2C8" strokeWidth="1.5" strokeLinecap="round" opacity="0.7" />
          <g fill="#F5F2C8" stroke="#171719" strokeWidth="1.2">
            <ellipse cx="20.4" cy="25" rx="2.9" ry="3.3" />
            <ellipse cx="27.6" cy="25" rx="2.9" ry="3.3" />
          </g>
          <g className="squid-pupils" fill="#171719" transform="translate(0 -0.9)">
            <circle cx="20.7" cy="25.2" r="1.4" />
            <circle cx="27.3" cy="25.2" r="1.4" />
          </g>
          <path d="M22.3 30.7c1.1.8 2.3.8 3.4 0" fill="none" stroke="#171719" strokeWidth="1.3" strokeLinecap="round" />
        </g>
      </svg>
    </button>
  );
}
