// Launch applications (LAUNCHPAD.md, owner 2026-12-25). Creators send one from
// the site; the launchpad's owner reads them and approves on-chain.
//
// Nothing here can make a launch happen: approvals live only in LaunchFactory.
// This keeps what the owner needs to decide, contact details included, so:
// - every request carries a wallet signature, good for one hour;
// - an applicant reads only their own applications;
// - only the factory's owner, or a signer when the owner is a Safe, reads all;
// - without the database, the factory's address or the rate limiter, it is shut.
import { BaseError, ContractFunctionRevertedError, createPublicClient, getAddress, http, isAddress, parseAbi, recoverMessageAddress } from "viem";
import { launchFactoryAbi } from "./src/abi/index.ts";
import { SIGN_IN_SECONDS, signInMessage } from "./src/lib/signin.ts";

export const PATH = "/api/applications/";
const DAY = 86_400;
const MAX_BODY = 8_000;
/// Undecided or approved applications one wallet can have, over 90 days.
const MAX_PER_WALLET = 3;
/// And all wallets together, so a flood cannot fill the database.
const MAX_TOTAL = 1_000;
const COUNTED = 90 * DAY;
export const KEEP_DECLINED = 30 * DAY;

const safeAbi = parseAbi(["function isOwner(address) view returns (bool)"]);

class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const refuse = (status, message) => {
  throw new Refused(status, message);
};
const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });

// ── who is asking ───────────────────────────────────────────────────

/// The wallet that signed this request's sign-in message, on this site, within
/// the last hour. Smart wallets are checked on Ink.
async function wallet(request, chain, host, now) {
  const [address, time, signature, extra] = (request.headers.get("x-squid-signin") ?? "").split("|");
  if (extra !== undefined || !isAddress(address, { strict: false }) || !/^\d{10}$/.test(time ?? "") || !/^0x(?:[0-9a-f]{2}){64,2000}$/i.test(signature ?? ""))
    refuse(401, "Sign in with your wallet first.");
  const age = now - Number(time);
  if (age > SIGN_IN_SECONDS || age < -300) refuse(401, "Your sign-in has ended. Sign in again.");
  const who = getAddress(address);
  const message = signInMessage(host, who, Number(time));
  const signer = await recoverMessageAddress({ message, signature }).catch(() => undefined);
  if (signer !== who && !(await chain.verifyMessage({ address: who, message, signature }).catch(() => false)))
    refuse(401, "That signature does not match the wallet. Sign in again.");
  return who;
}

async function mustBeOwner(chain, factory, who) {
  const owner = await chain.readContract({ address: factory, abi: launchFactoryAbi, functionName: "owner" });
  if (getAddress(owner) === who) return;
  // A Safe's signers may read; approving still takes the Safe itself.
  const signer = await chain.readContract({ address: owner, abi: safeAbi, functionName: "isOwner", args: [who] }).catch(() => false);
  if (signer !== true) refuse(403, "Only the launchpad's owner can see this.");
}

// ── what they sent ──────────────────────────────────────────────────

const wholeNumber = (v, max) => Number.isSafeInteger(v) && v >= 0 && v <= max;
const list = (v, max) => Array.isArray(v) && v.length >= 1 && v.length <= 5 && v.every((n) => wholeNumber(n, max));

/// The factory's Params, rebuilt field by field: nothing else is kept. The
/// contract itself then checks the values.
function readSettings(s) {
  const ok =
    s && typeof s === "object" &&
    [[s.name, 32], [s.symbol, 10], [s.baseURI, 128]].every(([v, max]) => typeof v === "string" && v.length >= 1 && v.length <= max) &&
    list(s.tierCounts, 1_000) && list(s.tierWeights, 1_000) &&
    typeof s.startPrice === "string" && /^\d{1,20}$/.test(s.startPrice) &&
    wholeNumber(s.reward, 100) && wholeNumber(s.royaltyBps, 10_000);
  if (!ok) refuse(400, "Some collection settings are missing or not valid.");
  return {
    name: s.name, symbol: s.symbol, baseURI: s.baseURI, tierCounts: s.tierCounts, tierWeights: s.tierWeights,
    startPrice: s.startPrice, reward: s.reward, royaltyBps: s.royaltyBps,
  };
}
export const contractParams = (s) => ({ ...s, startPrice: BigInt(s.startPrice), reward: BigInt(s.reward) });

/// Invisible characters, and those that reverse the text around them, could
/// make a name or address look like another one.
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff\u{e0000}-\u{e0fff}]/gu;
function text(v, min, max, what) {
  if (typeof v !== "string" || v.length > max * 2) refuse(400, `Check "${what}".`);
  const t = v.replace(HIDDEN, "").trim();
  if (t.length < min || t.length > max) refuse(400, `"${what}" needs ${min} to ${max} characters.`);
  return t;
}
function link(v) {
  let u;
  try {
    u = new URL(text(v, 8, 200, "Links"));
  } catch (e) {
    if (e instanceof Refused) throw e;
    refuse(400, "Links must start with https://");
  }
  if (u.protocol !== "https:" || u.username || u.password) refuse(400, "Links must start with https://");
  // `href` spells look-alike letters out (xn--…), so the owner sees them.
  return u.href;
}
function readAbout(a) {
  if (!a || typeof a !== "object" || !Array.isArray(a.links) || a.links.length > 3) refuse(400, "Tell us about yourself and the collection.");
  return {
    who: text(a.who, 2, 80, "Who you are").replace(/\n/g, " "),
    about: text(a.about, 20, 1_000, "About the collection"),
    links: a.links.map(link),
    contact: text(a.contact, 3, 120, "Contact").replace(/\n/g, " "),
  };
}

/// Asks the factory itself, as its owner would: it checks every setting and
/// answers with the id an approval of them has.
async function launchId(chain, factory, creator, settings) {
  const contract = { address: factory, abi: launchFactoryAbi };
  try {
    const owner = await chain.readContract({ ...contract, functionName: "owner" });
    const { result } = await chain.simulateContract({ ...contract, functionName: "approveLaunch", args: [creator, contractParams(settings)], account: owner });
    return result;
  } catch (e) {
    const reverted = e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (reverted) refuse(400, `The launch contract does not accept these settings (${reverted.data?.errorName ?? "refused"}).`);
    refuse(503, "Ink did not answer. Try again in a minute.");
  }
}

/// An approved application stays as the owner read it, so they can still see
/// it and cancel the approval.
async function notWhileApproved(chain, factory, key, now) {
  const until = await chain.readContract({ address: factory, abi: launchFactoryAbi, functionName: "approvedUntil", args: [key] });
  if (until > BigInt(now)) refuse(409, "This is approved and ready to launch, so it cannot be changed. Contact us to cancel it.");
}

// ── the requests ────────────────────────────────────────────────────

const show = (r) => ({
  id: r.id, creator: r.creator, settings: JSON.parse(r.settings), about: JSON.parse(r.about),
  createdAt: r.created_at, declinedAt: r.declined_at, note: r.note,
});
const id = (v) => (typeof v === "string" && /^0x[0-9a-f]{64}$/.test(v) ? v : refuse(400, "Unknown application."));

const ROUTES = {
  "GET mine": async ({ db, who }) => {
    const { results } = await db.prepare("SELECT * FROM applications WHERE creator = ? ORDER BY created_at DESC LIMIT 100").bind(who).all();
    return { applications: results.map(show) };
  },
  "GET all": async ({ db, who, chain, factory }) => {
    await mustBeOwner(chain, factory, who);
    const { results } = await db.prepare("SELECT * FROM applications ORDER BY created_at DESC LIMIT 1000").all();
    return { applications: results.map(show) };
  },
  "POST apply": async ({ db, who, chain, factory, now, body }) => {
    const settings = readSettings(body.settings);
    const about = readAbout(body.about);
    const key = await launchId(chain, factory, who, settings);
    const before = await db.prepare("SELECT declined_at FROM applications WHERE id = ?").bind(key).first();
    if (before?.declined_at) refuse(409, "This exact collection was declined. Change it before you apply again.");
    if (before) await notWhileApproved(chain, factory, key, now);
    else {
      const n = await db
        .prepare("SELECT COUNT(*) AS total, COALESCE(SUM(creator = ?), 0) AS mine FROM applications WHERE declined_at IS NULL AND created_at > ?")
        .bind(who, now - COUNTED)
        .first();
      if (n.mine >= MAX_PER_WALLET) refuse(409, `You already have ${MAX_PER_WALLET} applications. Withdraw one to send another.`);
      if (n.total >= MAX_TOTAL) refuse(503, "We cannot take more applications right now. Try again in a few days.");
    }
    // Sending the same collection again only updates what they say about it.
    await db
      .prepare(
        "INSERT INTO applications (id, creator, settings, about, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET about = excluded.about WHERE declined_at IS NULL",
      )
      .bind(key, who, JSON.stringify(settings), JSON.stringify(about), now)
      .run();
    return { id: key };
  },
  "POST withdraw": async ({ db, who, chain, factory, now, body }) => {
    await notWhileApproved(chain, factory, id(body.id), now);
    await db.prepare("DELETE FROM applications WHERE id = ? AND creator = ?").bind(id(body.id), who).run();
    return {};
  },
  "POST decline": async ({ db, who, chain, factory, now, body }) => {
    await mustBeOwner(chain, factory, who);
    const note = body.note ? text(body.note, 1, 300, "Reason") : null;
    await db.prepare("UPDATE applications SET declined_at = ?, note = ? WHERE id = ? AND declined_at IS NULL").bind(now, note, id(body.id)).run();
    return {};
  },
};

/// Answers /api/applications/…. `host` is the site's address as visitors see
/// it; tests and the local server pass their own.
export async function applications(request, env, { host, chain, now = Math.floor(Date.now() / 1000) } = {}) {
  try {
    const url = new URL(request.url);
    const run = ROUTES[`${request.method} ${url.pathname.slice(PATH.length)}`];
    if (!url.pathname.startsWith(PATH) || !run) return json(404, { message: "Not found." });
    const factory = env.LAUNCHPAD_FACTORY;
    if (!env.APPLICATIONS || !env.APPLY_LIMIT || !isAddress(factory ?? "", { strict: false })) refuse(503, "Applications are not open yet.");
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    if (!(await env.APPLY_LIMIT.limit({ key: ip })).success) refuse(429, "Too many requests. Wait a minute and try again.");

    chain ??= createPublicClient({ transport: http(env.INK_RPC || "https://rpc-gel.inkonchain.com", { timeout: 10_000, retryCount: 1 }) });
    const who = await wallet(request, chain, host ?? url.host, now);
    let body;
    if (request.method === "POST") {
      // Browsers always say how long it is; without that, nothing is read.
      const size = request.headers.get("content-length");
      if (!/^\d{1,5}$/.test(size ?? "") || Number(size) > MAX_BODY) refuse(413, "That is too long.");
      const raw = await request.text();
      try {
        body = JSON.parse(raw);
      } catch {
        /* refused below */
      }
      if (!body || typeof body !== "object") refuse(400, "Please try again.");
    }
    return json(200, await run({ db: env.APPLICATIONS, who, chain, factory: getAddress(factory), now, body }));
  } catch (e) {
    if (e instanceof Refused) return json(e.status, { message: e.message });
    // Never log what applicants wrote.
    console.error("applications:", e?.name ?? "error");
    return json(500, { message: "Something went wrong. Try again in a minute." });
  }
}

/// Once a day (wrangler.jsonc "triggers"): declined applications, contact
/// details included, are deleted 30 days after the decision.
export async function purge(env, now = Math.floor(Date.now() / 1000)) {
  if (env.APPLICATIONS) await env.APPLICATIONS.prepare("DELETE FROM applications WHERE declined_at < ?").bind(now - KEEP_DECLINED).run();
}
