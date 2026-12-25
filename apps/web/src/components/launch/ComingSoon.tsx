import Link from "next/link";

const STEPS = [
  ["Apply", "Send us your name, 100 to 1,000 NFTs, your artwork and a start price. Once accepted, one transaction creates everything."],
  ["Trade", "One token is one NFT. Buy or sell any time from a pool whose liquidity is locked forever."],
  ["Lock in", "Lock an NFT in to draw its artwork and rarity at random. From then on it earns."],
  ["Earn", "Locked-in NFTs share 2% of every trade, paid in WETH or in a stock such as Apple or GameStop."],
] as const;

/// Shown at /launch until the launchpad's contracts are on this network. It
/// only explains: nothing here connects, sends or collects anything.
export function ComingSoon() {
  return (
    <>
      <div className="page-head">
        <div className="eyebrow">Launchpad · Coming soon</div>
        <h1>Launch NFTs that trade like tokens</h1>
        <p>Creators apply, and we choose which collections launch here. It opens after testing on Ink and an outside security review.</p>
      </div>
      <div className="launch-steps">
        {STEPS.map(([title, text]) => (
          <section key={title} className="card">
            <h2>{title}</h2>
            <p className="muted">{text}</p>
          </section>
        ))}
      </div>
      <section className="card launch-rules">
        <h2>The rules, the same for every collection</h2>
        <ul>
          <li>A 3% fee on each trade: 2% to locked-in holders, 0.5% to the creator, 0.5% to Squid.</li>
          <li>Creators get no free tokens. They cannot mint more, freeze holders or change the artwork.</li>
          <li>A locked-in NFT can be turned back into its token, for a fee of 3% of its price (at least 0.0007 ETH).</li>
        </ul>
      </section>
      <div className="notice notice-warn launch-rules">
        <strong>Nothing is on sale yet.</strong> Until this page opens, any &quot;Squid launchpad&quot; token or mint you are offered is not ours.
      </div>
      <p className="small muted" style={{ textAlign: "center", marginTop: 20 }}>
        Meanwhile, see <Link href="/captains">Kraked Captains</Link>, our own collection built on the same idea.
      </p>
    </>
  );
}
