// Trident points read API (public, GET only). Everything it serves can be
// recomputed from public chain data with this repo.
import { CHAINS, FEE_RATE_INFO, HARBOUR_KEPT_BPS, PENDING_SECONDS, SCORING, isoDay, weekStart } from "./config.mjs";
import { all, getMeta } from "./db.mjs";

const json = (body, status = 200, maxAge = 60) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": `public, max-age=${maxAge}`,
    },
  });
const r2 = (x) => Math.round(Number(x) * 100) / 100;
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a ?? "");
const isWeek = (w) => /^\d{4}-\d{2}-\d{2}$/.test(w ?? "");

async function seasons(db, cfg, now) {
  const s0 = Number((await getMeta(db, "season0_start")) ?? now);
  const raw = cfg.season1Start ?? (await getMeta(db, "season1_start"));
  const s1 = raw ? Number(raw) : undefined;
  return { s0, s1, current: s1 && now >= s1 ? 1 : 0 };
}

function pickSeason(q, current) {
  const s = q.get("season");
  return s === "0" || s === "1" ? Number(s) : current;
}

export async function handle(req, db, cfg, now = Math.floor(Date.now() / 1000)) {
  if (req.method === "OPTIONS")
    return new Response(null, { headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "GET", "access-control-max-age": "86400" } });
  if (req.method !== "GET") return json({ error: "GET only" }, 405);
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");
  const q = url.searchParams;
  const { s0, s1, current } = await seasons(db, cfg, now);
  const thisWeek = isoDay(weekStart(now));

  if (path === "/v1/status") {
    const cursors = await all(db, "SELECT chain, block FROM cursors");
    return json({
      season: current,
      season0Start: s0,
      season1Start: s1 ?? null,
      week: thisWeek,
      weekEnds: weekStart(now) + 7 * 86400,
      lastRun: Number((await getMeta(db, "last_run")) ?? 0) || null,
      pendingHours: PENDING_SECONDS / 3600,
      scoring: SCORING,
      pointsPer100: FEE_RATE_INFO,
      harbourKeptPct: HARBOUR_KEPT_BPS / 100,
      chains: CHAINS.map((c) => ({ id: c.id, name: c.name, nextBlock: cursors.find((x) => x.chain === c.id)?.block ?? null })),
    });
  }

  if (path === "/v1/leaderboard") {
    const season = pickSeason(q, current);
    const limit = Math.min(500, Math.max(1, Number(q.get("limit") ?? 100) || 100));
    if (q.get("scope") === "all") {
      const rows = await all(
        db,
        `SELECT wallet, SUM(total) AS total, SUM(trade) AS trade, SUM(crew) AS crew, SUM(pending) AS pending,
                RANK() OVER (ORDER BY SUM(total) DESC) AS rank
           FROM scores WHERE season = ? GROUP BY wallet ORDER BY total DESC, wallet LIMIT ?`,
        season,
        limit,
      );
      const n = await db.prepare("SELECT COUNT(DISTINCT wallet) AS n FROM scores WHERE season = ?").bind(season).first();
      return json({ scope: "all", season, wallets: n?.n ?? 0, rows: rows.map(shape) });
    }
    const week = isWeek(q.get("week")) ? q.get("week") : thisWeek;
    const rows = await all(
      db,
      `SELECT wallet, total, trade, crew, pending, RANK() OVER (ORDER BY total DESC) AS rank
         FROM scores WHERE season = ? AND week = ? ORDER BY total DESC, wallet LIMIT ?`,
      season,
      week,
      limit,
    );
    const n = await db.prepare("SELECT COUNT(*) AS n FROM scores WHERE season = ? AND week = ?").bind(season, week).first();
    const snap = await db.prepare("SELECT sha256 FROM snapshots WHERE season = ? AND week = ?").bind(season, week).first();
    return json({ scope: "week", season, week, final: !!snap, sha256: snap?.sha256 ?? null, wallets: n?.n ?? 0, rows: rows.map(shape) });
  }

  if (path === "/v1/weeks") {
    const season = pickSeason(q, current);
    const rows = await all(
      db,
      `SELECT s.week, COUNT(*) AS wallets, SUM(s.total) AS total, n.sha256
         FROM scores s LEFT JOIN snapshots n ON n.season = s.season AND n.week = s.week
        WHERE s.season = ? GROUP BY s.week ORDER BY s.week DESC`,
      season,
    );
    return json({ season, weeks: rows.map((r) => ({ week: r.week, wallets: r.wallets, total: r2(r.total), final: !!r.sha256, sha256: r.sha256 ?? null })) });
  }

  const wm = path.match(/^\/v1\/wallet\/(0x[0-9a-fA-F]{40})$/);
  if (wm) {
    const wallet = wm[1].toLowerCase();
    const season = pickSeason(q, current);
    const week = await db
      .prepare(
        `SELECT * FROM (SELECT wallet, total, trade, crew, pending, swap, bridge, harbour, RANK() OVER (ORDER BY total DESC) AS rank
           FROM scores WHERE season = ? AND week = ?) WHERE wallet = ?`,
      )
      .bind(season, thisWeek, wallet)
      .first();
    const allTime = await db
      .prepare(
        `SELECT * FROM (SELECT wallet, SUM(total) AS total, SUM(trade) AS trade, SUM(crew) AS crew, SUM(pending) AS pending,
                SUM(swap) AS swap, SUM(bridge) AS bridge, SUM(harbour) AS harbour, RANK() OVER (ORDER BY SUM(total) DESC) AS rank
           FROM scores WHERE season = ? GROUP BY wallet) WHERE wallet = ?`,
      )
      .bind(season, wallet)
      .first();
    const s0row = await db
      .prepare(
        `SELECT * FROM (SELECT wallet, SUM(total) AS total, RANK() OVER (ORDER BY SUM(total) DESC) AS rank
           FROM scores WHERE season = 0 GROUP BY wallet) WHERE wallet = ?`,
      )
      .bind(wallet)
      .first();
    const history = await all(db, "SELECT week, total, pending FROM scores WHERE season = ? AND wallet = ? ORDER BY week DESC LIMIT 26", season, wallet);
    return json({
      wallet,
      season,
      week: thisWeek,
      thisWeek: week ? shapeFull(week) : null,
      allTime: allTime ? shapeFull(allTime) : null,
      season0: s0row ? { total: r2(s0row.total), rank: s0row.rank } : null,
      earlySailor: !!(s0row && s0row.total > 0),
      excluded: cfg.exclude.has(wallet) ? cfg.exclude.get(wallet) : null,
      history: history.map((h) => ({ week: h.week, total: r2(h.total), pending: r2(h.pending) })),
    });
  }

  if (path === "/v1/exclusions") return json({ addresses: [...cfg.exclude].map(([address, reason]) => ({ address, reason })) }, 200, 300);

  if (path === "/v1/snapshots") {
    const rows = await all(db, "SELECT season, week, sha256, made_at FROM snapshots ORDER BY season DESC, week DESC");
    return json({ snapshots: rows }, 200, 300);
  }
  const sm = path.match(/^\/v1\/snapshots\/([01])\/(\d{4}-\d{2}-\d{2})\.csv$/);
  if (sm) {
    const r = await db.prepare("SELECT csv, sha256 FROM snapshots WHERE season = ? AND week = ?").bind(Number(sm[1]), sm[2]).first();
    if (!r) return json({ error: "no snapshot for that week" }, 404);
    return new Response(r.csv, {
      headers: { "content-type": "text/csv; charset=utf-8", "access-control-allow-origin": "*", "x-sha256": r.sha256, "cache-control": "public, max-age=86400" },
    });
  }

  return json({ error: "not found", see: ["/v1/status", "/v1/leaderboard", "/v1/weeks", "/v1/wallet/<address>", "/v1/exclusions", "/v1/snapshots"] }, 404);
}

function shape(r) {
  return { rank: r.rank, wallet: r.wallet, total: r2(r.total), trade: r2(r.trade), crew: r2(r.crew), pending: r2(r.pending) };
}
function shapeFull(r) {
  return { ...shape(r), feesUsd: { swap: r2(r.swap), bridge: r2(r.bridge), harbour: r2(r.harbour) } };
}
