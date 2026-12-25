import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import localFont from "next/font/local";
import { Providers } from "@/components/Providers";
import { Header } from "@/components/Header";
import { Starfield } from "@/components/night/Starfield";
import { Galaxy } from "@/components/night/Galaxy";
import { CoinStage } from "@/components/night/CoinStage";
import { Toaster } from "@/components/Toasts";
import { isTestStack } from "@/lib/network";
import "./globals.css";
import "./tx.css";
import "./night.css";
import "./launch.css";

// Satoshi (Indian Type Foundry, free licence, self-hosted: src/fonts) for
// headings, text and numbers alike.
const satoshi = localFont({ src: "../fonts/Satoshi-Variable.woff2", weight: "300 900", variable: "--font-body", display: "swap" });

export const metadata: Metadata = {
  metadataBase: new URL("https://squidswap.trade"),
  title: "Squid Swap",
  description: "Kraked Captains on Ink: swap, bridge, anchor your captains and collect the plunder.",
};

export const viewport: Viewport = { themeColor: "#0B0A0F", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={satoshi.variable}>
      <body>
        <Starfield />
        <Galaxy />
        <Providers>
          {isTestStack && (
            <div className="test-banner" role="note">
              <strong>Test deployment on Ink mainnet.</strong> Real ETH, throwaway contracts: this CAPTAIN will be abandoned and
              the real launch is a new deployment. Only trade what you are testing with.
            </div>
          )}
          <Header />
          <CoinStage />
          <main className="main">{children}</main>
          <footer className="footer">
            <div className="footer-inner">
              <span>Squid Swap on Ink</span>
              <Link href="/docs">Docs</Link>
              <Link href="/portfolio">Portfolio</Link>
              <Link href="/admin">Admin</Link>
              <span className="spacer" />
              <span>Contracts are immutable where stated. Read the docs before trading.</span>
            </div>
          </footer>
          <Toaster />
        </Providers>
      </body>
    </html>
  );
}
