"use client";

import { useState } from "react";
import BigNumber from "bignumber.js";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { NadoClient } from "@nadohq/client";
import type { Address, Hash } from "viem";
import { usePublicClient } from "wagmi";
import { AmountInput } from "@/components/AmountInput";
import { isLocal } from "@/lib/network";
import { QUOTE_DECIMALS, QUOTE_PRODUCT_ID, STORM_MARKETS, SUBACCOUNT } from "@/lib/nado";
import { nadoError, num, quoteBalance, useNadoBalances, X18 } from "./useStorms";

const UNIT6 = new BigNumber(10).pow(QUOTE_DECIMALS);

export function Account({
  owner,
  ownerClient,
  oneClick,
  enableOneClick,
  revokeOneClick,
}: {
  owner: Address;
  ownerClient: NadoClient | null;
  oneClick: boolean;
  enableOneClick: () => Promise<void>;
  revokeOneClick: () => Promise<void>;
}) {
  const balances = useNadoBalances(owner);
  const queryClient = useQueryClient();
  const publicClient = usePublicClient();
  const [amount, setAmount] = useState("");
  const [state, setState] = useState<{ busy: boolean; msg?: string; ok?: boolean }>({ busy: false });

  const wallet = useQuery({
    queryKey: ["nado", "wallet-usdt0", owner],
    enabled: !!ownerClient,
    queryFn: async () => {
      const [balance, allowance] = await Promise.all([
        ownerClient!.spot.getTokenWalletBalance({ address: owner, productId: QUOTE_PRODUCT_ID }),
        ownerClient!.spot.getTokenAllowance({ address: owner, productId: QUOTE_PRODUCT_ID }),
      ]);
      return { balance: new BigNumber(balance.toString()), allowance };
    },
    refetchInterval: 8_000,
  });

  const usdt = quoteBalance(balances.data);
  const amt = new BigNumber(amount || NaN);
  const raw = amt.isFinite() && amt.gt(0) ? amt.times(UNIT6).integerValue(BigNumber.ROUND_DOWN) : undefined;
  const holdings = STORM_MARKETS.map((m) => ({ m, amount: balances.data?.get(m.productId)?.div(X18) })).filter(
    (h) => h.amount && !h.amount.isZero(),
  );

  async function run(label: string, fn: () => Promise<void>) {
    setState({ busy: true });
    try {
      await fn();
      setState({ busy: false, ok: true, msg: label });
      setAmount("");
      await queryClient.invalidateQueries({ queryKey: ["nado"] });
    } catch (e) {
      setState({ busy: false, ok: false, msg: nadoError(e) });
    }
  }

  async function wait(hash: Hash) {
    await publicClient!.waitForTransactionReceipt({ hash });
  }

  const deposit = () =>
    run("Deposited. Nado credits it after a few confirmations.", async () => {
      if (!ownerClient || !raw) return;
      if (wallet.data && wallet.data.allowance.lt(raw)) {
        await wait((await ownerClient.spot.approveAllowance({ productId: QUOTE_PRODUCT_ID, amount: raw.toFixed() })) as Hash);
      }
      await wait((await ownerClient.spot.deposit({ subaccountName: SUBACCOUNT, productId: QUOTE_PRODUCT_ID, amount: raw.toFixed() })) as Hash);
    });

  const withdraw = () =>
    run("Withdrawal sent. It reaches your wallet once Nado settles it.", async () => {
      if (!ownerClient || !raw) return;
      await ownerClient.spot.withdraw({ subaccountName: SUBACCOUNT, productId: QUOTE_PRODUCT_ID, amount: raw.toFixed(), spotLeverage: false });
    });

  return (
    <div className="stack">
      <div className="stats">
        <div className="stat">
          <div className="stat-label">USDT0 on Nado</div>
          <div className="stat-value">{num(usdt)}</div>
        </div>
        <div className="stat">
          <div className="stat-label">USDT0 in wallet</div>
          <div className="stat-value">{wallet.data ? num(wallet.data.balance.div(UNIT6)) : "…"}</div>
        </div>
      </div>

      {holdings.length > 0 && (
        <table className="table">
          <tbody>
            {holdings.map(({ m, amount }) => (
              <tr key={m.productId}>
                <td>
                  {m.ticker} <span className="muted small">{m.name}</span>
                </td>
                <td className="num">{num(amount, 6)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="field">
        <div className="field-top">
          <span>Deposit or withdraw</span>
        </div>
        <div className="field-main">
          <AmountInput value={amount} onValue={setAmount} aria-label="USDT0 amount" />
          <span className="unit">USDT0</span>
        </div>
      </div>
      {isLocal && (
        <div className="notice notice-warn small">
          Local fork: deposits and withdrawals are on-chain, and Nado&apos;s testnet cannot see this fork. Use a real Ink
          Sepolia wallet to test them.
        </div>
      )}
      <div className="row">
        <button className="btn btn-primary" disabled={!raw || state.busy || isLocal} onClick={deposit}>
          Deposit
        </button>
        <button className="btn" disabled={!raw || state.busy || isLocal || !usdt || amt.gt(usdt)} onClick={withdraw}>
          Withdraw
        </button>
      </div>
      <p className="small muted">Nado charges a small fixed fee on withdrawals.</p>

      <div className="card" style={{ padding: 14 }}>
        <div className="row">
          <strong>1-click trading</strong>
          <span className="spacer" />
          {oneClick ? (
            <button className="btn btn-small" disabled={state.busy} onClick={() => run("1-click trading is off.", revokeOneClick)}>
              Turn off
            </button>
          ) : (
            <button
              className="btn btn-small btn-primary"
              disabled={state.busy || !usdt || usdt.lt(5)}
              onClick={() => run("1-click trading is on for this visit.", enableOneClick)}
            >
              Turn on
            </button>
          )}
        </div>
        <p className="small muted" style={{ marginTop: 6 }}>
          One signature links a trading key to your Nado account, so orders need no wallet pop-up. The key is derived from
          that signature and kept only in this tab; it can trade but never withdraw anywhere except your wallet. Needs 5
          USDT0 on Nado.
        </p>
      </div>
      {state.msg && <p className={`tx ${state.ok ? "tx-done" : "tx-error"}`}>{state.msg}</p>}
    </div>
  );
}
