import { defineChain, type Address, type Chain } from "viem";
import { ink, inkSepolia } from "viem/chains";

export type Deployment = {
  chainId: number;
  deployBlock: number;
  poolManager: Address;
  weth: Address;
  captain: Address;
  mirror: Address;
  plunder: Address;
  hook: Address;
  router: Address;
  quoter: Address;
  lpVault: Address;
  tide: Address;
  seeder: Address;
  teamVesting: Address;
};

/// Published deployments. Every address goes in here only after it has been
/// read on-chain (plan §6, packages/config rule). Nothing is deployed yet.
const PUBLISHED: Record<number, Deployment | null> = {
  [ink.id]: null,
  [inkSepolia.id]: null,
};

/// The launchpad (LAUNCHPAD.md): its own contracts, deployed separately.
export type LaunchpadDeployment = {
  chainId: number;
  factory: Address;
  hook: Address;
  router: Address;
  quoter: Address;
};

/// While null, /launch only says "Coming soon" and the create and collection
/// pages do not exist. Same rule as PUBLISHED: an address goes in only after it has been read on-chain.
const PUBLISHED_LAUNCHPAD: Record<number, LaunchpadDeployment | null> = {
  [ink.id]: null,
  [inkSepolia.id]: null,
};

/// "ink-test": Ink mainnet with a throwaway test stack, for the separate test
/// site only (npm run cf:deploy:test). Its addresses come from
/// NEXT_PUBLIC_DEPLOYMENT, like the local fork's, never from PUBLISHED.
type Network = "ink" | "ink-sepolia" | "ink-test" | "local";
export const network: Network = (process.env.NEXT_PUBLIC_NETWORK as Network | undefined) ?? "ink";
export const isLocal = network === "local";
export const isTestStack = network === "ink-test";

/// The local anvil fork is of Ink Sepolia by default, or of Ink mainnet with
/// NEXT_PUBLIC_LOCAL_BASE=ink, to test what only exists there (LI.FI routes,
/// claiming rewards as stocks). scripts/local-env.mjs sets it.
const localBase = process.env.NEXT_PUBLIC_LOCAL_BASE === "ink" ? ink : inkSepolia;

const localChain = defineChain({
  ...localBase,
  name: `${localBase.name} (local fork)`,
  rpcUrls: { default: { http: [process.env.NEXT_PUBLIC_LOCAL_RPC ?? "http://127.0.0.1:8545"] } },
  blockExplorers: undefined,
});

export const chain: Chain = network === "local" ? localChain : network === "ink-sepolia" ? inkSepolia : ink;

/// Addresses from the build's environment: local fork and test site only.
function fromEnv<T extends { chainId: number }>(raw: string | undefined): T | null {
  if (!raw) return null;
  const parsed = JSON.parse(raw) as T;
  return parsed.chainId === chain.id ? parsed : null;
}

export const deployment: Deployment | null = isLocal || isTestStack ? fromEnv<Deployment>(process.env.NEXT_PUBLIC_DEPLOYMENT) : PUBLISHED[chain.id] ?? null;

export const launchpad: LaunchpadDeployment | null =
  isLocal || isTestStack ? fromEnv<LaunchpadDeployment>(process.env.NEXT_PUBLIC_LAUNCHPAD) : PUBLISHED_LAUNCHPAD[chain.id] ?? null;

/// Anvil's public dev accounts, used only on the local fork through wagmi's
/// mock connector (anvil signs for them). #0 deployed the stack, so it owns
/// everything and is NFT-exempt; #1 behaves like an ordinary buyer.
export const LOCAL_ACCOUNTS: { name: string; address: Address }[] = [
  { name: "Local buyer (anvil #1)", address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" },
  { name: "Local owner (anvil #0)", address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" },
];

export function explorerAddress(address: string): string | null {
  const base = chain.blockExplorers?.default.url;
  return base ? `${base}/address/${address}` : null;
}

export function explorerTx(hash: string): string | null {
  const base = chain.blockExplorers?.default.url;
  return base ? `${base}/tx/${hash}` : null;
}

export const OPENSEA_COLLECTION_URL: string | null = null; // set once the collection is listed
