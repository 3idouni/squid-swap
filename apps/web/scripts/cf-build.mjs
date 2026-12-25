// Builds the Cloudflare worker (OpenNext) for the live site.
//
// Both `next build` and OpenNext read .env.local, and OpenNext copies what it
// reads into the worker. .env.local holds the LI.FI API key and the local
// fork settings, so it is moved aside for the build and always put back.
// Public settings come from .env.production; secrets from Cloudflare.
//
// `--site test` builds the mainnet test site instead (npm run cf:deploy:test):
// NEXT_PUBLIC_NETWORK=ink-test and the addresses of the throwaway test stack,
// read from contracts/deployments/ink-57073-test.json.
import { existsSync, readFileSync, readdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { auditGuard } from "./audit-guard.mjs";

const site = process.argv.includes("--site") ? process.argv[process.argv.indexOf("--site") + 1] : "main";
if (site !== "main" && site !== "test") {
  console.error(`cf-build: unknown --site ${site} (main or test)`);
  process.exit(1);
}
const TEST_DEPLOYMENT = join("..", "..", "contracts", "deployments", "ink-57073-test.json");
/// Optional: the launchpad's test deployment, shown on the test site only.
const TEST_LAUNCHPAD = join("..", "..", "contracts", "deployments", "ink-57073-test-launchpad.json");
let testDeployment;
if (site === "test") {
  if (!existsSync(TEST_DEPLOYMENT)) {
    console.error(`cf-build: ${TEST_DEPLOYMENT} not found. Deploy the test stack first (LAUNCH.md, test deployment).`);
    process.exit(1);
  }
  testDeployment = JSON.parse(readFileSync(TEST_DEPLOYMENT, "utf8"));
  if (testDeployment.chainId !== 57073) {
    console.error(`cf-build: ${TEST_DEPLOYMENT} is for chain ${testDeployment.chainId}, not Ink mainnet.`);
    process.exit(1);
  }
}

const LOCAL = ".env.local";
const HIDDEN = ".env.local.cf-build-hidden";

// A previous build that crashed may have left the file hidden.
if (existsSync(HIDDEN) && !existsSync(LOCAL)) renameSync(HIDDEN, LOCAL);

// Values from .env.local that must not show up in the worker: the key, the
// Ink fork RPC and the local deployment's addresses.
const localEnv = existsSync(LOCAL) ? readFileSync(LOCAL, "utf8") : "";
const value = (k) => localEnv.match(new RegExp(`^${k}=(.+)$`, "m"))?.[1]?.trim();
const leaks = [
  ["the LI.FI API key", value("LIFI_API_KEY")],
  ["the local Ink RPC", value("NEXT_PUBLIC_INK_RPC")],
  ["the local launchpad", value("NEXT_PUBLIC_LAUNCHPAD")?.match(/"factory":\s*"(0x[0-9a-fA-F]{40})"/)?.[1]],
  ["the local deployment", value("NEXT_PUBLIC_DEPLOYMENT")?.match(/"captain":\s*"(0x[0-9a-fA-F]{40})"/)?.[1]],
].filter(([, v]) => v);

// Refuse to build on a framework with a published hole (scripts/audit-guard.mjs).
if (!auditGuard(process.cwd())) process.exit(1);

let status = 1;
const hid = existsSync(LOCAL);
if (hid) renameSync(LOCAL, HIDDEN);
try {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("NEXT_PUBLIC_") || k.startsWith("LIFI_")) delete env[k];
  // Values already in the environment win over .env.production.
  if (site === "test") {
    env.NEXT_PUBLIC_NETWORK = "ink-test";
    env.NEXT_PUBLIC_DEPLOYMENT = JSON.stringify(testDeployment);
    if (existsSync(TEST_LAUNCHPAD)) env.NEXT_PUBLIC_LAUNCHPAD = JSON.stringify(JSON.parse(readFileSync(TEST_LAUNCHPAD, "utf8")));
  }
  const cli = join("node_modules", "@opennextjs", "cloudflare", "dist", "cli", "index.js");
  status = spawnSync(process.execPath, [cli, "build"], { stdio: "inherit", env }).status ?? 1;
} finally {
  if (hid) renameSync(HIDDEN, LOCAL);
}
if (status !== 0) process.exit(status);

// Refuse to leave a worker behind that carries the key or local settings.
function scan(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) scan(p);
    else if (/\.(m?js|json|html|txt|map|rsc|meta)$/.test(name)) {
      const text = readFileSync(p, "utf8");
      const hit = leaks.find(([, v]) => text.includes(v));
      if (hit) {
        console.error(`\ncf-build: ${p} contains ${hit[0]}. Not safe to deploy.`);
        process.exit(1);
      }
    }
  }
}
scan(".open-next");
console.log(`\ncf-build: ${site} site built; worker checked (${leaks.length} local values), none inside.`);
