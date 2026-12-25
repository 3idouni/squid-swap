/// The bridge metaphor: a pirate ship sailing from the departure island
/// (source network) to the arrival island (destination). The ship only moves
/// between REAL milestones (signed, source confirmed, bridge reported done):
/// no invented progress, no invented timing. Placeholder art like Kraken.tsx.

export type Voyage = "dock" | "depart" | "cross" | "arrive" | "wreck";

const INK = "#171719";
const RED = "#EF383D";
const BURGUNDY = "#982A49";
const CREAM = "#F5F2C8";
const GOLD = "#D58A32";
const TEAL = "#173F43";
const SEA = "#1F5157";

/// Ship x position per milestone (viewBox units).
const SHIP_X: Record<Voyage, number> = { dock: 86, depart: 128, cross: 180, arrive: 262, wreck: 180 };

function Island({ x, logo, chest }: { x: number; logo?: string; chest?: boolean }) {
  return (
    <g>
      <path d={`M${x - 46} 128 C ${x - 34} 104, ${x + 34} 104, ${x + 46} 128 Z`} fill="#E6D28F" stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
      {/* palm */}
      <path d={`M${x - 14} 112 C ${x - 16} 96, ${x - 12} 84, ${x - 6} 74`} fill="none" stroke={INK} strokeWidth="5" strokeLinecap="round" />
      <path d={`M${x - 14} 112 C ${x - 16} 96, ${x - 12} 84, ${x - 6} 74`} fill="none" stroke="#8A5210" strokeWidth="2.6" strokeLinecap="round" />
      <path d={`M${x - 6} 74 c -10 -6 -20 -2 -24 4 M${x - 6} 74 c 8 -8 18 -6 22 0 M${x - 6} 74 c -4 -10 -12 -14 -18 -14 M${x - 6} 74 c 2 -10 10 -14 16 -12`} fill="none" stroke={INK} strokeWidth="4.5" strokeLinecap="round" />
      <path d={`M${x - 6} 74 c -10 -6 -20 -2 -24 4 M${x - 6} 74 c 8 -8 18 -6 22 0 M${x - 6} 74 c -4 -10 -12 -14 -18 -14 M${x - 6} 74 c 2 -10 10 -14 16 -12`} fill="none" stroke="#2E7D5B" strokeWidth="2.4" strokeLinecap="round" />
      {/* network flag */}
      <path d={`M${x + 16} 116 V 84`} stroke={INK} strokeWidth="2.5" />
      <rect x={x + 16} y="84" width="26" height="20" rx="3" fill={CREAM} stroke={INK} strokeWidth="2" className="ship-flag" style={{ transformOrigin: `${x + 16}px 94px` }} />
      {logo && <image href={logo} x={x + 21} y="86.5" width="15" height="15" />}
      {chest && (
        <g className="chest" style={{ transformOrigin: `${x + 26}px 120px` }}>
          <rect x={x + 18} y="108" width="18" height="11" rx="2" fill="#8A5210" stroke={INK} strokeWidth="2" />
          <path className="lid" d={`M${x + 18} 108 c 0 -6 18 -6 18 0 Z`} fill="#8A5210" stroke={INK} strokeWidth="2" style={{ transformOrigin: `${x + 18}px 108px` }} />
          <circle cx={x + 27} cy="104" r="3" fill={GOLD} stroke={INK} strokeWidth="1.2" />
        </g>
      )}
    </g>
  );
}

export function ShipScene({
  voyage,
  from,
  to,
  wreckedAt = "cross",
}: {
  voyage: Voyage;
  from: { name: string; logo?: string };
  to: { name: string; logo?: string };
  /// Where a failed voyage stopped: at departure (source tx reverted) or mid-crossing.
  wreckedAt?: "dock" | "depart" | "cross";
}) {
  const x = voyage === "wreck" ? SHIP_X[wreckedAt] : SHIP_X[voyage];
  return (
    <svg className={`ship-stage ship-${voyage === "arrive" ? "success" : voyage === "wreck" ? "error" : voyage}`} viewBox="0 0 360 170" role="img" aria-label={`Ship ${voyage === "arrive" ? "arrived at" : "sailing from"} ${voyage === "arrive" ? to.name : from.name}`}>
      <defs>
        <clipPath id="ship-sea">
          <rect x="0" y="118" width="360" height="52" rx="0" />
        </clipPath>
      </defs>
      {/* route */}
      <path className="ship-trail" d="M 70 122 Q 180 92 290 122" fill="none" stroke={CREAM} strokeOpacity="0.35" strokeWidth="2" />

      <Island x={58} logo={from.logo} />
      <Island x={302} logo={to.logo} chest={voyage === "arrive"} />

      {/* the Kraken keeps the ship company mid-ocean */}
      <g style={{ opacity: voyage === "cross" ? 1 : 0, transition: "opacity 0.6s" }}>
        <path d="M 214 130 c 0 -14 10 -22 18 -22 s 18 8 18 22" fill={RED} stroke={INK} strokeWidth="2.5" />
        <ellipse cx="226" cy="120" rx="4" ry="4.5" fill={CREAM} stroke={INK} strokeWidth="1.5" />
        <ellipse cx="238" cy="120" rx="4" ry="4.5" fill={CREAM} stroke={INK} strokeWidth="1.5" />
        <circle cx="227" cy="121" r="2" fill={INK} />
        <circle cx="239" cy="121" r="2" fill={INK} />
        <path d="M 252 130 c 6 -10 4 -20 -2 -24" fill="none" stroke={INK} strokeWidth="7" strokeLinecap="round" />
        <path d="M 252 130 c 6 -10 4 -20 -2 -24" fill="none" stroke={BURGUNDY} strokeWidth="4" strokeLinecap="round" />
      </g>

      {/* ship */}
      <g className="ship" style={{ transform: `translateX(${x}px)` }}>
        <g className="ship-rock" style={{ transformOrigin: "0px 122px" }}>
          {/* hull */}
          <path d="M -30 106 L 30 106 C 28 114, 22 124, 14 124 L -16 124 C -24 124, -30 114, -30 106 Z" fill={BURGUNDY} stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
          <path d="M -27 112 H 27" stroke={GOLD} strokeWidth="1.8" />
          <circle cx="-14" cy="117" r="1.8" fill={INK} />
          <circle cx="0" cy="117" r="1.8" fill={INK} />
          <circle cx="14" cy="117" r="1.8" fill={INK} />
          {/* mast and square sail */}
          <path d="M 0 106 V 60" stroke={INK} strokeWidth="2.8" strokeLinecap="round" />
          <path d="M -17 66 C -12 72, 12 72, 17 66 L 19 96 C 12 101, -12 101, -19 96 Z" fill={CREAM} stroke={INK} strokeWidth="2.2" strokeLinejoin="round" />
          <circle cx="0" cy="82" r="6" fill={RED} stroke={INK} strokeWidth="1.8" />
          <circle cx="-2" cy="81" r="1.3" fill={CREAM} />
          <circle cx="2.2" cy="81" r="1.3" fill={CREAM} />
          <path d="M 0 60 h 13 l -3 4.5 l 3 4.5 h -13 Z" fill={INK} className="ship-flag" style={{ transformOrigin: "0px 64px" }} />
        </g>
      </g>

      {/* storm cloud on failure */}
      <g style={{ opacity: voyage === "wreck" ? 1 : 0, transition: "opacity 0.4s" }}>
        <path d="M 156 56 a 12 12 0 0 1 22 -6 a 10 10 0 0 1 18 6 a 9 9 0 0 1 -2 18 h -36 a 9 9 0 0 1 -2 -18 Z" fill="#5d615b" stroke={INK} strokeWidth="2" />
        <path d="M 178 74 l -6 10 h 7 l -5 10" fill="none" stroke={GOLD} strokeWidth="2.5" strokeLinejoin="round" />
      </g>

      {/* sea */}
      <g clipPath="url(#ship-sea)">
        <rect x="0" y="118" width="360" height="52" fill={SEA} />
        <path className="ship-waves" d="M -40 124 q 10 -6 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 t 20 0 v 50 h -440 Z" fill={TEAL} stroke={INK} strokeWidth="2" />
        <path className="ship-waves-2" d="M -40 140 q 14 -5 28 0 t 28 0 t 28 0 t 28 0 t 28 0 t 28 0 t 28 0 t 28 0 t 28 0 t 28 0 t 28 0 t 28 0 t 28 0 t 28 0 t 28 0 t 28 0" fill="none" stroke={CREAM} strokeOpacity="0.25" strokeWidth="2" />
      </g>
      {/* island names, above the sea */}
      <g fontSize="12" fontWeight="800" fill={CREAM} fontFamily="var(--font)" textAnchor="middle">
        <text x="58" y="158">{from.name}</text>
        <text x="302" y="158">{to.name}</text>
      </g>
    </svg>
  );
}
