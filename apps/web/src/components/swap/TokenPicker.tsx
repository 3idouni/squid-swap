"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { erc20Abi, isAddress, type Address } from "viem";
import { useAccount, useBalance, useReadContracts } from "wagmi";
import { isTrusted, lookupToken, NATIVE, SWAP_CHAIN, useTokens, type Token } from "@/lib/lifi";
import { Portal } from "../Portal";
import { fmt, shortAddress } from "@/lib/format";

const SHOWN = 60;
const RECENT_KEY = "squid.recentTokens";

export function TokenLogo({ t, size = 24 }: { t: Pick<Token, "symbol" | "logoURI">; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (!t.logoURI || broken) {
    return (
      <span className="token-logo token-logo-empty" style={{ width: size, height: size }} aria-hidden>
        {t.symbol.slice(0, 1)}
      </span>
    );
  }
  return (
    // Logos come from many hosts (LI.FI's list); next/image would need each one allowlisted.
    // eslint-disable-next-line @next/next/no-img-element
    <img className="token-logo" src={t.logoURI} alt="" width={size} height={size} onError={() => setBroken(true)} />
  );
}

/// Recently picked tokens, per browser only (a convenience, never trusted:
/// the picker re-resolves each address against the current token list).
function readRecent(chainId: number): string[] {
  try {
    const all = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "{}") as Record<string, string[]>;
    return Array.isArray(all[chainId]) ? all[chainId].slice(0, 6) : [];
  } catch {
    return [];
  }
}
export function rememberToken(chainId: number, address: string) {
  try {
    const all = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "{}") as Record<string, string[]>;
    const list = [address.toLowerCase(), ...(all[chainId] ?? []).filter((a) => a !== address.toLowerCase())].slice(0, 6);
    localStorage.setItem(RECENT_KEY, JSON.stringify({ ...all, [chainId]: list }));
  } catch {
    /* storage unavailable: no recents */
  }
}

/// Search Ink's tokens by symbol, name or address. With no search, only the
/// pinned and LI.FI-verified tokens are listed; anything else needs a search
/// or its address, and is marked unverified. Balances are read on-chain for
/// the rows shown.
export function TokenPicker({
  onPick,
  onClose,
  selected,
}: {
  onPick: (t: Token) => void;
  onClose: () => void;
  selected?: Address;
}) {
  const tokens = useTokens();
  const { address: account } = useAccount();
  const [query, setQuery] = useState("");
  const [lookup, setLookup] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const [recent, setRecent] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => setRecent(readRecent(SWAP_CHAIN.id)), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    // Phones: do not pop the keyboard over the list on open.
    if (window.matchMedia("(min-width: 641px)").matches) input.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const q = query.trim().toLowerCase();
  const matches = useMemo(() => {
    const list = tokens.data ?? [];
    if (!q) return list.filter(isTrusted);
    if (isAddress(q)) return list.filter((t) => t.address.toLowerCase() === q);
    const starts = list.filter((t) => t.symbol.toLowerCase().startsWith(q));
    const rest = list.filter((t) => !t.symbol.toLowerCase().startsWith(q) && t.name.toLowerCase().includes(q));
    return [...starts, ...rest];
  }, [tokens.data, q]);
  const shown = matches.slice(0, SHOWN);

  const native = useBalance({ address: account, chainId: SWAP_CHAIN.id, query: { enabled: !!account } });
  const erc20s = shown.filter((t) => t.address !== NATIVE);
  const balances = useReadContracts({
    contracts: erc20s.map((t) => ({ address: t.address, abi: erc20Abi, functionName: "balanceOf" as const, args: [account!], chainId: SWAP_CHAIN.id })),
    query: { enabled: !!account && erc20s.length > 0, refetchInterval: 20_000 },
  });
  const balanceOf = (t: Token): bigint | undefined => {
    if (!account) return undefined;
    if (t.address === NATIVE) return native.data?.value;
    const i = erc20s.indexOf(t);
    const r = balances.data?.[i];
    return r?.status === "success" ? (r.result as bigint) : undefined;
  };

  const recentTokens = recent
    .map((a) => tokens.data?.find((t) => t.address.toLowerCase() === a))
    .filter((t): t is Token => !!t);

  function choose(t: Token) {
    rememberToken(SWAP_CHAIN.id, t.address);
    onPick(t);
  }

  async function pickByAddress() {
    setLookup({ busy: true });
    try {
      choose(await lookupToken(q));
    } catch (e) {
      setLookup({ busy: false, error: e instanceof Error ? e.message : "Token not found on Ink." });
    }
  }

  return (
    <Portal>
      <div className="modal-backdrop" onClick={onClose}>
        <div className="modal" role="dialog" aria-modal="true" aria-label="Select a token" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <h2>Select a token</h2>
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>
          <input
            ref={input}
            className="input"
            placeholder="Search name, symbol or paste an address"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLookup({ busy: false });
            }}
          />
          {!q && recentTokens.length > 0 && (
            <div>
              <div className="small muted" style={{ marginBottom: 6 }}>
                Recent
              </div>
              <div className="recent">
                {recentTokens.map((t) => (
                  <button key={t.address} className={t.address === selected ? "chip active" : "chip"} onClick={() => choose(t)}>
                    <TokenLogo t={t} size={20} />
                    {t.symbol}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="token-list" role="listbox" aria-label="Tokens">
            {tokens.isLoading &&
              Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="token-row" aria-hidden>
                  <span className="skel" style={{ width: 30, height: 30, minWidth: 0, borderRadius: "50%" }} />
                  <span className="token-row-text">
                    <span className="skel" style={{ width: 60 }} />
                    <span className="skel" style={{ width: 120, marginTop: 4, height: 10 }} />
                  </span>
                </div>
              ))}
            {tokens.isError && <p className="tx tx-error">Could not load the token list.</p>}
            {shown.map((t) => {
              const bal = balanceOf(t);
              const isSel = t.address === selected;
              return (
                <button
                  key={t.address}
                  className={isSel ? "token-row selected" : "token-row"}
                  role="option"
                  aria-selected={isSel}
                  onClick={() => choose(t)}
                >
                  <TokenLogo t={t} size={32} />
                  <span className="token-row-text">
                    <span className="row" style={{ gap: 6 }}>
                      <strong>{t.symbol}</strong>
                      {!isTrusted(t) && <span className="badge badge-warn">Unverified</span>}
                    </span>
                    <span className="small muted">
                      {t.name} · {t.address === NATIVE ? "native" : shortAddress(t.address)}
                    </span>
                  </span>
                  {bal !== undefined && bal > 0n && <span className="token-row-bal">{fmt(bal, 4, t.decimals)}</span>}
                </button>
              );
            })}
            {tokens.data && matches.length > SHOWN && <p className="small muted">{matches.length - SHOWN} more. Refine the search.</p>}
            {tokens.data && matches.length === 0 && isAddress(q) && (
              <div className="stack">
                <p className="small muted">Not in LI.FI&apos;s list. Look it up on Ink?</p>
                <button className="btn btn-small" disabled={lookup.busy} onClick={pickByAddress}>
                  {lookup.busy ? "Looking up…" : `Use ${shortAddress(q)}`}
                </button>
                {lookup.error && <p className="tx tx-error">{lookup.error}</p>}
              </div>
            )}
            {tokens.data && matches.length === 0 && !isAddress(q) && <p className="small muted">No token matches.</p>}
          </div>
          {!q && <p className="small muted" style={{ margin: 0 }}>Verified tokens shown. Search to see all {tokens.data?.length ?? ""} Ink tokens.</p>}
        </div>
      </div>
    </Portal>
  );
}
