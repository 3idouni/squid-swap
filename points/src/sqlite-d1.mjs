// A small stand-in for Cloudflare D1 on Node's built-in SQLite, so tests and
// local runs use the same SQL as the worker.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

export function localD1(path = ":memory:") {
  const db = new DatabaseSync(path);
  const statement = (sql) => {
    const st = db.prepare(sql);
    let args = [];
    const o = {
      bind(...a) {
        args = a;
        return o;
      },
      async all() {
        return { results: st.all(...args) };
      },
      async first() {
        return st.get(...args) ?? null;
      },
      async run() {
        st.run(...args);
        return { success: true };
      },
    };
    return o;
  };
  return {
    prepare: statement,
    async batch(stmts) {
      db.exec("BEGIN");
      try {
        for (const s of stmts) await s.run();
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return [];
    },
    async exec(sql) {
      db.exec(sql);
    },
    close: () => db.close(),
  };
}

/// Apply every migration in points/migrations, in name order.
export async function migrate(d1) {
  const dir = new URL("../migrations/", import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) await d1.exec(readFileSync(new URL(f, dir), "utf8"));
}
