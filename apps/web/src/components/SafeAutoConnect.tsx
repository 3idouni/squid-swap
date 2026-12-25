"use client";

import { useEffect, useRef } from "react";
import { useAccount, useConnect } from "wagmi";
import { inSafeFrame } from "@/lib/safe";

/// Opened as a Safe App, connect the Safe straight away: there is no wallet
/// menu to click inside the Safe, and a browser wallet that also injects into
/// the frame must not be used in its place.
export function SafeAutoConnect() {
  const { status, connector } = useAccount();
  const { connect, connectors } = useConnect();
  const tried = useRef(false);

  useEffect(() => {
    if (tried.current || !inSafeFrame()) return;
    // Let wagmi's own reconnect finish first.
    if (status === "connecting" || status === "reconnecting") return;
    if (connector?.id === "safe") return;
    const safe = connectors.find((c) => c.id === "safe");
    if (!safe) return;
    tried.current = true;
    connect({ connector: safe });
  }, [status, connector, connectors, connect]);

  return null;
}
