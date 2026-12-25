import Link from "next/link";
import { TideFact } from "@/components/TideFacts";

/// The "rewards in stocks" pitch on the Harbour page (owner, 2026-12-02).
/// Every number here is a contract constant or a decision on record:
/// 1.95% = Plunder's 156/240 of the 3% floor fee; 82.5 / 17.5 = Plunder's
/// fleet / Legend split; the tide spacing is read from the Tide contract.
/// Rewards are paid in stock only, each captain in its trait's stock
/// (owner, 2026-12-15).
export function StockRewards() {
  return (
    <section className="card" style={{ marginTop: 24 }}>
      <h2 style={{ marginTop: 0 }}>Earn from every trade, paid in stocks.</h2>
      <div className="stats" style={{ marginTop: 12 }}>
        <div className="stat">
          <div className="stat-label">1 · Hold a captain</div>
          <p className="small" style={{ margin: "6px 0 0" }}>
            Buy CAPTAIN in the Harbour. Each whole token is a captain with a rank.
          </p>
        </div>
        <div className="stat">
          <div className="stat-label">2 · Anchor it</div>
          <p className="small" style={{ margin: "6px 0 0" }}>
            Anchored captains share 1.95% of every Harbour trade, by rank. A tide pays it out, at most every <TideFact k="interval" />.
          </p>
        </div>
        <div className="stat">
          <div className="stat-label">3 · Its stock</div>
          <p className="small" style={{ margin: "6px 0 0" }}>
            Every captain is born with a stock trait: ANT, AAPL, GME or RDDT. Each tide buys that stock for it, and you claim
            it as is. Legends earn a basket of all four. No Squid fee.
          </p>
        </div>
      </div>
      <p className="small muted" style={{ marginTop: 14 }}>
        Rewards depend on trading volume and are not guaranteed. The stocks are wrapped xStocks: tokens that track a share
        price. They are not shares or dividends, and they are not offered to US persons or in some other countries. Each
        tide&apos;s swap pays the pool&apos;s fees and price impact. <Link href="/docs">How it works</Link> ·{" "}
        <Link href="/plunder">Plunder</Link>
      </p>
    </section>
  );
}
