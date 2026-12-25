import { zeroAddress } from "viem";
import { chain, deployment, explorerAddress } from "@/lib/network";
import { TideFact } from "@/components/TideFacts";

const CONTRACTS: { key: keyof NonNullable<typeof deployment>; label: string }[] = [
  { key: "captain", label: "Captain404 (CAPTAIN token)" },
  { key: "mirror", label: "CaptainMirror (captain NFTs)" },
  { key: "router", label: "Harbourmaster (swap router)" },
  { key: "hook", label: "HarbourHook (fees)" },
  { key: "quoter", label: "HarbourQuoter" },
  { key: "plunder", label: "Plunder (rewards)" },
  { key: "tide", label: "Tide" },
  { key: "lpVault", label: "HarbourLpVault (locked liquidity)" },
  { key: "teamVesting", label: "TeamVesting" },
];

export default function DocsPage() {
  return (
    <article className="prose">
      <h1>How Kraked Captains work</h1>
      <p className="muted">
        Plain-language summary of the contracts. Where this page and the code disagree, the code wins; it is linked at the
        bottom.
      </p>

      <h2>The collection</h2>
      <ul>
        <li>
          <strong>888 captains.</strong> 887 are drawn at random as people buy: 442 Deckhands (weight ×1), 266 Mates (×1.5),
          132 Quartermasters (×2.5), 44 Captains (×5) and the 3 Basket Legends. Ranks were fixed before launch from a publicly announced Ethereum
          block hash, so anyone can recheck them.
        </li>
        <li>
          <strong>4 Legends.</strong> The three Basket Legends (#885–#887) are in the draw like any captain and share 12.5%
          of holder rewards, a third each. A Basket Legend&apos;s third builds up from the first tide even while nobody holds
          it anchored: whoever draws it and anchors it claims the whole backlog. The Gold Legend (#888) takes 5%; it was
          created anchored and the team holds it.
        </li>
      </ul>

      <h2>Buying, selling and anchoring</h2>
      <ul>
        <li>
          CAPTAIN is a token. Every whole CAPTAIN in your wallet appears as an <em>adrift</em> captain NFT with a random rank;
          fractions stay as tokens.
        </li>
        <li>
          Selling below a whole number dissolves one of your adrift captains (the last one listed) back into the pool.
          Buying again draws a new random one. Anchored captains are never touched.
        </li>
        <li>
          <strong>Anchoring is permanent.</strong> It burns the CAPTAIN behind a captain, so it can no longer be sold in the
          Harbour, only traded as an NFT (for example on OpenSea). Only anchored captains earn rewards.
        </li>
        <li>
          The draw uses on-chain pseudo-randomness. It is unpredictable for a normal buyer, but a contract buying in the same
          block could simulate it, so a Basket Legend and its backlog can be targeted that way.
        </li>
      </ul>

      <h2>Fees</h2>
      <p>Every trade in the Harbour pays 3%, split like this:</p>
      <table className="table">
        <tbody>
          <tr>
            <td>Anchored captains (via tides)</td>
            <td className="num">1.95%</td>
          </tr>
          <tr>
            <td>Locked liquidity, added back to the pool</td>
            <td className="num">0.50%</td>
          </tr>
          <tr>
            <td>Donation to Quotrons</td>
            <td className="num">0.25%</td>
          </tr>
          <tr>
            <td>Creator (the team)</td>
            <td className="num">0.30%</td>
          </tr>
        </tbody>
      </table>
      <p>Captain NFT sales on OpenSea carry a 5% creator royalty.</p>

      <h2>Launch</h2>
      <ul>
        <li>
          The first <strong>6 hours</strong> are the Inkysquad presale. The public can buy too, but pays a{" "}
          <strong>90% fee</strong>: only a tenth of the ETH goes into captains, so they cost almost 10 times the normal price.
          This stops sniper bots. After 6 hours the fee is 3% for everyone.
        </li>
        <li>
          A wallet that buys at the 90% fee is marked for one hour: it pays 90% on any swap and cannot move or
          anchor until the mark expires.
        </li>
        <li>
          <strong>Inkysquad presale.</strong> Holders of the OG InkySquad NFTs at a snapshot block announced in advance can buy
          during the presale at the normal 3% fee: 1 captain per NFT, at most 5 per wallet, for their own wallet only. Presale buys
          are not marked. Selling costs 90% for everyone until the presale ends. The list is written on-chain before launch and frozen at launch; there is no total cap, first come first
          served.
        </li>
        <li>
          <strong>Early wallets.</strong> 10 partner wallets can buy at the 3% fee from the moment of launch, before this site
          opens to everyone: 15 captains each, 150 in all, at the same rising price as any buyer. Their list is on-chain and
          frozen at launch.
        </li>
        <li>
          The first tide opens <TideFact k="firstDelay" /> after launch, so every buyer can anchor before rewards start.
        </li>
      </ul>

      <h2>Rewards (tides)</h2>
      <ul>
        <li>
          The 1.95% holder share collects in a pot. A tide turns it into stock for anchored captains: 82.5% by rank weight,
          12.5% to the Basket Legends, 5% to the Gold Legend.
        </li>
        <li>
          A tide needs at least <TideFact k="minTide" /> in the pot and opens at most every <TideFact k="interval" />. The
          team&apos;s tide keeper opens it with a price limit for each stock. If a due tide is still unopened 7 days later,
          anyone can open an emergency tide, which pays that tide and anything waiting in ETH, so rewards never get stuck.
        </li>
        <li>
          <strong>Fleets.</strong> Every regular captain is born with a stock trait: ANT, AAPL, GME or RDDT, 221 captains
          each, drawn from the same public seed as the ranks and fixed before launch. It is part of the NFT and never
          changes. At every tide, each fleet&apos;s share is bought in its stock through Quotrons&apos; ETH/xStock pools on
          Calamari, in the same transaction, together with an equal part of the Legends&apos; share. Legends earn a basket
          of all four stocks. If a pool cannot give a fair price at a tide, that swap waits and the next tide buys it.
        </li>
        <li>
          Rewards are paid in stock only. Claim them on the Plunder page whenever you like: the claim pays each stock as it
          is, with no conversion and no Squid fee. If a stock&apos;s issuer has paused transfers, that stock stays owed and the
          rest is paid. Wrapped xStocks track the share price; they are not dividends and are not offered to US persons or in
          every country.
        </li>
      </ul>

      <h2>Team allocation</h2>
      <ul>
        <li>
          <strong>41 of the 888 captains</strong> (4.6%): the Gold Legend plus 40 CAPTAIN. The 40 CAPTAIN sit in a vesting contract
          that releases them evenly over 30 days from launch, with no cliff. Nobody can change the schedule.
        </li>
        <li>The team also receives the 0.3% creator fee and OpenSea royalties.</li>
      </ul>

      <h2>Liquidity</h2>
      <ul>
        <li>
          847 CAPTAIN were placed in the pool at launch. That liquidity, and the ETH buyers pay into it, is locked forever:
          the contracts have no function to withdraw it.
        </li>
        <li>No CAPTAIN can be added to the pool after launch, and the supply never grows.</li>
      </ul>

      <h2>What the owner can and cannot do</h2>
      <p>The owner is a multisig wallet. It can:</p>
      <ul>
        <li>
          Pause transfers, swaps or reward inflows in an emergency. Each pause ends on its own within 24 hours, and the next
          one cannot start until 7 days later.
        </li>
        <li>
          Before launch only: block other trading venues&apos; contracts, so CAPTAIN trades through the Harbour, and let a
          separate guardian blacklist wallets. Both are sealed at launch: after it, nobody can block a wallet or a venue.
          The owner can only lift a block set before launch.
        </li>
        <li>Add the 0.5% liquidity share back into the pool (it can never take liquidity out).</li>
        <li>
          Change the captain NFTs&apos; transfer rules in OpenSea&apos;s registry, which enforces creator royalties. The
          strictest settings would also stop holders from moving their captain NFTs. They never affect CAPTAIN tokens,
          trades in the Harbour or reward claims.
        </li>
        <li>Change the artwork links until the metadata is frozen.</li>
      </ul>
      <p>It cannot move anyone&apos;s tokens or captains, change the fees, mint CAPTAIN or withdraw the pool.</p>

      <h2>Risks</h2>
      <ul>
        <li>These are new contracts. Read the audit status before buying, and only trade what you can afford to lose.</li>
        <li>Prices move along a curve: large buys cost more per captain, large sells get less.</li>
      </ul>

      <h2>Contracts on {chain.name}</h2>
      {deployment ? (
        <table className="table">
          <tbody>
            {CONTRACTS.filter(({ key }) => deployment![key] !== zeroAddress).map(({ key, label }) => {
              const address = String(deployment![key]);
              const link = explorerAddress(address);
              return (
                <tr key={key}>
                  <td>{label}</td>
                  <td>
                    <code>{link ? <a href={link}>{address}</a> : address}</code>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="muted">Not deployed yet.</p>
      )}
    </article>
  );
}
