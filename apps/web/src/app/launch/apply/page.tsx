import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { launchpad } from "@/lib/network";
import { Apply } from "@/components/launch/Apply";

export const metadata: Metadata = { title: "Apply to launch · Squid Swap" };

export default function ApplyPage() {
  if (!launchpad) notFound();
  return <Apply d={launchpad} />;
}
