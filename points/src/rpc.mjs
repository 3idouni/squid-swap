// Minimal JSON-RPC client that counts its requests, because a Cloudflare
// worker run may make only a limited number of outbound requests.

export class Budget {
  constructor(max) {
    this.max = max;
    this.used = 0;
  }
  take() {
    if (this.used >= this.max) throw new BudgetSpent();
    this.used++;
  }
  get left() {
    return this.max - this.used;
  }
}
export class BudgetSpent extends Error {
  constructor() {
    super("subrequest budget spent for this run");
  }
}

/// `urls`: one URL or a list. On any failure (HTTP error, rate limit, pruned
/// history, an RPC error) the request is retried on the next URL, and the
/// rest of the run stays on the URL that worked. Every attempt uses the budget.
export function makeRpc(urls, budget, fetchImpl = fetch) {
  const list = (Array.isArray(urls) ? urls : [urls]).filter(Boolean);
  let at = 0;
  let id = 0;
  async function once(url, body) {
    budget.take();
    const res = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${host(url)}: HTTP ${res.status}`);
    return res.json();
  }
  async function withFailover(body, check) {
    let last;
    for (let tries = 0; tries < list.length; tries++) {
      const url = list[at];
      try {
        return check(await once(url, body));
      } catch (e) {
        if (e instanceof BudgetSpent) throw e;
        last = e;
        at = (at + 1) % list.length;
      }
    }
    throw last;
  }
  return {
    get url() {
      return list[at];
    },
    async call(method, params = []) {
      return withFailover({ jsonrpc: "2.0", id: ++id, method, params }, (r) => {
        if (r.error) throw new Error(`${method}: ${r.error.message ?? JSON.stringify(r.error)}`);
        return r.result;
      });
    },
    /// Several calls in one request. Returns results in order; throws if any failed.
    async batch(calls, chunk = 50) {
      const out = [];
      for (let i = 0; i < calls.length; i += chunk) {
        const part = calls.slice(i, i + chunk).map(([method, params], k) => ({ jsonrpc: "2.0", id: i + k, method, params }));
        out.push(
          ...(await withFailover(part, (r) => {
            const byId = new Map((Array.isArray(r) ? r : [r]).map((x) => [x.id, x]));
            return part.map((req) => {
              const x = byId.get(req.id);
              if (!x || x.error) throw new Error(`${req.method}: ${x?.error?.message ?? "no answer"}`);
              return x.result;
            });
          })),
        );
      }
      return out;
    },
  };
}

const host = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export const hex = (n) => `0x${BigInt(n).toString(16)}`;
