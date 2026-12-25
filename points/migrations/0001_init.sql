-- Trident points storage (Cloudflare D1, SQLite). TRIDENT.md §5.

-- Next block to read, per chain.
CREATE TABLE IF NOT EXISTS cursors (chain INTEGER PRIMARY KEY, block INTEGER NOT NULL);

-- season0_start, season1_start, last_run.
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Fees paid to Squid. kind 'lifi': amount = Squid's share in `token`.
-- kind 'harbour': amount = FeeTaken total in WETH, with fee_bps and to_plunder.
CREATE TABLE IF NOT EXISTS fees (
  chain INTEGER NOT NULL,
  tx TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  block INTEGER NOT NULL,
  time INTEGER NOT NULL,
  payer TEXT NOT NULL,
  kind TEXT NOT NULL,
  feature TEXT NOT NULL,
  token TEXT NOT NULL,
  amount TEXT NOT NULL,
  fee_bps INTEGER,
  to_plunder TEXT,
  PRIMARY KEY (chain, tx, log_index)
);

-- Ink captain events: 'anchor' (id, owner) and 'move' (id, from, owner).
CREATE TABLE IF NOT EXISTS captain_events (
  block INTEGER NOT NULL,
  log_index INTEGER NOT NULL,
  time INTEGER NOT NULL,
  kind TEXT NOT NULL,
  id INTEGER NOT NULL,
  owner TEXT NOT NULL,
  from_addr TEXT,
  PRIMARY KEY (block, log_index)
);

-- One USD price per token per UTC day (stablecoins are $1 and not stored).
CREATE TABLE IF NOT EXISTS prices (
  day TEXT NOT NULL,
  chain INTEGER NOT NULL,
  token TEXT NOT NULL,
  usd REAL NOT NULL,
  PRIMARY KEY (day, chain, token)
);

-- Points per wallet per week. week = the Monday (YYYY-MM-DD) the week starts.
CREATE TABLE IF NOT EXISTS scores (
  season INTEGER NOT NULL,
  week TEXT NOT NULL,
  wallet TEXT NOT NULL,
  fees REAL NOT NULL,
  trade REAL NOT NULL,
  crew REAL NOT NULL,
  total REAL NOT NULL,
  pending REAL NOT NULL,
  swap REAL NOT NULL,
  bridge REAL NOT NULL,
  harbour REAL NOT NULL,
  PRIMARY KEY (season, week, wallet)
);
CREATE INDEX IF NOT EXISTS scores_wallet ON scores (wallet);

-- Final weeks, frozen: the published CSV and its SHA-256.
CREATE TABLE IF NOT EXISTS snapshots (
  season INTEGER NOT NULL,
  week TEXT NOT NULL,
  csv TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  made_at INTEGER NOT NULL,
  PRIMARY KEY (season, week)
);
