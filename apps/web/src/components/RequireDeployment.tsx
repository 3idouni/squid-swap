"use client";

import type { ReactNode } from "react";
import { chain, deployment, type Deployment } from "@/lib/network";

/// Renders `children(d)` once the stack exists on this network.
export function RequireDeployment({ children }: { children: (d: Deployment) => ReactNode }) {
  if (!deployment) {
    return (
      <section className="card empty">
        <h2>Not launched yet</h2>
        <p>
          Kraked Captains are not deployed on {chain.name} yet. Follow the announcement channels for the launch date.
        </p>
      </section>
    );
  }
  return <>{children(deployment)}</>;
}
