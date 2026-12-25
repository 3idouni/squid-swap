import { createConfig, createConnector, http, type CreateConnectorFn } from "wagmi";
import type { Chain } from "viem";
import { ink } from "viem/chains";
import { injected, mock } from "@wagmi/core";
import { walletConnect } from "@wagmi/connectors";
import { chain, isLocal, LOCAL_ACCOUNTS } from "./network";
import { safeConnector } from "./safe";
import { BRIDGE_WAGMI_CHAINS } from "./bridge";

const localConnectors = LOCAL_ACCOUNTS.map(({ name, address }) =>
  createConnector((config) => ({
    ...mock({ accounts: [address], features: { reconnect: true } })(config),
    id: `local-${address}`,
    name,
  })),
);

/// Mobile and desktop wallets by QR code. Needs a free project id from
/// https://cloud.reown.com; without one the option is simply not offered.
const walletConnectProjectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;
const walletConnectConnectors: CreateConnectorFn[] = walletConnectProjectId
  ? [
      walletConnect({
        projectId: walletConnectProjectId,
        metadata: {
          name: "Squid Swap",
          description: "Kraked Captains on Ink",
          url: typeof window === "undefined" ? "https://localhost" : window.location.origin,
          icons: [],
        },
        qrModalOptions: { themeMode: "dark" },
      }),
    ]
  : [];

/// The Swap tab always trades on Ink mainnet (LI.FI has no testnet), so it is
/// configured next to the site's own chain. NEXT_PUBLIC_INK_RPC overrides its
/// RPC: a paid endpoint in production, or an anvil fork of Ink for testing.
const inkRpc = process.env.NEXT_PUBLIC_INK_RPC;
const swapChain: Chain = inkRpc ? { ...ink, rpcUrls: { default: { http: [inkRpc] } } } : ink;
// A local fork of Ink mainnet is both chains at once, on the fork's RPC.
const siteChains = chain.id === ink.id ? [inkRpc && !isLocal ? swapChain : chain] : [chain, swapChain];
// The Bridge sends from these networks too (public RPCs: only the wallet's
// transaction and a receipt wait go through them).
const chains = [...siteChains, ...BRIDGE_WAGMI_CHAINS] as unknown as [Chain, ...Chain[]];

export const wagmiConfig = createConfig({
  chains,
  // Safe first: inside the Safe app it is the account to reconnect to.
  connectors: [safeConnector, ...(isLocal ? localConnectors : []), injected(), ...walletConnectConnectors],
  transports: Object.fromEntries(chains.map((c) => [c.id, http()])),
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
