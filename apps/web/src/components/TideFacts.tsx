"use client";

import { useReadContracts } from "wagmi";
import { tideAbi } from "@/abi";
import { deployment } from "@/lib/network";
import { duration, fmt } from "@/lib/format";

/// The deploy script's defaults (SQUID_SWAP_PLAN.md §9), shown until the Tide
/// contract exists or answers.
const DEFAULTS = { minTide: 10n ** 16n, interval: 6n * 3600n, firstDelay: 8n * 3600n };

/// One tide setting, read from the Tide contract the site points at, so the
/// copy matches the stack: the real defaults, or the test stack's 10-minute
/// tides and 0.0005 ETH batches.
export function TideFact({ k }: { k: "minTide" | "interval" | "firstDelay" }) {
  const { data } = useReadContracts({
    contracts: deployment
      ? [
          { address: deployment.tide, abi: tideAbi, functionName: "minTideWeth" },
          { address: deployment.tide, abi: tideAbi, functionName: "minTideInterval" },
          { address: deployment.tide, abi: tideAbi, functionName: "firstTideDelay" },
        ]
      : [],
    allowFailure: false,
    query: { enabled: !!deployment, staleTime: 5 * 60_000 },
  });
  const [minTide, interval, firstDelay] = (data as bigint[] | undefined) ?? [
    DEFAULTS.minTide,
    DEFAULTS.interval,
    DEFAULTS.firstDelay,
  ];
  if (k === "minTide") return <>{fmt(minTide)} ETH</>;
  return <>{duration(k === "interval" ? interval : firstDelay)}</>;
}
