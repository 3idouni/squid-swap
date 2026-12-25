// Launch applications (applications.mjs). Run: npm run test:applications
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ContractFunctionRevertedError, encodeAbiParameters, encodeErrorResult, keccak256 } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { applications, contractParams, KEEP_DECLINED, purge } from "../applications.mjs";
import { signInMessage } from "../src/lib/signin.ts";
import { launchFactoryAbi } from "../src/abi/index.ts";
import { localD1 } from "../../../points/src/sqlite-d1.mjs";

const HOST = "squidswap.trade";
const NOW = 1_800_000_000;
const FACTORY = "0x00000000000000000000000000000000000000F1";
const SAFE = "0x00000000000000000000000000000000000000A1";
const someone = () => privateKeyToAccount(generatePrivateKey());
const owner = someone();

/// The parts of Ink this uses. `owner` may be a wallet or a Safe with signers.
const ink = ({ ownerIs = owner.address, signers = [], smart = [], down = false, approved = {} } = {}) => ({
  verifyMessage: async ({ address, signature }) => smart.some((s) => s.address === address && s.signature === signature),
  readContract: async ({ functionName, args }) => {
    if (down) throw new Error("no answer");
    if (functionName === "owner") return ownerIs;
    if (functionName === "approvedUntil") return BigInt(approved[args[0]] ?? 0);
    if (signers.length === 0) throw new Error("not a Safe");
    return signers.includes(args[0]);
  },
  simulateContract: async ({ args: [creator, p], account }) => {
    assert.equal(account, ownerIs);
    if (p.name === "Refused") {
      const data = encodeErrorResult({ abi: launchFactoryAbi, errorName: "InvalidName" });
      throw new ContractFunctionRevertedError({ abi: launchFactoryAbi, data, functionName: "approveLaunch" });
    }
    const { inputs } = launchFactoryAbi.find((x) => x.name === "launchId");
    return { result: keccak256(encodeAbiParameters(inputs, [creator, p])) };
  },
});
async function setup(over = {}) {
  const db = localD1();
  await db.exec(readFileSync(new URL("../migrations/0001_applications.sql", import.meta.url), "utf8"));
  return { APPLICATIONS: db, APPLY_LIMIT: { limit: async () => ({ success: true }) }, LAUNCHPAD_FACTORY: FACTORY, ...over };
}
async function signIn(account, { host = HOST, time = NOW, as = account.address } = {}) {
  return `${as}|${time}|${await account.signMessage({ message: signInMessage(host, as, time) })}`;
}
async function call(env, method, path, { signin, body, chain = ink(), now = NOW, headers = {} } = {}) {
  const raw = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
  const r = await applications(
    new Request(`https://${HOST}/api/applications/${path}`, {
      method,
      body: raw,
      headers: { ...(signin ? { "x-squid-signin": signin } : {}), ...(raw ? { "content-length": String(Buffer.byteLength(raw)) } : {}), ...headers },
    }),
    env,
    { chain, now },
  );
  assert.equal(r.headers.get("cache-control"), "no-store");
  return { status: r.status, ...(await r.json()) };
}
const settings = (over = {}) => ({
  name: "Reef Cats", symbol: "REEF", baseURI: "ipfs://bafybeihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku/",
  tierCounts: [10, 90], tierWeights: [50, 10], startPrice: "2000000000000000", reward: 0, royaltyBps: 500, ...over,
});
const about = (over = {}) => ({ who: "Reef Studio", about: "One hundred cats who live under the sea.", links: ["https://example.com/reef"], contact: "@reef", ...over });
const send = async (env, account, s = {}, a = {}, o = {}) => call(env, "POST", "apply", { signin: await signIn(account), body: { settings: settings(s), about: about(a) }, ...o });

test("an application arrives, and only its sender and the owner can read it", async () => {
  const env = await setup();
  const [ann, bob] = [someone(), someone()];
  const sent = await send(env, ann);
  assert.equal(sent.status, 200);
  const mine = await call(env, "GET", "mine", { signin: await signIn(ann) });
  assert.equal(mine.applications.length, 1);
  assert.deepEqual(mine.applications[0].settings, settings());
  assert.equal(mine.applications[0].creator, ann.address);
  assert.equal(mine.applications[0].id, sent.id);
  assert.deepEqual((await call(env, "GET", "mine", { signin: await signIn(bob) })).applications, []);
  assert.equal((await call(env, "GET", "all", { signin: await signIn(bob) })).status, 403);
  assert.equal((await call(env, "GET", "all", { signin: await signIn(ann) })).status, 403);
  const all = await call(env, "GET", "all", { signin: await signIn(owner) });
  assert.equal(all.applications[0].about.contact, "@reef");
});

test("nothing without a good signature", async () => {
  const env = await setup();
  const ann = someone();
  await send(env, ann);
  const good = await signIn(owner);
  const [who, time, sig] = good.split("|");
  const bad = [
    undefined, "", "|||", who, `${who}|${time}`, `${who}|${time}|0x`, `${who}|${time}|0x${"00".repeat(65)}`, `${good}|x`,
    `${ann.address}|${time}|${sig}`, // someone else's name on it
    `${who}|${Number(time) + 1}|${sig}`, // a later time than signed
    await signIn(ann, { as: owner.address }),
    await signIn(owner, { host: "evil.example" }), // signed on another site
    await signIn(owner, { time: NOW - 3601 }),
    await signIn(owner, { time: NOW + 301 }),
  ];
  for (const signin of bad)
    for (const [method, path] of [["GET", "all"], ["GET", "mine"], ["POST", "decline"], ["POST", "apply"], ["POST", "withdraw"]]) {
      const r = await call(env, method, path, { signin, body: method === "POST" ? {} : undefined });
      assert.equal(r.status, 401, `${path} ${signin}`);
      assert.equal(r.applications, undefined);
    }
  assert.equal((await call(env, "GET", "all", { signin: good, now: NOW + 3600 })).status, 200);
  assert.equal((await call(env, "GET", "all", { signin: good, now: NOW + 3601 })).status, 401);
});

test("when the owner is a Safe, its signers can read and nobody else", async () => {
  const env = await setup();
  const [signer, other] = [someone(), someone()];
  const chain = ink({ ownerIs: SAFE, signers: [signer.address] });
  assert.equal((await call(env, "GET", "all", { signin: await signIn(signer), chain })).status, 200);
  assert.equal((await call(env, "GET", "all", { signin: await signIn(other), chain })).status, 403);
  assert.equal((await call(env, "GET", "all", { signin: await signIn(owner), chain })).status, 403);
  // Ink not answering never opens it.
  assert.notEqual((await call(env, "GET", "all", { signin: await signIn(signer), chain: ink({ down: true }) })).status, 200);
});

test("a smart wallet is checked on Ink", async () => {
  const env = await setup();
  const signature = `0x${"ab".repeat(130)}`;
  const signin = `${SAFE}|${NOW}|${signature}`;
  assert.equal((await call(env, "GET", "mine", { signin })).status, 401);
  assert.equal((await call(env, "GET", "mine", { signin, chain: ink({ smart: [{ address: SAFE, signature }] }) })).status, 200);
});

test("bad settings and texts are refused, and extra fields dropped", async () => {
  const env = await setup();
  const ann = someone();
  for (const s of [{ name: "" }, { name: 5 }, { name: "x".repeat(33) }, { tierCounts: [] }, { tierCounts: [1.5, 99] }, { tierCounts: "10" }, { tierWeights: [1, 1, 1, 1, 1, 1] }, { startPrice: 1 }, { startPrice: "-1" }, { startPrice: "1e18" }, { reward: -1 }, { royaltyBps: "500" }, { baseURI: null }])
    assert.equal((await send(env, ann, s)).status, 400, JSON.stringify(s));
  for (const a of [{ who: "" }, { about: "short" }, { about: "x".repeat(1001) }, { contact: "" }, { contact: {} }, { links: "https://a.b" }, { links: ["http://example.com"] }, { links: ["javascript:alert(1)"] }, { links: ["https://user:pw@example.com"] }, { links: Array(4).fill("https://example.com") }])
    assert.equal((await send(env, ann, {}, a)).status, 400, JSON.stringify(a));
  const refused = await send(env, ann, { name: "Refused" });
  assert.equal(refused.status, 400);
  assert.match(refused.message, /InvalidName/);
  assert.equal((await send(env, ann, {}, {}, { chain: ink({ down: true }) })).status, 503);
  for (const body of ["", "null", "[", "5", '"x"']) assert.ok([400, 413].includes((await call(env, "POST", "apply", { signin: await signIn(ann), body })).status), body);
  assert.equal((await call(env, "POST", "apply", { signin: await signIn(ann), body: "x".repeat(8001) })).status, 413);
  assert.equal((await call(env, "GET", "all", { signin: await signIn(owner) })).applications.length, 0);

  await send(env, ann, { admin: true }, { approved: 1, who: "Reef\u202E Studio\u200B" });
  const [a] = (await call(env, "GET", "all", { signin: await signIn(owner) })).applications;
  assert.equal("admin" in a.settings || "approved" in a.about, false);
  assert.equal(a.about.who, "Reef Studio", "hidden characters are gone");
  await send(env, someone(), {}, { links: ["https://\u0430pple.com/x"] }); // Cyrillic a
  const [b] = (await call(env, "GET", "all", { signin: await signIn(owner) })).applications.filter((x) => x.id !== a.id);
  assert.equal(b.about.links[0], "https://xn--pple-43d.com/x");
});

test("sending again updates the texts; declined ones stay declined", async () => {
  const env = await setup();
  const [ann, bob] = [someone(), someone()];
  const { id } = await send(env, ann);
  assert.equal((await send(env, ann, {}, { contact: "@reef2" })).id, id);
  let all = (await call(env, "GET", "all", { signin: await signIn(owner) })).applications;
  assert.deepEqual([all.length, all[0].about.contact], [1, "@reef2"]);
  // The same collection from another wallet is another application.
  assert.notEqual((await send(env, bob)).id, id);

  assert.equal((await call(env, "POST", "decline", { signin: await signIn(ann), body: { id } })).status, 403);
  assert.equal((await call(env, "POST", "decline", { signin: await signIn(owner), body: { id: "x' OR 1=1 --" } })).status, 400);
  assert.equal((await call(env, "POST", "decline", { signin: await signIn(owner), body: { id, note: "The art is not yours." } })).status, 200);
  const [mine] = (await call(env, "GET", "mine", { signin: await signIn(ann) })).applications;
  assert.deepEqual([mine.declinedAt, mine.note], [NOW, "The art is not yours."]);
  assert.equal((await send(env, ann)).status, 409);
  all = (await call(env, "GET", "all", { signin: await signIn(owner) })).applications;
  assert.equal(all.filter((a) => a.declinedAt).length, 1, "bob's is untouched");
});

test("an approved application can be neither changed nor hidden from the owner", async () => {
  const env = await setup();
  const ann = someone();
  const { id } = await send(env, ann);
  const chain = ink({ approved: { [id]: NOW + 1 } });
  assert.equal((await send(env, ann, {}, { who: "Someone else" }, { chain })).status, 409);
  assert.equal((await call(env, "POST", "withdraw", { signin: await signIn(ann), body: { id }, chain })).status, 409);
  const [a] = (await call(env, "GET", "all", { signin: await signIn(owner) })).applications;
  assert.equal(a.about.who, "Reef Studio");
  // Once the approval has ended or was cancelled, it can be withdrawn.
  assert.equal((await call(env, "POST", "withdraw", { signin: await signIn(ann), body: { id }, chain: ink({ approved: { [id]: NOW } }) })).status, 200);
  assert.equal((await call(env, "GET", "all", { signin: await signIn(owner) })).applications.length, 0);
});

test("limits: three per wallet, a thousand in all, and per visitor", async () => {
  const env = await setup();
  const ann = someone();
  for (const symbol of ["AA", "BB", "CC"]) assert.equal((await send(env, ann, { symbol })).status, 200);
  assert.equal((await send(env, ann, { symbol: "DD" })).status, 409);
  const [first] = (await call(env, "GET", "mine", { signin: await signIn(ann) })).applications;
  // Nobody withdraws another's.
  await call(env, "POST", "withdraw", { signin: await signIn(someone()), body: { id: first.id } });
  assert.equal((await call(env, "GET", "mine", { signin: await signIn(ann) })).applications.length, 3);
  await call(env, "POST", "withdraw", { signin: await signIn(ann), body: { id: first.id } });
  assert.equal((await send(env, ann, { symbol: "DD" })).status, 200);

  for (let i = 0; i < 1000; i++) await env.APPLICATIONS.prepare("INSERT INTO applications VALUES (?, 'x', '{}', '{}', ?, NULL, NULL)").bind(`f${i}`, NOW).run();
  assert.equal((await send(env, someone())).status, 503);
  const busy = await setup({ APPLY_LIMIT: { limit: async () => ({ success: false }) } });
  assert.equal((await send(busy, ann)).status, 429);
});

test("declined ones are deleted after 30 days, the rest are kept", async () => {
  const env = await setup();
  const ann = someone();
  const { id } = await send(env, ann);
  await send(env, ann, { symbol: "KEEP" });
  await call(env, "POST", "decline", { signin: await signIn(owner), body: { id } });
  await purge(env, NOW + KEEP_DECLINED);
  const count = async () => (await env.APPLICATIONS.prepare("SELECT COUNT(*) AS n FROM applications").bind().first()).n;
  assert.equal(await count(), 2);
  await purge(env, NOW + KEEP_DECLINED + 1);
  assert.equal(await count(), 1);
  await purge({}, NOW); // no database yet: nothing to do
});

test("shut unless everything it needs is there", async () => {
  const signin = await signIn(owner);
  for (const missing of ["APPLICATIONS", "APPLY_LIMIT", "LAUNCHPAD_FACTORY"])
    assert.equal((await call(await setup({ [missing]: undefined }), "GET", "all", { signin })).status, 503, missing);
  const env = await setup();
  for (const [m, p] of [["GET", ""], ["GET", "apply"], ["DELETE", "all"], ["GET", "constructor"], ["PUT", "decline"]]) assert.equal((await call(env, m, p, { signin })).status, 404);
  assert.equal(contractParams(settings()).startPrice, 2_000_000_000_000_000n);
});
