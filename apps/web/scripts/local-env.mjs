// Points the site at the local anvil fork: writes .env.local from the JSON
// the Sepolia deploy script wrote (SQUID_DEPLOYMENT_JSON).
//   npm run local:env [-- path/to/deployment.json]
// If the launchpad was deployed on the same fork (SQUID_LAUNCHPAD_JSON, file
// local-<chainId>-launchpad.json), its pages are switched on too.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(process.argv[2] ?? path.join(here, "../../../contracts/deployments/local-763373.json"));
const deployment = JSON.parse(fs.readFileSync(source, "utf8"));

// Only the fork lines below are rewritten. Every other line (the LI.FI key
// and integrator, a WalletConnect id, the Ink RPC override, comments) is kept
// as it is: this file holds secrets that exist nowhere else.
const MANAGED = /^(NEXT_PUBLIC_NETWORK|NEXT_PUBLIC_LOCAL_RPC|NEXT_PUBLIC_LOCAL_BASE|NEXT_PUBLIC_DEPLOYMENT|NEXT_PUBLIC_LAUNCHPAD)=|^# Written by scripts\/local-env\.mjs/;
const envPath = path.join(here, "../.env.local");
const kept = fs.existsSync(envPath)
  ? fs.readFileSync(envPath, "utf8").split(/\r?\n/).filter((l) => l.trim() !== "" && !MANAGED.test(l))
  : [];

const launchpadFile = path.join(here, `../../../contracts/deployments/local-${deployment.chainId}-launchpad.json`);
const launchpad = fs.existsSync(launchpadFile) ? JSON.parse(fs.readFileSync(launchpadFile, "utf8")) : null;

const env = [
  "# Written by scripts/local-env.mjs. Local anvil fork only.",
  "NEXT_PUBLIC_NETWORK=local",
  "NEXT_PUBLIC_LOCAL_RPC=http://127.0.0.1:8545",
  // A fork of Ink mainnet (chain 57073) instead of Ink Sepolia.
  `NEXT_PUBLIC_LOCAL_BASE=${deployment.chainId === 57073 ? "ink" : "ink-sepolia"}`,
  `NEXT_PUBLIC_DEPLOYMENT=${JSON.stringify(deployment)}`,
  ...(launchpad ? [`NEXT_PUBLIC_LAUNCHPAD=${JSON.stringify(launchpad)}`] : []),
  ...kept,
  "",
].join("\n");
fs.writeFileSync(envPath, env);
console.log(`.env.local now points at chain ${deployment.chainId} (${path.relative(process.cwd(), source)})${launchpad ? " with the launchpad" : ""}`);
