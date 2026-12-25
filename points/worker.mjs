// Trident points worker: indexes every 5 minutes, serves the read API.
// Settings: wrangler.jsonc (vars) and TRIDENT.md §5.
import { configFromEnv } from "./src/config.mjs";
import { runIndexer } from "./src/indexer.mjs";
import { computeAll } from "./src/engine.mjs";
import { handle } from "./src/api.mjs";

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(tick(env));
  },
  async fetch(req, env) {
    // Private for now (owner, 2026-12-24): only the site's own worker, which
    // calls it by this name behind the password, gets an answer. No public
    // address has this name.
    if (env.SITE_PUBLIC !== "yes" && new URL(req.url).hostname !== "points.internal")
      return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
    try {
      return await handle(req, env.DB, configFromEnv(env));
    } catch (e) {
      console.error(e);
      return new Response(JSON.stringify({ error: "server error" }), { status: 500, headers: { "content-type": "application/json" } });
    }
  },
};

async function tick(env) {
  const cfg = configFromEnv(env);
  const report = await runIndexer(env.DB, cfg);
  const scored = await computeAll(env.DB, cfg);
  console.log(JSON.stringify({ report, scored }));
}
