// Refuses a site whose server would run code with a published hole.
// InkyPump, 2026-11-25: remote code execution through an outdated Next.js
// gave the attacker the server, then its admin keys, then contract upgrades.
//
// Blocks on any advisory filed against the server runtime itself (Next.js,
// React, OpenNext) and on any critical advisory anywhere in the production
// dependencies. Fails closed when npm audit cannot run. cf-build runs it
// before every build; SQUID_SKIP_AUDIT=1 overrides, for an emergency fix only.
//   npm run audit:server [-- <another project folder>]
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const SERVER_RUNTIME = ["next", "react", "react-dom", "react-server-dom-webpack", "@opennextjs/cloudflare", "@opennextjs/aws"];

export function auditGuard(dir) {
  if (process.env.SQUID_SKIP_AUDIT === "1") {
    console.warn("audit-guard: SQUID_SKIP_AUDIT=1, dependency audit skipped.");
    return true;
  }
  const args = ["audit", "--omit=dev", "--json"];
  // Under \`npm run\`, npm_execpath is npm's own CLI, so no shell is needed.
  const run = process.env.npm_execpath
    ? spawnSync(process.execPath, [process.env.npm_execpath, ...args], { encoding: "utf8", cwd: dir })
    : spawnSync("npm", args, { encoding: "utf8", cwd: dir, shell: process.platform === "win32" });
  let report;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    console.error("audit-guard: npm audit did not run (offline?). Refusing without it; SQUID_SKIP_AUDIT=1 overrides.");
    return false;
  }
  const blocking = [];
  for (const [name, v] of Object.entries(report.vulnerabilities ?? {})) {
    for (const a of v.via.filter((x) => typeof x === "object")) {
      if (SERVER_RUNTIME.includes(name) || a.severity === "critical") {
        blocking.push(`  ${a.severity} ${name} ${a.range}: ${a.title}`);
      }
    }
  }
  if (blocking.length) {
    console.error(`audit-guard: ${dir} would run code with known holes. Update first:\n${blocking.join("\n")}`);
    return false;
  }
  console.log("audit-guard: clean for the server runtime (Next.js, React, OpenNext) and for critical issues.");
  return true;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(auditGuard(process.argv[2] ?? process.cwd()) ? 0 : 1);
}
