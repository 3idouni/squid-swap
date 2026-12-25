"use client";

import { useEffect, useState, type ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { SafeAutoConnect } from "./SafeAutoConnect";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { wagmiConfig } from "@/lib/wagmi";

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { refetchInterval: 6_000, staleTime: 3_000 } } }),
  );
  // Links and pictures stay put instead of following the mouse as a ghost image.
  useEffect(() => {
    const stay = (e: DragEvent) => {
      if (e.target instanceof Element && e.target.closest("a, img")) e.preventDefault();
    };
    document.addEventListener("dragstart", stay);
    return () => document.removeEventListener("dragstart", stay);
  }, []);
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <SafeAutoConnect />
        {children}
      </QueryClientProvider>
    </WagmiProvider>
  );
}
