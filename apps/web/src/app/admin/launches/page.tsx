import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { launchpad } from "@/lib/network";
import { Review } from "@/components/launch/Review";

export const metadata: Metadata = { title: "Launch applications · Squid Swap", robots: { index: false } };

export default function LaunchesPage() {
  if (!launchpad) notFound();
  return <Review d={launchpad} />;
}
