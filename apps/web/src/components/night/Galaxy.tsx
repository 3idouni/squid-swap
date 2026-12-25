"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/// Moving galaxies behind some pages (owner, 2026-12-25): the galaxy squid
/// from the owner's NFT floats behind Swap and Bridge, the four captains stand
/// beside Captains. It lives in the layout, so the squids keep floating when
/// you go from Swap to Bridge. Without WebGL the plain stars behind it stay.
const SCENES = {
  squid: { load: () => import("./galaxy-scene"), className: "" },
  crew: { load: () => import("./crew-scene"), className: " crew-sky" },
};
const PAGES: Record<string, keyof typeof SCENES> = { "/swap": "squid", "/bridge": "squid", "/captains": "crew" };

export function Galaxy() {
  const kind = PAGES[usePathname()];
  return kind ? <Backdrop key={kind} kind={kind} /> : null;
}

function Backdrop({ kind }: { kind: keyof typeof SCENES }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);

  // Loaded after the page, so the tools come first.
  useEffect(() => {
    let stop: (() => void) | undefined;
    let gone = false;
    SCENES[kind].load().then((m) => {
      if (!gone && ref.current) stop = m.mount(ref.current, setReady);
    });
    return () => {
      gone = true;
      stop?.();
    };
  }, [kind]);

  return (
    <div className={`ocean night-sky galaxy${SCENES[kind].className}${ready ? " ready" : ""}`} aria-hidden>
      <canvas ref={ref} />
    </div>
  );
}
