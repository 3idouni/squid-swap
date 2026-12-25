"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useAccount, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { chain, explorerAddress } from "@/lib/network";
import { SWAP_CHAIN } from "@/lib/lifi";
import { shortAddress } from "@/lib/format";
import { inSafeFrame } from "@/lib/safe";
import { AddressAvatar, Icon } from "./brand";
import { toast } from "./Toasts";

/// Opens the wallet menu in the header from anywhere ("Connect wallet" CTAs).
export function openConnect() {
  window.dispatchEvent(new Event("squid:connect"));
}

/// The chain a page trades on. Swap always runs on Ink mainnet, even when
/// the rest of the site is on a testnet or the local fork; Bridge picks its
/// own source chain, so it expects nothing here.
function useExpectedChain() {
  const path = usePathname();
  if (path.startsWith("/bridge")) return null;
  return path === "/swap" ? SWAP_CHAIN : chain;
}

function useClickAway(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && close();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
  return ref;
}

/// Which network this page runs on, and a one-click switch when the wallet
/// is elsewhere. Squid Swap is Ink-only by design: this is an indicator, not
/// a chooser.
export function NetworkIndicator() {
  const { isConnected, chainId, chain: walletChain, connector } = useAccount();
  const { switchChain, isPending } = useSwitchChain();
  const expected = useExpectedChain();

  if (!expected) {
    // Bridge: show where the wallet is now.
    return (
      <span className="net" title="Your wallet's network">
        <span className="net-dot" />
        <span className="net-label">{isConnected ? (walletChain?.name ?? `Chain ${chainId}`) : "Any network"}</span>
      </span>
    );
  }
  const wrong = isConnected && chainId !== expected.id;
  if (wrong && connector?.id !== "safe") {
    return (
      <button
        className="net net-warn"
        disabled={isPending}
        onClick={() =>
          switchChain(
            { chainId: expected.id },
            {
              onSuccess: () => toast({ kind: "ok", title: `Switched to ${expected.name}` }),
              onError: (e) => toast({ kind: "error", title: "Network not switched", body: e.message.split("\n")[0] }),
            },
          )
        }
        title={`Your wallet is on another network. Switch to ${expected.name}.`}
      >
        <span className="net-dot" />
        {isPending ? "Switching…" : <>Switch<span className="net-label">&nbsp;to {expected.name}</span></>}
      </button>
    );
  }
  return (
    <span className={wrong ? "net net-warn" : "net"} title={wrong ? `The Safe is not on ${expected.name}` : `Trading on ${expected.name}`}>
      <span className="net-dot" />
      <span className="net-label">{expected.name}</span>
    </span>
  );
}

/// A wallet extension or an in-app wallet browser injected a provider.
/// Only called once the menu is open, so never during server rendering.
function hasBrowserWallet() {
  return typeof window !== "undefined" && !!(window as { ethereum?: unknown }).ethereum;
}

export function ConnectButton() {
  const { address, isConnected, connector } = useAccount();
  const { connectors, connect, isPending } = useConnect();
  const { disconnect } = useDisconnect();
  const [open, setOpen] = useState(false);
  const expected = useExpectedChain();
  const close = () => setOpen(false);
  const ref = useClickAway(open, close);
  const path = usePathname();
  useEffect(close, [path]);
  useEffect(() => {
    const onAsk = () => setOpen(true);
    window.addEventListener("squid:connect", onAsk);
    return () => window.removeEventListener("squid:connect", onAsk);
  }, []);

  if (isConnected && address) {
    const isSafe = connector?.id === "safe";
    const explorer = explorerAddress(address);
    return (
      <div className="connect" ref={ref}>
        <button className="btn wallet-btn" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu" title={address}>
          <AddressAvatar address={address} />
          <span className="tabular">{isSafe ? `Safe ${shortAddress(address)}` : shortAddress(address)}</span>
        </button>
        {open && (
          <div className="menu" role="menu">
            <div className="menu-head">
              <div className="row">
                <AddressAvatar address={address} size={34} />
                <div>
                  <strong className="tabular">{shortAddress(address)}</strong>
                  <div className="small muted">{isSafe ? "Safe account" : `Connected with ${connector?.name ?? "wallet"}`}</div>
                </div>
              </div>
            </div>
            <Link className="menu-item" href="/portfolio" role="menuitem">
              <Icon.wallet /> Portfolio
            </Link>
            <button
              className="menu-item"
              role="menuitem"
              onClick={() => {
                navigator.clipboard?.writeText(address).then(
                  () => toast({ kind: "ok", title: "Address copied" }),
                  () => toast({ kind: "error", title: "Could not copy the address" }),
                );
                close();
              }}
            >
              <Icon.copy /> Copy address
            </button>
            {explorer && (
              <a className="menu-item" href={explorer} target="_blank" rel="noreferrer" role="menuitem">
                <Icon.external /> View on explorer
              </a>
            )}
            {/* Inside the Safe app the account is the Safe: it cannot disconnect from here. */}
            {!isSafe && (
              <button
                className="menu-item danger"
                role="menuitem"
                onClick={() => {
                  disconnect();
                  close();
                }}
              >
                <Icon.logout /> Disconnect
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="connect" ref={ref}>
      <button className="btn btn-primary wallet-btn disconnected" onClick={() => setOpen(!open)} disabled={isPending} aria-haspopup="menu">
        {isPending ? (
          <>
            <span className="spin" /> Connecting…
          </>
        ) : (
          <>
            Connect<span className="hide-xs">&nbsp;wallet</span>
          </>
        )}
      </button>
      {open && (
        <div className="menu" role="menu">
          <div className="menu-head">
            <strong>Connect a wallet</strong>
            <div className="small muted">Squid Swap never holds your funds.</div>
          </div>
          {!hasBrowserWallet() && (
            <p className="small muted connect-hint">
              No wallet in this browser.{" "}
              {connectors.some((c) => c.id === "walletConnect")
                ? "Use WalletConnect to connect a phone wallet, or open this page in your wallet app's browser."
                : "Open this page in your wallet app's browser."}
            </p>
          )}
          {connectors
            .filter((c) => c.id !== "safe" || inSafeFrame())
            .filter((c) => !(c.type === "injected" && c.name === "Injected") || hasBrowserWallet())
            .map((c) => (
              <button
                key={c.uid}
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  connect(
                    { connector: c, ...(expected ? { chainId: expected.id } : {}) },
                    {
                      onSuccess: () => toast({ kind: "ok", title: "Wallet connected" }),
                      onError: (e) => toast({ kind: "error", title: "Not connected", body: e.message.split("\n")[0] }),
                    },
                  );
                  close();
                }}
              >
                {c.icon ? <img src={c.icon} alt="" width={22} height={22} style={{ borderRadius: 6 }} /> : <Icon.wallet />}
                {c.type === "injected" && c.name === "Injected" ? "Browser wallet" : c.name}
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
