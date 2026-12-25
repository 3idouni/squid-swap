// The private lock in front of the whole site (owner, 2026-12-24): nobody gets
// in without the password until the platform is finished.
//
// - It runs before everything: pages, API routes and static files
//   (`run_worker_first` in wrangler.jsonc).
// - It fails closed. No password set, or one under 12 characters: nobody
//   gets in. Only SITE_PUBLIC = "yes" in wrangler.jsonc opens the site.
// - The password is a Cloudflare secret, typed by the owner, never in the repo:
//     npx wrangler secret put SITE_PASSWORD
//   Changing it signs every device out.
// - Once in, the browser keeps a signed cookie for 30 days. The cookie holds
//   an expiry date and a signature, not the password.

const COOKIE = "__Host-squid";
const DAYS = 30;
const MIN_LENGTH = 12;
export const UNLOCK = "/__unlock";
/// Other addresses of the live site; they only send visitors to the domain.
const OLD_HOSTS = /^(www\.squidswap\.trade|squid-swap\.[a-z0-9-]+\.workers\.dev)$/;
const isLoopback = (h) => h === "localhost" || h === "127.0.0.1";

const enc = new TextEncoder();
async function sign(password, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/// Compares two signatures without stopping at the first difference.
function same(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function signedIn(request, password, now) {
  const raw = (request.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  const m = raw?.slice(COOKIE.length + 1).match(/^(\d{1,12})\.([0-9a-f]{64})$/);
  if (!m || Number(m[1]) <= now) return false;
  return same(m[2], await sign(password, `squid-gate|${m[1]}`));
}

/// Only a path on this site: never another address.
export function safeNext(next) {
  if (typeof next !== "string" || !/^\/(?![/\\])[\x21-\x5b\x5d-\x7e]*$/.test(next) || next.startsWith(UNLOCK)) return "/";
  return next;
}
const escape = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const HEADERS = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "strict-transport-security": "max-age=63072000; includeSubDomains",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

function lockedPage(next, message, status) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Private</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:#08080c;color:#f3f2f8;font:16px/1.5 system-ui,sans-serif}
form{width:100%;max-width:340px;display:grid;gap:14px;padding:26px;border:1px solid #2a2935;border-radius:20px;background:#121118}
h1{margin:0;font-size:22px}p{margin:0;color:#a5a3b5}label{display:grid;gap:6px;font-size:14px}
input{width:100%;padding:12px 14px;border:1px solid #393746;border-radius:12px;background:#0b0a10;color:inherit;font:inherit}
button{padding:12px;border:0;border-radius:999px;background:#f3f2f8;color:#0b0a10;font:inherit;font-weight:700;cursor:pointer}
input:focus-visible,button:focus-visible{outline:2px solid #a493ff;outline-offset:2px}.bad{color:#ffb4a8}</style></head><body>
<form method="post" action="${UNLOCK}"><h1>This site is private</h1><p>It is still being built.</p>
<input type="hidden" name="next" value="${escape(next)}">
<label>Password<input type="password" name="password" autocomplete="current-password" required autofocus></label>
${message ? `<p class="bad" role="alert">${escape(message)}</p>` : ""}<button>Enter</button></form></body></html>`;
  return new Response(html, { status, headers: { ...HEADERS, "content-type": "text/html; charset=utf-8" } });
}
const redirect = (to, status, extra = {}) => new Response(null, { status, headers: { ...HEADERS, location: to, ...extra } });

/// Returns a Response while the visitor is locked out, or null to let them in.
export async function gate(request, env, now = Math.floor(Date.now() / 1000)) {
  const url = new URL(request.url);
  // Never take a password over plain http.
  if (url.protocol === "http:" && !isLoopback(url.hostname)) {
    url.protocol = "https:";
    return redirect(url.href, 307);
  }
  if (OLD_HOSTS.test(url.hostname)) return redirect(`https://squidswap.trade${url.pathname}${url.search}`, 307);
  if (env.SITE_PUBLIC === "yes") return null;

  const password = env.SITE_PASSWORD;
  if (typeof password !== "string" || password.length < MIN_LENGTH)
    return lockedPage("/", `Closed: the owner has not set a password of at least ${MIN_LENGTH} characters yet.`, 503);

  if (url.pathname === UNLOCK) {
    if (request.method !== "POST") return redirect("/", 303);
    // Slows down guessing. Without the limiter nobody can sign in at all.
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    if (!env.GATE_LIMIT || !(await env.GATE_LIMIT.limit({ key: ip })).success)
      return lockedPage("/", "Too many tries. Wait a minute and try again.", 429);
    let form;
    try {
      form = await request.formData();
    } catch {
      return lockedPage("/", "Please try again.", 400);
    }
    const next = safeNext(form.get("next"));
    const given = String(form.get("password") ?? "").slice(0, 500);
    if (!same(await sign(password, "check|" + given), await sign(password, "check|" + password)))
      return lockedPage(next, "Wrong password.", 401);
    const until = now + DAYS * 86400;
    const cookie = `${COOKIE}=${until}.${await sign(password, `squid-gate|${until}`)}; Path=/; Max-Age=${DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`;
    return redirect(next, 303, { "set-cookie": cookie });
  }
  if (await signedIn(request, password, now)) return null;
  return lockedPage(safeNext(url.pathname + url.search), "", 401);
}

const POINTS = "/api/points/";
const APPLICATIONS = "/api/applications/";
/// Wraps the site's own worker: the lock, then the points data, the launch
/// applications (applications.mjs), static files and pages.
export function withGate(site, applications) {
  return {
    async fetch(request, env, ctx) {
      const locked = await gate(request, env);
      if (locked) return locked;
      const url = new URL(request.url);
      if (url.pathname.startsWith(POINTS)) {
        // The points worker answers only to this name, which no public
        // address has (points/worker.mjs).
        if (!env.POINTS) return new Response("Points are unavailable", { status: 503 });
        const inner = new URL(`https://points.internal/${url.pathname.slice(POINTS.length)}${url.search}`);
        return env.POINTS.fetch(new Request(inner, { method: request.method }));
      }
      if (applications && url.pathname.startsWith(APPLICATIONS)) return applications(request, env);
      if ((request.method === "GET" || request.method === "HEAD") && /^\/_next\/static\/|\.[a-z0-9]+$/i.test(url.pathname)) {
        const file = await env.ASSETS.fetch(request);
        if (file.status !== 404) return file;
      }
      const response = await site.fetch(request, env, ctx);
      if (env.SITE_PUBLIC === "yes") return response;
      // While private, a page must never be kept by a shared cache.
      const out = new Response(response.body, response);
      out.headers.set("cache-control", "private, no-cache");
      return out;
    },
  };
}
