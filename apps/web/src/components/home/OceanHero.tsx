"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { STOCKS } from "@/lib/stocks";
import { STORM_MARKETS } from "@/lib/nado";
import { onStrike } from "@/lib/strike";
import { useDayChange, usePrices } from "@/components/storms/useStorms";
import { TokenSwap } from "@/components/swap/TokenSwap";
import type { BuoyScreen, Ocean } from "./ocean/scene";

/// Stock tickers Nado lists (no ETH / BTC: these are the stock buoys).
const MARKETS = STORM_MARKETS.filter((m) => m.ticker !== "ETH" && m.ticker !== "BTC");

/// A colour per ticker, picked to sit together; not the companies' brand
/// colours, and no logos.
const TONE: Record<string, string> = {
  SPY: "#1f6e6a",
  QQQ: "#982a49",
  NVDA: "#4f8a3a",
  AAPL: "#6b7478",
  MSFT: "#2f77c4",
  AMZN: "#d58a32",
  GOOGL: "#3f86d8",
  META: "#5468d9",
  TSLA: "#e0383d",
};

/// Where each buoy floats: degrees from straight ahead (+ is right), metres
/// out. The first four flank the swap card in the opening view; the rest
/// are found by looking around.
const PLACES: [number, number][] = [
  [-24, 34],
  [22, 40],
  [-35, 64],
  [33, 72],
  [-14, 100],
  [12, 116],
  [-64, 46],
  [66, 54],
  [158, 58],
];


/// The home hero (owner, 2026-12-03): a sea in a storm you can look around
/// while you swap, stocks as buoys on the swell, and lightning when a swap
/// is sent and when it's confirmed. Always the storm (owner: no weather
/// picker). The card, header and bottom controls are liquid glass.
export function OceanHero() {
  const router = useRouter();
  const prices = usePrices();
  const change = useDayChange(MARKETS.map((m) => m.productId));
  const [select, setSelect] = useState<{ address: string; nonce: number }>();
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [hidden, setHidden] = useState(false);
  const [looked, setLooked] = useState(false);
  const section = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ocean = useRef<Ocean>(undefined);
  const tags = useRef(new Map<string, HTMLButtonElement>());

  // The sea stays fixed behind the whole home page (owner: "also on the
  // bottom"). Scrolling past the hero dims it a little so the glass cards
  // below read well (--past, 0 to 1) and puts the buoy labels away
  // (data-past), since the swap card they open is scrolled off.
  useEffect(() => {
    const el = section.current;
    if (!el) return;
    const update = () => {
      // 100vw counts the scrollbar; the hero subtracts it so the page
      // doesn't scroll sideways by its width.
      el.style.setProperty("--sbw", `${window.innerWidth - document.documentElement.clientWidth}px`);
      const r = el.getBoundingClientRect();
      const past = Math.min(1, Math.max(0, -r.top / (r.height * 0.5)));
      el.style.setProperty("--past", past.toFixed(3));
      el.toggleAttribute("data-past", past > 0.35);
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    let scene: Ocean | undefined;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const mobile = window.matchMedia("(max-width: 720px)").matches;
    const place = (buoys: BuoyScreen[]) => {
      for (const b of buoys) {
        const el = tags.current.get(b.id);
        if (!el) continue;
        el.style.transform = `translate3d(${b.x.toFixed(1)}px, ${b.y.toFixed(1)}px, 0) scale(${b.scale.toFixed(3)})`;
        el.style.visibility = b.on ? "visible" : "hidden";
      }
    };
    import("./ocean/scene")
      .then(({ Ocean }) => {
        if (!alive || !canvas.current) return;
        try {
          scene = new Ocean(canvas.current, { weather: "storm", reduceMotion: reduce, mobile, onFrame: place });
        } catch {
          setState("failed"); // no WebGL: a painted sea instead
          return;
        }
        scene.setBuoys(
          MARKETS.map((m, i) => ({
            id: m.ticker,
            color: TONE[m.ticker] ?? "#173f43",
            angle: PLACES[i % PLACES.length][0],
            dist: PLACES[i % PLACES.length][1],
          })),
        );
        ocean.current = scene;
        if (process.env.NODE_ENV === "development") (window as unknown as { __ocean?: Ocean }).__ocean = scene;
        setState("ready");
      })
      .catch(() => alive && setState("failed"));
    const off = onStrike((p) => ocean.current?.strike(p));
    return () => {
      alive = false;
      off();
      scene?.dispose();
      ocean.current = undefined;
    };
  }, []);

  const open = (ticker: string) => {
    const stock = STOCKS.find((s) => s.ticker === ticker);
    const market = MARKETS.find((m) => m.ticker === ticker);
    if (stock) {
      setHidden(false);
      setSelect((p) => ({ address: stock.address, nonce: (p?.nonce ?? 0) + 1 }));
    } else if (market) {
      router.push(`/storms?market=${market.productId}`);
    }
  };

  return (
    <section ref={section} className={`ow ow-${state}${hidden ? " ow-hidden" : ""}`}>
      <canvas ref={canvas} className="ow-canvas" aria-hidden onPointerDown={() => setLooked(true)} />
      <div className="ow-dim" aria-hidden />

      {state === "ready" && (
        <div className="ow-tags">
          {MARKETS.map((m) => {
            const p = prices.data?.get(m.productId);
            const mid = p && p.bid.gt(0) && p.ask.gt(0) ? p.bid.plus(p.ask).div(2) : undefined;
            const ch = change.data?.get(m.productId);
            const swappable = STOCKS.some((s) => s.ticker === m.ticker);
            const label = [
              `${m.ticker}, ${m.name}`,
              mid ? `$${mid.toFormat(2)}` : null,
              ch !== undefined ? `${ch >= 0 ? "up" : "down"} ${Math.abs(ch).toFixed(2)}% in 24 hours` : null,
              swappable ? "Pick it in the swap card" : "Trade it in Storms",
            ]
              .filter(Boolean)
              .join(", ");
            return (
              <button
                key={m.ticker}
                ref={(el) => {
                  if (el) tags.current.set(m.ticker, el);
                  else tags.current.delete(m.ticker);
                }}
                className="ow-tag"
                style={{ "--c": TONE[m.ticker] ?? "#173f43", visibility: "hidden" } as CSSProperties}
                onClick={() => open(m.ticker)}
                // Keyboard focus turns the view to the buoy; a click doesn't.
                onFocus={(e) => e.currentTarget.matches(":focus-visible") && ocean.current?.face(m.ticker)}
                aria-label={label}
              >
                <span className="ow-tag-dot" aria-hidden />
                <strong>{m.ticker}</strong>
                <span className="ow-tag-more" aria-hidden>
                  {ch !== undefined && (
                    <span className={ch >= 0 ? "sb-up" : "sb-down"}>
                      {ch >= 0 ? "▲" : "▼"} {Math.abs(ch).toFixed(2)}%
                    </span>
                  )}
                  {mid && <span className="ow-tag-price">${mid.toFormat(2)}</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="ow-ui">
        <div className="ow-center" inert={hidden}>
          <h1>
            Stocks and tokens, <span>one swap away.</span>
          </h1>
          <div className="ow-card">
            <button className="ow-fold lg" onClick={() => setHidden(true)} aria-label="Hide the swap card to look around">
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
                <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <TokenSwap select={select} />
          </div>
          {state === "failed" && (
            <div className="ow-strip" role="group" aria-label="Stocks">
              {MARKETS.map((m) => (
                <button
                  key={m.ticker}
                  className="ow-chip"
                  style={{ "--c": TONE[m.ticker] ?? "#173f43" } as CSSProperties}
                  onClick={() => open(m.ticker)}
                >
                  {m.ticker}
                </button>
              ))}
            </div>
          )}
          <p className="ow-note">xStocks track a share price; they are not shares. Not for US persons.</p>
        </div>

        <div className="ow-dock">
          {hidden && (
            <button className="ow-open lg" onClick={() => setHidden(false)}>
              Open swap
            </button>
          )}
          {state === "ready" && !looked && !hidden && <p className="ow-hint">Drag the sea to look around · tap a buoy</p>}
        </div>
      </div>

      <a className="ow-more lg" href="#harbour-intro" aria-label="Learn more">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
          <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </a>
    </section>
  );
}
