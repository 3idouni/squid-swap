/// Brand marks and the small line icons used by the shell. Inline SVG: no
/// icon dependency, colours follow `currentColor` and the CSS tokens.
import type { ReactElement, SVGProps } from "react";

/// Placeholder mark until the Kraked Captains logo lands: a kraken head in the
/// brand red with the ink outline of the artwork style.
export function BrandMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 48 48" aria-hidden {...props}>
      <g stroke="#171719" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M10 34c-3 2-5 6-2 9 2 2 5 0 5-3M17 36c-2 3-2 7 1 8M31 36c2 3 2 7-1 8M38 34c3 2 5 6 2 9-2 2-5 0-5-3" fill="none" stroke="#982A49" />
        <path d="M24 4C14 4 8 12 8 21c0 7 3 12 6 14 3 2 7 2 10 2s7 0 10-2c3-2 6-7 6-14 0-9-6-17-16-17Z" fill="#EF383D" />
        <path d="M14 13c2-3 5-5 9-5.5" fill="none" stroke="#F5F2C8" strokeWidth="2" opacity="0.7" />
        <ellipse cx="18" cy="23" rx="4" ry="4.6" fill="#F5F2C8" />
        <ellipse cx="30" cy="23" rx="4" ry="4.6" fill="#F5F2C8" />
        <circle cx="19" cy="24" r="1.8" fill="#171719" stroke="none" />
        <circle cx="29" cy="24" r="1.8" fill="#171719" stroke="none" />
        <path d="M13 18l6 2M35 18l-6 2" fill="none" />
        <path d="M20 31c2.5 1.6 5.5 1.6 8 0" fill="none" />
      </g>
      <circle cx="24" cy="10" r="2" fill="#D58A32" stroke="#171719" strokeWidth="1.4" />
    </svg>
  );
}

const base = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;

export const Icon = {
  anchor: () => (
    <svg viewBox="0 0 24 24" {...base}><circle cx="12" cy="5" r="2.2" /><path d="M12 7.2V21M8 11h8M4.5 14c0 4 3.5 7 7.5 7s7.5-3 7.5-7" /><path d="M4.5 14l-1.5 1.5M4.5 14 6 15.5M19.5 14l1.5 1.5M19.5 14 18 15.5" /></svg>
  ),
  swap: () => (
    <svg viewBox="0 0 24 24" {...base}><path d="M7 4v14M7 18l-3-3M7 18l3-3M17 20V6M17 6l-3 3M17 6l3 3" /></svg>
  ),
  ship: () => (
    <svg viewBox="0 0 24 24" {...base}><path d="M12 3v11M12 4l6 7h-6M12 6l-5 5h5" /><path d="M4 15h16l-2.5 4h-11Z" /><path d="M2 21c1.5 0 2-.8 3.3-.8S7 21 8.7 21s2-.8 3.3-.8 1.7.8 3.3.8 2-.8 3.4-.8S20.5 21 22 21" /></svg>
  ),
  captains: () => (
    <svg viewBox="0 0 24 24" {...base}><rect x="3" y="3" width="8" height="8" rx="2" /><rect x="13" y="3" width="8" height="8" rx="2" /><rect x="3" y="13" width="8" height="8" rx="2" /><path d="M17 13.5l1.2 2.4 2.6.4-1.9 1.8.5 2.6-2.4-1.3-2.4 1.3.5-2.6-1.9-1.8 2.6-.4Z" /></svg>
  ),
  storm: () => (
    <svg viewBox="0 0 24 24" {...base}><path d="M7 15a4 4 0 0 1-.6-7.96A5.5 5.5 0 0 1 17 7.5h.5a3.5 3.5 0 0 1 .5 6.97" /><path d="M12 12l-2 4h4l-2 4" /></svg>
  ),
  chest: () => (
    <svg viewBox="0 0 24 24" {...base}><path d="M3 10a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5v9H3Z" /><path d="M3 11h18M10 11v3h4v-3" /></svg>
  ),
  trident: () => (
    <svg viewBox="0 0 24 24" {...base}><path d="M12 22V6M12 3l-1.6 3h3.2Z" /><path d="M5 4v4a4 4 0 0 0 4 4h6a4 4 0 0 0 4-4V4" /><path d="M5 4 4 6M5 4l1 2M19 4l-1 2M19 4l1 2" /></svg>
  ),
  rocket: () => (
    <svg viewBox="0 0 24 24" {...base}><path d="M12 3c3.2 2.4 4.6 5.6 4.2 10L14 16h-4l-2.2-3C7.4 8.6 8.8 5.4 12 3Z" /><circle cx="12" cy="9.5" r="1.6" /><path d="M8 12.5 5 15v3l3.5-1.5M16 12.5l3 2.5v3l-3.5-1.5M12 18.5V21" /></svg>
  ),
  more: () => (
    <svg viewBox="0 0 24 24" {...base}><circle cx="5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" /></svg>
  ),
  gear: () => (
    <svg viewBox="0 0 24 24" {...base}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" /></svg>
  ),
  external: () => (
    <svg viewBox="0 0 24 24" {...base} width="14" height="14"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>
  ),
  copy: () => (
    <svg viewBox="0 0 24 24" {...base} width="16" height="16"><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></svg>
  ),
  wallet: () => (
    <svg viewBox="0 0 24 24" {...base} width="16" height="16"><path d="M3 7a2 2 0 0 1 2-2h13v4" /><path d="M3 7v11a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2Z" /><circle cx="16" cy="14.5" r="1.2" /></svg>
  ),
  logout: () => (
    <svg viewBox="0 0 24 24" {...base} width="16" height="16"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10" /></svg>
  ),
};

/// A deterministic avatar from an address, in brand colours.
export function AddressAvatar({ address, size = 26 }: { address: string; size?: number }) {
  const hex = address.toLowerCase().replace(/^0x/, "");
  const palette = ["#EF383D", "#982A49", "#D58A32", "#173F43", "#F5F2C8", "#2E6B70"];
  const cells: ReactElement[] = [];
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 2; x++) {
      const v = parseInt(hex[(y * 2 + x) * 2] ?? "0", 16);
      const fill = palette[v % palette.length];
      cells.push(<rect key={`${x}${y}`} x={x * 6} y={y * 6} width="6" height="6" fill={fill} />);
      cells.push(<rect key={`m${x}${y}`} x={(3 - x) * 6} y={y * 6} width="6" height="6" fill={fill} />);
    }
  }
  return (
    <svg className="avatar" viewBox="0 0 24 24" width={size} height={size} aria-hidden>
      <rect width="24" height="24" fill={palette[parseInt(hex.slice(-1) || "0", 16) % palette.length]} />
      {cells}
    </svg>
  );
}
