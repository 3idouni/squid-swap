// Turn raw logs into the records Trident points are made from. Pure: no I/O.
import { decodeAbiParameters } from "viem";
import { TOPIC } from "./config.mjs";

const addr = (topic) => `0x${topic.slice(26)}`.toLowerCase();
const num = (h) => Number(BigInt(h));

/// Squid's share of a LI.FI fee log, or undefined if Squid got nothing.
/// FeeForwarder: FeesForwarded(token indexed, (recipient, amount)[]) pays
/// each recipient now; Squid's share is what goes to the fee wallet.
/// FeeCollector: FeesCollected(token indexed, integrator indexed,
/// integratorFee, lifiFee) holds integratorFee for the fee wallet.
export function decodeLifiFee(log, feeWallet) {
  if (!feeWallet) return undefined;
  const t0 = log.topics[0];
  const token = addr(log.topics[1]);
  let amount = 0n;
  if (t0 === TOPIC.FeesForwarded) {
    const [dist] = decodeAbiParameters([{ type: "tuple[]", components: [{ type: "address" }, { type: "uint256" }] }], log.data);
    for (const [to, amt] of dist) if (to.toLowerCase() === feeWallet) amount += amt;
  } else if (t0 === TOPIC.FeesCollected) {
    if (addr(log.topics[2]) !== feeWallet) return undefined;
    const [integratorFee] = decodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], log.data);
    amount = integratorFee;
  } else return undefined;
  if (amount === 0n) return undefined;
  return { token, amount };
}

/// Harbour fee: FeeTaken(poolId indexed, swapper indexed, feeBps, total,
/// toPlunder, toLp, toDonation, toCreator). Amounts are in WETH.
export function decodeFeeTaken(log) {
  const [feeBps, total, toPlunder] = decodeAbiParameters(
    [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }],
    log.data,
  );
  return { payer: addr(log.topics[2]), feeBps: Number(feeBps), total, toPlunder };
}

/// Captain events that decide who holds anchored captains:
///   Anchored(id indexed, owner indexed) on Captain404
///   Transfer(from indexed, to indexed, id indexed) on the CaptainMirror
export function decodeCaptainEvent(log, { captain, mirror }) {
  const a = log.address.toLowerCase();
  if (a === captain && log.topics[0] === TOPIC.Anchored) return { kind: "anchor", id: num(log.topics[1]), owner: addr(log.topics[2]) };
  if (a === captain && log.topics[0] === TOPIC.Launched) {
    const [ts] = decodeAbiParameters([{ type: "uint256" }], log.data);
    return { kind: "launched", time: Number(ts) };
  }
  if (a === mirror && log.topics[0] === TOPIC.Transfer && log.topics.length === 4)
    return { kind: "move", from: addr(log.topics[1]), owner: addr(log.topics[2]), id: num(log.topics[3]) };
  return undefined;
}

/// Swap or Bridge, for the breakdown only (both earn the same per $ of fee).
/// A fee on another chain is always a bridge into or out of Ink; on Ink it's
/// a bridge when LI.FI started a cross-chain transfer in the same transaction.
export function featureOf(chain, receipt, ink) {
  if (chain !== ink) return "bridge";
  return receipt.logs.some((l) => l.topics[0] === TOPIC.LiFiTransferStarted) ? "bridge" : "swap";
}
