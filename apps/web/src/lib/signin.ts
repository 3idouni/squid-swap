/// What a wallet signs to send or read launch applications. Shared by the
/// site and its server (applications.mjs), which must build the same text.
/// It is a standard "Sign in with Ethereum" message (EIP-4361): it names the
/// site, so wallets warn when another site asks for it, and a signature given
/// elsewhere is refused here.
import { createSiweMessage } from "viem/siwe";
import type { Address } from "viem";

export const SIGN_IN_SECONDS = 3600;

export const signInMessage = (host: string, wallet: Address, time: number) =>
  createSiweMessage({
    domain: host,
    address: wallet,
    statement: "Sign in to the Squid launchpad. This is free and sends no transaction.",
    uri: `https://${host}/launch`,
    version: "1",
    chainId: 57073,
    // The server keeps no sessions: the time is what ends a sign-in.
    nonce: `squid${time}`,
    issuedAt: new Date(time * 1000),
    expirationTime: new Date((time + SIGN_IN_SECONDS) * 1000),
  });
