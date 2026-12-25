"use client";

import { useEffect, useState } from "react";
import { GATEWAYS, isHidden, useArtwork, type Collection } from "@/lib/launch";
import { BrandMark } from "../brand";

/// One picture from a collection's IPFS folder. Falls back to our mark while
/// it loads, when no gateway has it, or when we hid the collection.
export function Artwork({ c, file, alt }: { c: Collection; file: string; alt: string }) {
  const hidden = isHidden(c.token);
  const meta = useArtwork(hidden ? undefined : c.baseURI, file);
  return <IpfsImage path={meta.data?.image} alt={alt} />;
}

export function IpfsImage({ path, alt }: { path: string | undefined; alt: string }) {
  const [gateway, setGateway] = useState(0);
  useEffect(() => setGateway(0), [path]);
  if (!path || gateway >= GATEWAYS.length) return <BrandMark />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={GATEWAYS[gateway] + path}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setGateway(gateway + 1)}
    />
  );
}
