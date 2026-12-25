"use client";

import type { ComponentPropsWithoutRef } from "react";
import { cleanAmount } from "@/lib/format";

type Props = Omit<ComponentPropsWithoutRef<"input">, "value" | "onChange" | "onBeforeInput" | "inputMode" | "type"> & {
  value: string;
  onValue: (text: string) => void;
  /// Opens the digits-only keyboard on phones. A decimal point can still be
  /// typed: dropping it would turn 2.5 into 25, so the form refuses it instead.
  whole?: boolean;
};

/// An amount field that only takes numbers. Anything else, typed, pasted or
/// dropped, is refused and leaves the field as it was.
export function AmountInput({ value, onValue, whole = false, ...rest }: Props) {
  return (
    <input
      placeholder="0"
      autoComplete="off"
      {...rest}
      inputMode={whole ? "numeric" : "decimal"}
      value={value}
      // Refused here so the cursor stays put; phone keyboards that skip this
      // event are caught in onChange.
      onBeforeInput={(e) => {
        if (!e.data || e.data === "\n") return;
        const el = e.currentTarget;
        const next = value.slice(0, el.selectionStart ?? value.length) + e.data + value.slice(el.selectionEnd ?? value.length);
        if (!e.data.trim() || cleanAmount(next) === null) e.preventDefault();
      }}
      onChange={(e) => {
        const next = cleanAmount(e.target.value);
        if (next !== null) onValue(next);
      }}
    />
  );
}
