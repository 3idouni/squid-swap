import type { Metadata } from "next";
import { launchpad } from "@/lib/network";
import { Browse } from "@/components/launch/Browse";
import { ComingSoon } from "@/components/launch/ComingSoon";

export const metadata: Metadata = { title: "Launchpad · Squid Swap" };

/// Until the launchpad is on this network, the page only explains it.
export default function LaunchPage() {
  return launchpad ? <Browse d={launchpad} /> : <ComingSoon />;
}
