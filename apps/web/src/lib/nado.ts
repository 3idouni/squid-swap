"use client";

import { useMemo, useState } from "react";
import { createNadoClient, subaccountToHex, type NadoClient } from "@nadohq/client";
import { createPublicClient, createWalletClient, http, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ink, inkSepolia } from "viem/chains";
import { useAccount, useWalletClient } from "wagmi";
import { network } from "./network";

/// Storms talks to Nado directly: mainnet on Ink, Nado's testnet (Ink
/// Sepolia, api.test.nado.xyz) everywhere else, the local fork included. The
/// mainnet test site uses Nado mainnet.
const nadoMainnet = network === "ink" || network === "ink-test";
export const nadoEnv = nadoMainnet ? "inkMainnet" : "inkTestnet";
export const nadoChain = nadoMainnet ? ink : inkSepolia;
export const SUBACCOUNT = "default";
export const QUOTE_PRODUCT_ID = 0; // USDT0
export const QUOTE_DECIMALS = 6;
/// Builder ID 0 until Nado registers Squid (plan §7): valid, and pays no builder fee.
export const BUILDER = undefined;

/// Plan §4: the nine wrapped xStocks plus ETH and BTC, spot only.
export const STORM_MARKETS: { productId: number; name: string; ticker: string }[] = [
  { productId: 117, name: "S&P 500", ticker: "SPY" },
  { productId: 115, name: "Nasdaq 100", ticker: "QQQ" },
  { productId: 153, name: "Nvidia", ticker: "NVDA" },
  { productId: 143, name: "Apple", ticker: "AAPL" },
  { productId: 151, name: "Microsoft", ticker: "MSFT" },
  { productId: 145, name: "Amazon", ticker: "AMZN" },
  { productId: 147, name: "Alphabet", ticker: "GOOGL" },
  { productId: 149, name: "Meta", ticker: "META" },
  { productId: 155, name: "Tesla", ticker: "TSLA" },
  { productId: 3, name: "Ether", ticker: "ETH" },
  { productId: 1, name: "Bitcoin", ticker: "BTC" },
];

let readClient: NadoClient | null = null;
const nadoPublicClient = createPublicClient({ chain: nadoChain, transport: http() }) as PublicClient;

/// A read-only client for market data, shared across the page.
export function nadoRead(): NadoClient {
  readClient ??= createNadoClient({ chainEnv: nadoEnv, clientType: "squid-swap" }, { publicClient: nadoPublicClient });
  return readClient;
}

/// The connected wallet's client. With 1-click trading on, engine requests
/// are signed by the linked signer key, which lives only in this tab's memory:
/// it is re-derived from one wallet signature per visit (Nado's own scheme),
/// so nothing is ever stored.
export function useNado() {
  const { address } = useAccount();
  const { data: walletClient } = useWalletClient();
  const [linkedKey, setLinkedKey] = useState<`0x${string}` | null>(null);

  // Signed by the wallet itself: deposits, withdrawals, linking the signer.
  const ownerClient = useMemo(
    () =>
      walletClient
        ? // Nado's types want a narrower wallet client than wagmi's.
          createNadoClient({ chainEnv: nadoEnv, clientType: "squid-swap" }, { publicClient: nadoPublicClient, walletClient: walletClient as never })
        : null,
    [walletClient],
  );
  // Orders and cancels: signed by the linked key when 1-click is on.
  const client = useMemo(() => {
    if (!walletClient || !linkedKey) return ownerClient;
    const linkedSignerWalletClient = createWalletClient({ account: privateKeyToAccount(linkedKey), chain: nadoChain, transport: http() });
    return createNadoClient(
      { chainEnv: nadoEnv, clientType: "squid-swap" },
      { publicClient: nadoPublicClient, walletClient: walletClient as never, linkedSignerWalletClient: linkedSignerWalletClient as never },
    );
  }, [walletClient, linkedKey, ownerClient]);

  const subaccount = address ? { subaccountOwner: address, subaccountName: SUBACCOUNT } : null;

  /// Derives the standard linked signer and links it unless it already is.
  async function enableOneClick(): Promise<void> {
    if (!ownerClient || !address) throw new Error("Connect a wallet first.");
    const { privateKey, account } = await ownerClient.subaccount.createStandardLinkedSigner(SUBACCOUNT);
    const current = await ownerClient.subaccount.getSubaccountLinkedSignerWithRateLimit({
      subaccount: { subaccountOwner: address, subaccountName: SUBACCOUNT },
    });
    if (current.signer.toLowerCase() !== account.address.toLowerCase()) {
      await ownerClient.subaccount.linkSigner({
        subaccountName: SUBACCOUNT,
        signer: subaccountToHex({ subaccountOwner: account.address, subaccountName: SUBACCOUNT }),
      });
    }
    setLinkedKey(privateKey as `0x${string}`);
  }

  /// Unlinks on Nado (signer = zero) and forgets the key.
  async function revokeOneClick(): Promise<void> {
    if (!ownerClient) return;
    setLinkedKey(null);
    await ownerClient.subaccount.linkSigner({
      subaccountName: SUBACCOUNT,
      signer: subaccountToHex({ subaccountOwner: "0x0000000000000000000000000000000000000000", subaccountName: "" }),
    });
  }

  return { client, ownerClient, address, subaccount, oneClick: linkedKey !== null, enableOneClick, revokeOneClick };
}
