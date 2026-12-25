import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { launchpad } from "@/lib/network";
import { CollectionPage } from "@/components/launch/CollectionPage";

export const metadata: Metadata = { title: "Collection · Squid Swap" };

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  if (!launchpad) notFound();
  return <CollectionPage d={launchpad} raw={(await params).token} />;
}
