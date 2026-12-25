// Small helpers over a D1-style database (Cloudflare D1 or ./sqlite-d1.mjs).

export async function getMeta(db, key) {
  const r = await db.prepare("SELECT value FROM meta WHERE key = ?").bind(key).first();
  return r ? r.value : undefined;
}
export const setMetaStmt = (db, key, value) =>
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, String(value));
export async function setMeta(db, key, value) {
  await setMetaStmt(db, key, value).run();
}
/// Set once: later calls keep the first value.
export async function initMeta(db, key, value) {
  await db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").bind(key, String(value)).run();
  return getMeta(db, key);
}

export async function getCursor(db, chain) {
  const r = await db.prepare("SELECT block FROM cursors WHERE chain = ?").bind(chain).first();
  return r ? Number(r.block) : undefined;
}
export const setCursorStmt = (db, chain, block) =>
  db.prepare("INSERT INTO cursors (chain, block) VALUES (?, ?) ON CONFLICT(chain) DO UPDATE SET block = excluded.block").bind(chain, block);

export const insertFeeStmt = (db, f) =>
  db
    .prepare(
      "INSERT OR IGNORE INTO fees (chain, tx, log_index, block, time, payer, kind, feature, token, amount, fee_bps, to_plunder) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(f.chain, f.tx, f.log_index, f.block, f.time, f.payer, f.kind, f.feature, f.token, f.amount, f.fee_bps ?? null, f.to_plunder ?? null);

export const insertCaptainStmt = (db, c) =>
  db
    .prepare("INSERT OR IGNORE INTO captain_events (block, log_index, time, kind, id, owner, from_addr) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(c.block, c.log_index, c.time, c.kind, c.id, c.owner, c.from ?? null);

export const all = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
