"use client";

import Link from "next/link";
import { useState } from "react";
import { keccak256, parseEther, stringToHex } from "viem";
import { useAccount, useReadContract } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { launchFactoryAbi } from "@/abi";
import type { LaunchpadDeployment } from "@/lib/network";
import { fmt, parseAmount } from "@/lib/format";
import { fetchMetadata, ipfsPath, nameWarning, rewardLongName, useCollections } from "@/lib/launch";
import { ask, useSignIn, type About, type Settings } from "@/lib/applications";
import { describeError } from "@/lib/useTx";
import { openConnect } from "@/components/ConnectButton";
import { IpfsImage } from "./Artwork";
import { MyApplications } from "./MyApplications";

// The factory's own limits (LaunchFactory._check). It has the last word; these
// only explain a refusal before anything is signed.
const MIN_COUNT = 100;
const MAX_COUNT = 1000;
const MIN_PRICE = parseEther("0.0005");
const MAX_PRICE = parseEther("0.05");
const MAX_TIERS = 5;

type Tier = { count: string; weight: string };
type Preview = { label: string; image: string };

const whole = (s: string) => (/^\d{1,4}$/.test(s.trim()) ? Number(s.trim()) : NaN);
/// "2.5" → 25 tenths.
const tenths = (s: string) => (/^\d{1,2}(\.\d)?$/.test(s.trim()) ? Math.round(Number(s) * 10) : NaN);

function nameProblem(s: string): string | undefined {
  if (!s) return "Enter a name.";
  if (s.length > 32) return "32 characters at most.";
  if (s !== s.trim()) return "Remove the space at the start or end.";
  if (!/^[\x20-\x7e]+$/.test(s)) return "Plain English letters, numbers and punctuation only (no accents or emoji).";
  if (/["\\<>&`]/.test(s)) return 'These characters are not allowed: " \\ < > & `';
}
const symbolProblem = (s: string) => (/^[A-Z0-9]{2,10}$/.test(s) ? undefined : "2 to 10 capital letters or numbers.");

/// "ipfs://CID" and "CID" are what people have at hand; the contract wants
/// "ipfs://CID/".
function folderOf(text: string): string {
  let s = text.trim();
  if (!s) return "";
  if (!s.startsWith("ipfs://")) s = `ipfs://${s}`;
  return s.endsWith("/") ? s : `${s}/`;
}
const folderProblem = (s: string) =>
  s.length >= 40 && s.length <= 128 && /^ipfs:\/\/[A-Za-z0-9/_-]+\/$/.test(s) && ipfsPath(s) ? undefined : "Paste the address of an IPFS folder: ipfs://…";

/// Links are checked again on the server; https only.
function linksProblem(s: string): string | undefined {
  const all = s.split(/\s+/).filter(Boolean);
  if (all.length > 3) return "3 links at most.";
  if (all.some((l) => l.length > 200 || !/^https:\/\/[^\s/]+\.[^\s/]+/.test(l))) return "Each link starts with https://";
}
const length = (s: string, min: number, max: number) => (s.trim().length < min ? `At least ${min} characters.` : s.trim().length > max ? `${max} characters at most.` : undefined);

const BackLink = () => (
  <Link href="/launch" className="link-btn launch-back">
    ‹ All collections
  </Link>
);

/// The application form (owner, 2026-12-25: nobody launches without our
/// approval). It sends exactly the settings the owner approves on-chain.
export function Apply({ d }: { d: LaunchpadDeployment }) {
  const { address } = useAccount();
  const { header, signIn } = useSignIn();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [folder, setFolder] = useState("");
  const [tiers, setTiers] = useState<Tier[]>([
    { count: "10", weight: "5" },
    { count: "90", weight: "2" },
    { count: "400", weight: "1" },
  ]);
  const [price, setPrice] = useState("0.002");
  const [reward, setReward] = useState(0);
  const [royalty, setRoyalty] = useState("5");
  const [who, setWho] = useState("");
  const [story, setStory] = useState("");
  const [links, setLinks] = useState("");
  const [contact, setContact] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [art, setArt] = useState<{ key: string; state: "checking" | "ok" | "bad"; problem?: string; previews: Preview[] }>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState<string>();

  const factory = { address: d.factory, abi: launchFactoryAbi } as const;
  const launchFee = useReadContract({ ...factory, functionName: "launchFee", query: { refetchInterval: 30_000 } });
  const stocks = useReadContract({ ...factory, functionName: "stocks", query: { staleTime: Infinity, refetchInterval: false } });
  const symbolOk = !symbolProblem(symbol);
  const reserved = useReadContract({
    ...factory,
    functionName: "reservedSymbol",
    args: [keccak256(stringToHex(symbol))],
    query: { enabled: symbolOk, staleTime: Infinity, refetchInterval: false },
  });
  const { list } = useCollections(d);

  const counts = tiers.map((t) => whole(t.count));
  const weights = tiers.map((t) => tenths(t.weight));
  const total = counts.reduce((a, b) => a + b, 0);
  const startPrice = parseAmount(price);
  const royaltyBps = /^\d(\.\d{1,2})?$/.test(royalty.trim()) ? Math.round(Number(royalty) * 100) : NaN;
  const baseURI = folderOf(folder);
  // The check belongs to one folder and one set of tiers: change either and it
  // has to run again.
  const artKey = `${baseURI}|${counts.join()}`;

  const problems = {
    name: nameProblem(name),
    symbol: symbolProblem(symbol) ?? (reserved.data ? "That ticker is reserved. Pick another one." : undefined),
    tiers: counts.some((n) => !(n >= 1))
      ? "Every tier needs at least one NFT."
      : weights.some((w) => !(w >= 10 && w <= 100))
        ? "Earning power goes from 1 to 10."
        : total < MIN_COUNT || total > MAX_COUNT
          ? `The tiers add up to ${total} NFTs. It must be ${MIN_COUNT} to ${MAX_COUNT}.`
          : undefined,
    folder: folderProblem(baseURI),
    price: startPrice === null || startPrice < MIN_PRICE || startPrice > MAX_PRICE ? "Between 0.0005 and 0.05 ETH." : undefined,
    royalty: royaltyBps >= 0 && royaltyBps <= 500 ? undefined : "Between 0 and 5%.",
    who: length(who, 2, 80),
    story: length(story, 20, 1000),
    links: linksProblem(links),
    contact: length(contact, 3, 120),
  };
  const valid = Object.values(problems).every((p) => !p);
  const artOk = art?.key === artKey && art.state === "ok";
  const touch = (k: string) => () => setTouched((t) => ({ ...t, [k]: true }));
  const show = (k: keyof typeof problems) => (touched[k] ? problems[k] : undefined);
  const warning = !problems.name && symbolOk ? nameWarning({ name, symbol, index: Infinity }, list) : undefined;

  async function checkArt() {
    const key = artKey;
    setArt({ key, state: "checking", previews: [] });
    // The shared files, and the first and last artwork of every tier.
    const files = [
      { file: "collection", label: "Collection" },
      { file: "sealed", label: "Before the draw" },
    ];
    let start = 1;
    counts.forEach((n, i) => {
      files.push({ file: String(start), label: `Tier ${i + 1}: first` });
      if (n > 1) files.push({ file: String(start + n - 1), label: `Tier ${i + 1}: last` });
      start += n;
    });
    const results = await Promise.all(files.map((f) => fetchMetadata(baseURI, f.file).then((m) => m.image, () => null)));
    const missing = files.filter((_, i) => results[i] === null).map((f) => `${f.file}.json`);
    const noImage = files.filter((_, i) => results[i] === undefined).map((f) => `${f.file}.json`);
    const previews = files.flatMap((f, i) => (results[i] ? [{ label: f.label, image: results[i]! }] : []));
    const problem = missing.length
      ? `Could not read ${missing.join(", ")}. Check the folder, or try again in a few minutes if you just uploaded it.`
      : noImage.length
        ? `No usable picture in ${noImage.join(", ")}. "image" must be an ipfs:// address of a PNG, JPEG or WebP.`
        : undefined;
    setArt((now) => (now?.key === key ? { key, state: problem ? "bad" : "ok", problem, previews } : now));
  }

  async function send() {
    if (!valid || !artOk) return;
    setSending(true);
    setError(undefined);
    try {
      const settings: Settings = { name, symbol, baseURI, tierCounts: counts, tierWeights: weights, startPrice: String(startPrice), reward, royaltyBps };
      const about: About = { who, about: story, links: links.split(/\s+/).filter(Boolean), contact };
      await ask(await signIn(), "apply", { settings, about });
      await queryClient.invalidateQueries({ queryKey: ["applications"] });
      setSent(name);
      window.scrollTo({ top: 0 });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSending(false);
    }
  }

  if (sent)
    return (
      <>
        <BackLink />
        <section className="card empty">
          <h2>Application sent</h2>
          <p>
            We will look at {sent} and answer on this page. Come back with the same wallet: if we accept, you launch it here within 30 days.
          </p>
          <button className="btn" onClick={() => setSent(undefined)}>
            Back to the form
          </button>
        </section>
        <MyApplications d={d} />
      </>
    );

  const setTier = (i: number, t: Partial<Tier>) => setTiers(tiers.map((x, k) => (k === i ? { ...x, ...t } : x)));

  return (
    <>
      <BackLink />
      <div className="page-head">
        <h1>Apply to launch</h1>
        <p>Send us your finished collection. If we accept it, you launch exactly this in one transaction.</p>
      </div>
      <MyApplications d={d} />
      <div className="grid grid-wide">
        <section className="card launch-form">
          <h2>About you</h2>
          <div className="launch-two">
            <Field label="Who you are" problem={show("who")}>
              <input className="input" value={who} maxLength={80} placeholder="Artist, studio or team" onChange={(e) => setWho(e.target.value)} onBlur={touch("who")} />
            </Field>
            <Field label="How we reach you" problem={show("contact")}>
              <input className="input" value={contact} maxLength={120} placeholder="X, Telegram or email" onChange={(e) => setContact(e.target.value)} onBlur={touch("contact")} />
            </Field>
          </div>
          <Field label="About the collection" problem={show("story")}>
            <textarea className="input" rows={4} value={story} maxLength={1000} placeholder="What it is, who made the art, and what you have done before" onChange={(e) => setStory(e.target.value)} onBlur={touch("story")} />
          </Field>
          <Field label="Links, up to 3 (optional)" problem={show("links")}>
            <input className="input" value={links} maxLength={650} placeholder="https://…" spellCheck={false} onChange={(e) => setLinks(e.target.value)} onBlur={touch("links")} />
          </Field>
          <p className="small muted">
            Only we can read this. You can withdraw your application until we accept it. If we decline, we delete it 30 days later.
          </p>

          <h2>Name</h2>
          <div className="launch-two">
            <Field label="Collection name" problem={show("name")}>
              <input className="input" value={name} maxLength={40} placeholder="Reef Cats" onChange={(e) => setName(e.target.value)} onBlur={touch("name")} />
            </Field>
            <Field label="Ticker" problem={show("symbol")}>
              <input className="input" value={symbol} maxLength={10} placeholder="REEF" onChange={(e) => setSymbol(e.target.value.toUpperCase())} onBlur={touch("symbol")} />
            </Field>
          </div>
          {warning && <div className="notice notice-warn">{warning}</div>}

          <h2>Rarity</h2>
          <p className="small muted">
            Rarest first. Artwork 1 to {counts[0] || "…"} is tier 1, the next ones tier 2, and so on. Earning power 1 is the normal share, 10 is ten times that.
          </p>
          <div className="launch-tier-rows">
            <span className="small muted" />
            <span className="small muted">NFTs</span>
            <span className="small muted">Earning power</span>
            <span />
            {tiers.map((t, i) => (
              <TierRow key={i} i={i} t={t} set={(v) => setTier(i, v)} blur={touch("tiers")} remove={tiers.length > 1 ? () => setTiers(tiers.filter((_, k) => k !== i)) : undefined} />
            ))}
          </div>
          <div className="row">
            <button className="btn btn-small" disabled={tiers.length >= MAX_TIERS} onClick={() => setTiers([...tiers, { count: "100", weight: "1" }])}>
              Add a tier
            </button>
            <span className="small muted">{Number.isFinite(total) ? `${total} NFTs in total` : ""}</span>
          </div>
          {problems.tiers && <p className="small text-danger">{problems.tiers}</p>}

          <h2>Artwork</h2>
          <p className="small muted">Upload your pictures to IPFS with a provider of your choice, then paste the folder&apos;s link. Squid does not store artwork.</p>
          <Field label="IPFS folder" problem={show("folder")}>
            <input className="input" value={folder} placeholder="ipfs://…" spellCheck={false} onChange={(e) => setFolder(e.target.value)} onBlur={touch("folder")} />
          </Field>
          <details className="details">
            <summary>
              What goes in the folder <span className="chev">⌄</span>
            </summary>
            <ul className="small">
              <li>
                <code>1.json</code> to <code>{Number.isFinite(total) ? total : "…"}.json</code>: one file per artwork, rarest first
              </li>
              <li>
                <code>sealed.json</code>: how an NFT looks before its artwork is drawn
              </li>
              <li>
                <code>collection.json</code>: the collection&apos;s own name and picture
              </li>
            </ul>
            <p className="small">
              Each file looks like <code>{`{"name": "Reef Cat 1", "image": "ipfs://…/1.png"}`}</code>. Pictures are PNG, JPEG or WebP. If your
              provider stops keeping (&quot;pinning&quot;) the files, the pictures disappear.
            </p>
          </details>
          <div className="row">
            <button className="btn btn-small" disabled={!!problems.folder || !!problems.tiers || (art?.state === "checking" && art.key === artKey)} onClick={checkArt}>
              {art?.state === "checking" && art.key === artKey ? "Checking…" : "Check the artwork"}
            </button>
            {artOk && <span className="small text-ok">Found. Make sure each picture is in the right tier.</span>}
          </div>
          {art?.key === artKey && art.problem && <p className="small text-danger">{art.problem}</p>}
          {art?.key === artKey && art.previews.length > 0 && (
            <div className="launch-previews">
              {art.previews.map((p) => (
                <figure key={p.label}>
                  <div className="captain-art">
                    <IpfsImage path={p.image} alt={p.label} />
                  </div>
                  <figcaption className="small muted">{p.label}</figcaption>
                </figure>
              ))}
            </div>
          )}

          <h2>Price and rewards</h2>
          <div className="launch-two">
            <Field label="Start price per NFT, in ETH" problem={show("price")}>
              <input className="input" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} onBlur={touch("price")} />
            </Field>
            <Field label="Royalty on NFT sales, in %" problem={show("royalty")}>
              <input className="input" inputMode="decimal" value={royalty} onChange={(e) => setRoyalty(e.target.value)} onBlur={touch("royalty")} />
            </Field>
          </div>
          <Field label="Holders are paid in">
            <select className="input" value={reward} onChange={(e) => setReward(Number(e.target.value))}>
              <option value={0}>WETH</option>
              {(stocks.data ?? []).map((s, i) => (
                <option key={s} value={i + 1}>
                  {rewardLongName(s)}
                </option>
              ))}
            </select>
          </Field>
        </section>

        <div>
          <section className="card launch-summary">
            <h2>Summary</h2>
            <dl className="kv">
              <dt>Collection</dt>
              <dd>{name ? `${name}${symbol ? ` (${symbol})` : ""}` : "…"}</dd>
              <dt>NFTs</dt>
              <dd>{Number.isFinite(total) ? total : "…"}</dd>
              <dt>All of them at the start price</dt>
              <dd>{startPrice !== null && Number.isFinite(total) ? `${fmt(startPrice * BigInt(total), 3)} ETH` : "…"}</dd>
              <dt>You earn</dt>
              <dd>0.5% of trades{royaltyBps > 0 ? `, ${royaltyBps / 100}% of NFT sales` : ""}</dd>
              <dt>To apply</dt>
              <dd>Free</dd>
              <dt>To launch, if accepted</dt>
              <dd className="money">{fmt(launchFee.data, 4)} ETH</dd>
            </dl>
            <ul className="small muted launch-points">
              <li>The whole supply goes into a pool that is locked forever. You get no free tokens.</li>
              <li>We accept these exact settings. To change one, apply again.</li>
              <li>Launch with the wallet you apply with, within 30 days of our answer.</li>
            </ul>
            <label className="launch-agree small">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
              <span>I have the right to use this name and artwork.</span>
            </label>
            {error && (
              <div className="notice notice-warn" role="alert">
                {error}
              </div>
            )}
            {!address ? (
              <button className="btn btn-primary btn-block" onClick={openConnect}>
                Connect wallet
              </button>
            ) : (
              <button className="btn btn-primary btn-block" disabled={!valid || !artOk || !agreed || sending} onClick={send}>
                {sending
                  ? header
                    ? "Sending…"
                    : "Sign in your wallet…"
                  : !valid
                    ? "Fill in the form"
                    : !artOk
                      ? "Check the artwork first"
                      : !agreed
                        ? "Confirm your rights"
                        : "Send the application"}
              </button>
            )}
          </section>
        </div>
      </div>
    </>
  );
}

function Field({ label, problem, children }: { label: string; problem?: string; children: React.ReactNode }) {
  return (
    <label className="launch-field">
      <span className="small">{label}</span>
      {children}
      {problem && <span className="small text-danger">{problem}</span>}
    </label>
  );
}

function TierRow({ i, t, set, blur, remove }: { i: number; t: Tier; set: (v: Partial<Tier>) => void; blur: () => void; remove?: () => void }) {
  return (
    <>
      <span className="small">Tier {i + 1}</span>
      <input className="input" inputMode="numeric" aria-label={`NFTs in tier ${i + 1}`} value={t.count} onChange={(e) => set({ count: e.target.value })} onBlur={blur} />
      <input className="input" inputMode="decimal" aria-label={`Earning power of tier ${i + 1}`} value={t.weight} onChange={(e) => set({ weight: e.target.value })} onBlur={blur} />
      <button className="icon-btn" aria-label={`Remove tier ${i + 1}`} disabled={!remove} onClick={remove}>
        ✕
      </button>
    </>
  );
}
