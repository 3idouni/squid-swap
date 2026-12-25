// What Cloudflare runs: the site built by OpenNext, behind the lock (gate.mjs),
// plus the launch applications (applications.mjs).
import site from "./.open-next/worker.js";
import { withGate } from "./gate.mjs";
import { applications, purge } from "./applications.mjs";

export * from "./.open-next/worker.js";
export default {
  ...withGate(site, (request, env) => applications(request, env)),
  scheduled: (_event, env) => purge(env),
};
