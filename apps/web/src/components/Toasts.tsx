"use client";

import { useEffect, useState, type ReactNode } from "react";

/// Minimal toast notifications: `toast({...})` from anywhere, one
/// <Toaster /> in the layout. No dependency; auto-dismiss after a few seconds.
export type ToastInput = { kind?: "ok" | "error" | "info"; title: string; body?: ReactNode; ms?: number };
type ToastItem = ToastInput & { id: number };

let nextId = 1;
const listeners = new Set<(t: ToastItem) => void>();

export function toast(t: ToastInput) {
  const item = { ...t, id: nextId++ };
  listeners.forEach((l) => l(item));
}

export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => {
    const add = (t: ToastItem) => {
      setItems((xs) => [...xs.slice(-3), t]);
      setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== t.id)), t.ms ?? (t.kind === "error" ? 7000 : 4000));
    };
    listeners.add(add);
    return () => void listeners.delete(add);
  }, []);
  return (
    <div className="toasts" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind ?? "info"}`} role={t.kind === "error" ? "alert" : "status"}>
          <span className="toast-icon" aria-hidden>
            {t.kind === "ok" ? "✓" : t.kind === "error" ? "!" : "i"}
          </span>
          <div className="toast-body">
            <strong>{t.title}</strong>
            {t.body && <div className="small muted">{t.body}</div>}
          </div>
          <button className="icon-btn" style={{ width: 24, height: 24, fontSize: 14 }} aria-label="Dismiss" onClick={() => setItems((xs) => xs.filter((x) => x.id !== t.id))}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
