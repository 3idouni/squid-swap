/// The Kraken, drawn as layered SVG so each part can move: tentacles, eyes,
/// brows, mouth, hat. PLACEHOLDER ART in the style of the Kraked Captains
/// artwork (red body, burgundy tentacles, ink outlines, teal coat, gold trim)
/// until the owner's layered art lands: replace this file only; the stage
/// drives the same class names (.arm-l, .arm-r, .pupils, .brows, .mouth-*).
import type { ReactNode } from "react";

export type KrakenPhase = "prep" | "sign" | "queued" | "confirm" | "success" | "error";

export type Coin = { symbol: string; logoURI?: string };

const INK = "#171719";
const RED = "#EF383D";
const RED_DARK = "#C8262C";
const BURGUNDY = "#982A49";
const CREAM = "#F5F2C8";
const GOLD = "#D58A32";
const TEAL = "#173F43";

/// A tentacle: an ink tube, a burgundy core and cream suckers along it.
function Tentacle({ d, className }: { d: string; className?: string }) {
  return (
    <g className={className}>
      <path d={d} fill="none" stroke={INK} strokeWidth="17" strokeLinecap="round" />
      <path d={d} fill="none" stroke={BURGUNDY} strokeWidth="11" strokeLinecap="round" />
      <path d={d} fill="none" stroke={CREAM} strokeWidth="3.6" strokeLinecap="round" strokeDasharray="0.1 9" opacity="0.85" />
    </g>
  );
}

function CoinMark({ coin, cx, cy, id, className }: { coin?: Coin; cx: number; cy: number; id: string; className: string }) {
  return (
    <g className={className}>
      <circle cx={cx} cy={cy} r="24" fill={GOLD} stroke={INK} strokeWidth="3" />
      <circle cx={cx} cy={cy} r="18" fill={CREAM} stroke={INK} strokeWidth="1.5" />
      {coin?.logoURI ? (
        <>
          <clipPath id={id}>
            <circle cx={cx} cy={cy} r="16" />
          </clipPath>
          <image href={coin.logoURI} x={cx - 16} y={cy - 16} width="32" height="32" clipPath={`url(#${id})`} preserveAspectRatio="xMidYMid slice" />
        </>
      ) : (
        <text x={cx} y={cy + 5} textAnchor="middle" fontSize="13" fontWeight="800" fill={INK} fontFamily="var(--font)">
          {(coin?.symbol ?? "?").slice(0, 4)}
        </text>
      )}
    </g>
  );
}

export function Kraken({ phase, from, to, label }: { phase: KrakenPhase; from?: Coin; to?: Coin; label?: ReactNode }) {
  return (
    <svg className={`kraken-stage k-${phase}`} viewBox="0 0 320 222" role="img" aria-label={typeof label === "string" ? label : "Transaction in progress"}>
      {/* bubbles while confirming */}
      <g className="k-bubbles" fill="none" stroke={CREAM} strokeWidth="1.5" opacity="0.7">
        <circle cx="96" cy="150" r="4" />
        <circle cx="226" cy="140" r="3" />
        <circle cx="140" cy="170" r="2.5" />
        <circle cx="196" cy="176" r="3.5" />
        <circle cx="250" cy="110" r="2" />
      </g>

      <g className="kraken">
        {/* lower tentacles */}
        <Tentacle className="leg leg-1" d="M140 140 C 132 166, 120 182, 104 188 C 94 192, 90 183, 98 179" />
        <Tentacle className="leg leg-2" d="M153 144 C 151 170, 146 192, 136 202 C 130 208, 123 202, 128 196" />
        <Tentacle className="leg leg-3" d="M167 144 C 169 170, 174 192, 184 202 C 190 208, 197 202, 192 196" />
        <Tentacle className="leg leg-4" d="M180 140 C 188 166, 200 182, 216 188 C 226 192, 230 183, 222 179" />
        {/* reaching arms */}
        <Tentacle className="arm-l" d="M126 128 C 108 140, 96 158, 80 160 C 66 162, 60 150, 68 145" />
        <Tentacle className="arm-r" d="M194 128 C 212 140, 224 158, 240 160 C 254 162, 260 150, 252 145" />

        {/* mantle */}
        <path d="M160 30 C 118 30, 104 62, 106 92 C 108 118, 124 134, 160 134 C 196 134, 212 118, 214 92 C 216 62, 202 30, 160 30 Z" fill={RED} stroke={INK} strokeWidth="4" />
        <g fill={RED_DARK}>
          <circle cx="132" cy="60" r="6" />
          <circle cx="188" cy="52" r="4" />
          <circle cx="198" cy="76" r="5" />
          <circle cx="122" cy="92" r="3" />
          <circle cx="200" cy="100" r="3" />
        </g>
        <path d="M124 60 C 130 48, 142 41, 154 40" fill="none" stroke={CREAM} strokeWidth="4" strokeLinecap="round" opacity="0.55" />

        {/* coat */}
        <path d="M114 118 C 130 138, 190 138, 206 118 L 212 146 C 190 158, 130 158, 108 146 Z" fill={TEAL} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
        <path d="M146 134 L 160 152 L 174 134" fill="none" stroke={GOLD} strokeWidth="3" strokeLinejoin="round" />
        <circle cx="124" cy="140" r="3.2" fill={GOLD} stroke={INK} strokeWidth="1.5" />
        <circle cx="196" cy="140" r="3.2" fill={GOLD} stroke={INK} strokeWidth="1.5" />

        {/* face */}
        <g className="eyes">
          <ellipse cx="140" cy="84" rx="12.5" ry="14" fill={CREAM} stroke={INK} strokeWidth="3" />
          <ellipse cx="180" cy="84" rx="12.5" ry="14" fill={CREAM} stroke={INK} strokeWidth="3" />
          <g className="pupils">
            <circle cx="142" cy="87" r="6" fill={INK} />
            <circle cx="182" cy="87" r="6" fill={INK} />
            <circle cx="144" cy="85" r="1.8" fill={CREAM} />
            <circle cx="184" cy="85" r="1.8" fill={CREAM} />
          </g>
        </g>
        <g className="brows" stroke={INK} strokeWidth="5" strokeLinecap="round">
          <path className="brow-l" d="M126 65 L 150 71" />
          <path className="brow-r" d="M194 65 L 170 71" />
        </g>
        <path className="mouth mouth-calm" d="M150 111 Q 160 118 170 111" fill="none" stroke={INK} strokeWidth="3.5" strokeLinecap="round" />
        <path className="mouth mouth-grin" d="M145 108 Q 160 128 175 108 Z" fill={INK} stroke={INK} strokeWidth="3" strokeLinejoin="round" />
        <path className="mouth mouth-grr" d="M147 115 Q 153 108 160 115 Q 167 122 173 115" fill="none" stroke={INK} strokeWidth="3.5" strokeLinecap="round" />

        {/* tricorn */}
        <g className="hat">
          <path d="M108 46 C 128 30, 192 30, 212 46 C 204 22, 184 8, 160 10 C 136 8, 116 22, 108 46 Z" fill={INK} />
          <path d="M108 46 C 128 30, 192 30, 212 46" fill="none" stroke={GOLD} strokeWidth="3" strokeLinecap="round" />
          <circle cx="160" cy="24" r="5" fill={CREAM} />
          <path d="M156 30 L 164 30" stroke={CREAM} strokeWidth="2" />
        </g>

        {/* frustration scribble */}
        <path className="k-grr" d="M214 26 l6 -7 l4 9 l6 -9 l4 8" fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </g>

      {/* the two assets the tentacles hold */}
      <CoinMark coin={from} cx={56} cy={146} id="k-coin-a" className="coin coin-from" />
      <CoinMark coin={to} cx={264} cy={146} id="k-coin-b" className="coin coin-to" />

      {/* success: a treasure chest springs open */}
      <g className="chest">
        <g className="chest-coins" fill={GOLD} stroke={INK} strokeWidth="2">
          <circle className="pop pop-1" cx="150" cy="186" r="7" />
          <circle className="pop pop-2" cx="162" cy="184" r="7" />
          <circle className="pop pop-3" cx="172" cy="188" r="7" />
          <circle className="pop pop-4" cx="156" cy="190" r="7" />
          <circle className="pop pop-5" cx="168" cy="190" r="7" />
        </g>
        <rect x="134" y="188" width="52" height="28" rx="4" fill="#8A5210" stroke={INK} strokeWidth="3" />
        <path d="M134 198 H 186" stroke={GOLD} strokeWidth="3" />
        <rect x="155" y="194" width="10" height="10" rx="2" fill={GOLD} stroke={INK} strokeWidth="2" />
        <path className="lid" d="M134 188 C 134 174, 186 174, 186 188 Z" fill="#8A5210" stroke={INK} strokeWidth="3" strokeLinejoin="round" />
      </g>
    </svg>
  );
}

/// Head-only Kraken for the compact status strip.
export function MiniKraken({ mood }: { mood: "busy" | "ok" | "error" }) {
  return (
    <svg className="mini" viewBox="0 0 48 48" aria-hidden>
      <g className="mini-kraken">
        <path d="M14 36c-3 3-4 7-1 8M24 38v7M34 36c3 3 4 7 1 8" fill="none" stroke={INK} strokeWidth="5" strokeLinecap="round" />
        <path d="M14 36c-3 3-4 7-1 8M24 38v7M34 36c3 3 4 7 1 8" fill="none" stroke={BURGUNDY} strokeWidth="2.6" strokeLinecap="round" />
        <path d="M24 5C13 5 8 13 8 21c0 9 6 17 16 17s16-8 16-17C40 13 35 5 24 5Z" fill={RED} stroke={INK} strokeWidth="2.6" />
        <ellipse cx="18" cy="21" rx="4" ry="4.6" fill={CREAM} stroke={INK} strokeWidth="1.6" />
        <ellipse cx="30" cy="21" rx="4" ry="4.6" fill={CREAM} stroke={INK} strokeWidth="1.6" />
        <circle cx="18.6" cy="22" r="2" fill={INK} />
        <circle cx="30.6" cy="22" r="2" fill={INK} />
        {mood === "error" ? (
          <path d="M12 13l8 3M36 13l-8 3M19 31q5-4 10 0" fill="none" stroke={INK} strokeWidth="2.4" strokeLinecap="round" />
        ) : mood === "ok" ? (
          <path d="M18 29q6 6 12 0Z" fill={INK} stroke={INK} strokeWidth="2" strokeLinejoin="round" />
        ) : (
          <path d="M20 30q4 2.5 8 0" fill="none" stroke={INK} strokeWidth="2.2" strokeLinecap="round" />
        )}
      </g>
    </svg>
  );
}
