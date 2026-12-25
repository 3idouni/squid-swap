"use client";

import { HarbourIntro, FleetStrip, Products } from "@/components/home/Home";
import { OceanHero } from "@/components/home/OceanHero";

/// Light page (owner, 2026-12-03): open water you can look around while you
/// swap, then a short Harbour pitch. Kept minimal on purpose: the stock
/// rewards and the rank table live on /harbour and /captains.
export default function HomePage() {
  return (
    <div className="home-light">
      <OceanHero />
      <HarbourIntro />
      <FleetStrip />
      <Products />
    </div>
  );
}
