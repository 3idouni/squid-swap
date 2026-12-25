"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/// Draws a dialog at the top of the page. A glass card (backdrop-filter)
/// becomes the frame of any fixed-position element inside it, so a dialog
/// left in the card would be sized to the card instead of the screen, and
/// would sit under the sticky header and the phone tab bar.
export function Portal({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => setHost(document.body), []);
  return host ? createPortal(<div className="modal-portal">{children}</div>, host) : null;
}
