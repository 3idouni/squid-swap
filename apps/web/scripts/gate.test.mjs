// The private lock (gate.mjs). Run: npm run test:gate
import test from "node:test";
import assert from "node:assert/strict";
import { withGate, safeNext } from "../gate.mjs";

const PASSWORD = "only-for-this-test-file";
const site = withGate({ fetch: async () => new Response("SITE", { headers: { "cache-control": "s-maxage=31536000" } }) }, async () => new Response("APPLICATIONS"));
const env = (over = {}) => ({
  SITE_PASSWORD: PASSWORD,
  GATE_LIMIT: { limit: async () => ({ success: true }) },
  ASSETS: { fetch: async () => new Response("FILE") },
  POINTS: { fetch: async (r) => new Response("POINTS " + r.url) },
  ...over,
});
const go = (path, init, e = env(), host = "https://squidswap.trade") => site.fetch(new Request(host + path, init), e, {});
const login = (password, next = "/", e) => go("/__unlock", { method: "POST", body: new URLSearchParams({ password, next }) }, e);
const cookieOf = (r) => r.headers.get("set-cookie").split(";")[0];

test("a stranger gets nothing: pages, files, API, points", async () => {
  for (const p of ["/", "/harbour", "/_next/static/chunks/a.js", "/manifest.json", "/api/lifi/quote?x=1", "/api/points/v1/status", "/api/applications/all", "/api/applications/apply", "/_next/image?url=x"])
    for (const method of ["GET", "HEAD", "POST", "PUT", "OPTIONS"]) {
      const r = await go(p, { method });
      assert.equal(r.status, 401, `${method} ${p}`);
      assert.doesNotMatch(await r.text(), /SITE|FILE|POINTS|APPLICATIONS/);
      assert.equal(r.headers.get("cache-control"), "no-store");
    }
});
test("closed for everyone without a proper password", async () => {
  for (const SITE_PASSWORD of [undefined, "", "short", "12345678901"]) {
    assert.equal((await go("/", {}, env({ SITE_PASSWORD }))).status, 503);
    assert.equal((await login(SITE_PASSWORD ?? "undefined", "/", env({ SITE_PASSWORD }))).status, 503);
  }
});
test("the right password opens everything, and the page asked for", async () => {
  const r = await login(PASSWORD, "/swap?a=1");
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), "/swap?a=1");
  assert.match(r.headers.get("set-cookie"), /^__Host-squid=.*Path=\/;.*HttpOnly; Secure; SameSite=Lax$/);
  assert.ok(!r.headers.get("set-cookie").includes(PASSWORD));
  const headers = { cookie: `other=1; ${cookieOf(r)}` };
  const page = await go("/", { headers });
  assert.equal(await page.text(), "SITE");
  assert.equal(page.headers.get("cache-control"), "private, no-cache");
  assert.equal(await (await go("/_next/static/a.js", { headers })).text(), "FILE");
  assert.equal(await (await go("/api/points/v1/leaderboard?scope=all", { headers })).text(), "POINTS https://points.internal/v1/leaderboard?scope=all");
  assert.equal(await (await go("/api/applications/mine", { headers })).text(), "APPLICATIONS");
});
test("wrong passwords, forged, altered, expired and old cookies are refused", async () => {
  for (const p of ["", "wrong", PASSWORD + " ", PASSWORD.toUpperCase()]) {
    const r = await login(p);
    assert.equal(r.status, 401);
    assert.equal(r.headers.get("set-cookie"), null);
  }
  const good = cookieOf(await login(PASSWORD));
  const [until, mac] = good.split("=")[1].split(".");
  const bad = [`${Number(until) + 1}.${mac}`, `${until}.${"0".repeat(64)}`, `1.${mac}`, `${until}`, "", `${until}.${mac}x`];
  for (const v of bad) assert.equal((await go("/", { headers: { cookie: `__Host-squid=${v}` } })).status, 401, v);
  const changed = env({ SITE_PASSWORD: "a-new-password-was-set" });
  assert.equal((await go("/", { headers: { cookie: good } }, changed)).status, 401);
});
test("guessing is limited, and a missing limiter does not open the door", async () => {
  assert.equal((await login(PASSWORD, "/", env({ GATE_LIMIT: { limit: async () => ({ success: false }) } }))).status, 429);
  assert.equal((await login(PASSWORD, "/", env({ GATE_LIMIT: undefined }))).status, 429);
});
test("never sends the visitor to another site", async () => {
  for (const n of ["//evil.com", "/\\evil.com", "https://evil.com", "/a\r\nx: y", "/a\\b", "evil", null, "/__unlock"]) assert.equal(safeNext(n), "/");
  assert.equal(safeNext("/launch/0xab?x=1#y"), "/launch/0xab?x=1#y");
  assert.doesNotMatch(await (await go('/"><script>x</script>')).text(), /<script/);
});
test("plain http and old addresses go to the https domain", async () => {
  assert.equal((await go("/swap", {}, env(), "http://squidswap.trade")).headers.get("location"), "https://squidswap.trade/swap");
  for (const h of ["https://www.squidswap.trade", "https://squid-swap.someone.workers.dev"])
    assert.equal((await go("/swap?a=1", {}, env(), h)).headers.get("location"), "https://squidswap.trade/swap?a=1");
  // The separate test site is not an old address: it stays where it is, locked.
  assert.equal((await go("/swap", {}, env(), "https://squid-swap-test.someone.workers.dev")).status, 401);
});
test("opens only when told to", async () => {
  assert.equal((await go("/", {}, env({ SITE_PUBLIC: "true" }))).status, 401);
  assert.equal(await (await go("/", {}, env({ SITE_PUBLIC: "yes", SITE_PASSWORD: undefined }))).text(), "SITE");
});
