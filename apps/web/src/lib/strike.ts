/// Lightning on the home ocean when the swap card does something worth
/// celebrating. The swap card fires it; the ocean scene (when it's on the
/// page) listens. Power 0..1: 0.6 when a swap is sent, 1 when it's confirmed.
const EVENT = "squid:strike";

export function strike(power = 1) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<number>(EVENT, { detail: power }));
}

export function onStrike(cb: (power: number) => void) {
  const handler = (e: Event) => cb((e as CustomEvent<number>).detail ?? 1);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}
