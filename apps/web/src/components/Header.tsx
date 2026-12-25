"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { ConnectButton, NetworkIndicator } from "./ConnectButton";
import { BrandMark, Icon } from "./brand";
import { isLocal, isTestStack } from "@/lib/network";

/// Top-level navigation (owner, 2026-12-02: keep our names, regroup).
/// Portfolio lives in the wallet menu, Docs and Admin in the footer.
export const NAV = [
  { href: "/harbour", label: "Harbour", icon: Icon.anchor },
  { href: "/swap", label: "Swap", icon: Icon.swap },
  { href: "/bridge", label: "Bridge", icon: Icon.ship },
  { href: "/captains", label: "Captains", icon: Icon.captains },
  { href: "/storms", label: "Storms", icon: Icon.storm },
  { href: "/plunder", label: "Plunder", icon: Icon.chest },
  { href: "/launch", label: "Launchpad", icon: Icon.rocket },
  { href: "/trident", label: "Trident", icon: Icon.trident },
];

/// On phones: the first four in a bottom bar, the rest behind "More".
const MORE = [
  { href: "/storms", label: "Storms" },
  { href: "/plunder", label: "Plunder" },
  { href: "/launch", label: "Launchpad" },
  { href: "/trident", label: "Trident" },
  { href: "/portfolio", label: "Portfolio" },
  { href: "/docs", label: "Docs" },
];

const isActive = (path: string, href: string) => (href === "/" ? path === "/" : path.startsWith(href));

export function Header() {
  const path = usePathname();
  const [more, setMore] = useState(false);
  useEffect(() => setMore(false), [path]);
  const moreActive = MORE.some((m) => isActive(path, m.href));

  return (
    <>
      <header className="header">
        <div className="header-inner">
          <Link href="/" className="brand" aria-label="Squid Swap home">
            <BrandMark className="brand-mark" />
            <span className="brand-word">
              Squid <em>Swap</em>
            </span>
            {isLocal && <span className="badge badge-local">local fork</span>}
            {isTestStack && <span className="badge badge-local">test</span>}
          </Link>
          <nav className="nav" aria-label="Main">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} className={isActive(path, n.href) ? "nav-link active" : "nav-link"}>
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="header-actions">
            <NetworkIndicator />
            <ConnectButton />
          </div>
        </div>
      </header>

      <nav className="tabbar" aria-label="Main">
        {NAV.slice(0, 4).map((n) => (
          <Link key={n.href} href={n.href} className={isActive(path, n.href) ? "tab-item active" : "tab-item"}>
            <n.icon />
            {n.label}
          </Link>
        ))}
        <button className={moreActive || more ? "tab-item active" : "tab-item"} onClick={() => setMore(!more)} aria-expanded={more}>
          <Icon.more />
          More
        </button>
      </nav>
      {more && (
        <>
          <div className="sheet-backdrop" onClick={() => setMore(false)} />
          <div className="sheet surface" role="menu">
            {MORE.map((m) => (
              <Link key={m.href} href={m.href} role="menuitem" className={isActive(path, m.href) ? "active" : undefined}>
                {m.label}
                <span aria-hidden>›</span>
              </Link>
            ))}
          </div>
        </>
      )}
    </>
  );
}
