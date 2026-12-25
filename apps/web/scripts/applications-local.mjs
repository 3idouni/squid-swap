// Launch applications on this computer, for the local fork: the same code as
// the worker (applications.mjs) with SQLite in place of Cloudflare's database.
//   npm run applications      (the site must run on localhost:3000)
import http from "node:http";
import { readFileSync } from "node:fs";
import { createPublicClient, http as rpc } from "viem";
import { applications } from "../applications.mjs";
import { localD1 } from "../../../points/src/sqlite-d1.mjs";

const local = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
const factory = local.match(/^NEXT_PUBLIC_LAUNCHPAD=.*"factory":\s*"(0x[0-9a-fA-F]{40})"/m)?.[1];
if (!factory) throw new Error("No launchpad in .env.local. Deploy it on the fork, then: npm run local:env");

const db = localD1(process.env.APPLICATIONS_DB ?? ":memory:");
try {
  await db.exec(readFileSync(new URL("../migrations/0001_applications.sql", import.meta.url), "utf8"));
} catch (e) {
  if (!/already exists/.test(e.message)) throw e; // a file kept from an earlier run
}
const env = { APPLICATIONS: db, APPLY_LIMIT: { limit: async () => ({ success: true }) }, LAUNCHPAD_FACTORY: factory };
const chain = createPublicClient({ transport: rpc("http://127.0.0.1:8545") });

http
  .createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const request = new Request(`http://localhost:8789${req.url}`, {
      method: req.method,
      headers: Object.entries(req.headers).filter(([, v]) => typeof v === "string"),
      ...(body.length ? { body } : {}),
    });
    const r = await applications(request, env, { host: "localhost:3000", chain });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(await r.text());
  })
  .listen(8789, "127.0.0.1", () => console.log(`applications for ${factory} on http://127.0.0.1:8789`));
