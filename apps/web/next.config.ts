import path from "node:path";
import type { NextConfig } from "next";

/// The local build may also be framed by a localhost page standing in for the
/// Safe app in tests.
const isLocal = process.env.NEXT_PUBLIC_NETWORK === "local";
const localFrames = isLocal ? " http://localhost:* http://127.0.0.1:*" : "";
const isDev = process.env.NODE_ENV === "development";

/// Content Security Policy (security review 2026-12-18). What a page may load
/// and where it may send data:
/// - scripts only from this site (Next.js needs its inline bootstrap; no eval,
///   except the dev server's hot reload); no plugins; no <base> hijack; forms
///   post only here
/// - connections only over HTTPS/WSS (RPCs, LI.FI via our proxy, the points
///   API, WalletConnect, Nado), plus the local fork in local builds
/// - images from any HTTPS host (token logos come from many CDNs), never http
/// - frames only WalletConnect/Reown's own verify and wallet pages
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  // The WalletConnect window loads its Inter font from Google Fonts.
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  // The local build also shows test artwork from this computer.
  `img-src 'self' data: blob: https:${isLocal ? " http://127.0.0.1:*" : ""}`,
  "font-src 'self' data: https://fonts.gstatic.com",
  `connect-src 'self' https: wss:${isLocal || isDev ? " http://127.0.0.1:* http://localhost:* ws://localhost:* ws://127.0.0.1:*" : ""}`,
  "frame-src 'self' https://*.walletconnect.com https://*.walletconnect.org https://*.reown.com",
  "worker-src 'self' blob:",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  `frame-ancestors 'self' https://app.safe.global${localFrames}`,
  ...(isLocal || isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CSP },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), browsing-topics=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  // Wallet pop-ups (Coinbase smart wallet) still work; nothing else can grab this window.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
];

const nextConfig: NextConfig = {
  // A stray lockfile in the user's home folder would otherwise be taken as the root.
  outputFileTracingRoot: path.resolve(__dirname),
  reactStrictMode: true,
  poweredByHeader: false,
  /// One public address: www and the old workers.dev address go to the domain.
  /// Temporary (307), so browsers never remember a redirect we might change.
  async redirects() {
    return ["www\\.squidswap\\.trade", "squid-swap\\.[a-z0-9-]+\\.workers\\.dev"].map((host) => ({
      source: "/:path*",
      has: [{ type: "host" as const, value: host }],
      destination: "https://squidswap.trade/:path*",
      permanent: false,
    }));
  },
  /// Launch applications are answered by the Cloudflare worker
  /// (applications.mjs). Locally: npm run applications.
  async rewrites() {
    return isLocal ? [{ source: "/api/applications/:path*", destination: "http://127.0.0.1:8789/api/applications/:path*" }] : [];
  },
  async headers() {
    return [
      // Every page. frame-ancestors: the site may only be framed by itself and
      // the Safe app (where it runs as a Safe App), so no other page can
      // overlay it to trick clicks.
      { source: "/:path*", headers: SECURITY_HEADERS },
      // The Safe app reads the manifest and icon from its own origin.
      ...["/manifest.json", "/safe-app-icon.svg"].map((source) => ({
        source,
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Access-Control-Allow-Methods", value: "GET" },
          { key: "Access-Control-Allow-Headers", value: "X-Requested-With, content-type, Authorization" },
        ],
      })),
    ];
  },
  webpack: (config, { webpack }) => {
    // @wagmi/connectors has a single entry that re-exports every connector.
    // Coinbase's CDP SDK inside it lazily imports x402 payment packages that
    // we never call and do not install; skip them instead of failing.
    config.plugins.push(new webpack.IgnorePlugin({ resourceRegExp: /^@x402\// }));
    // Optional Node-only imports of WalletConnect's logger and storage. They
    // resolve to empty modules: left as externals, the Cloudflare worker
    // bundle would hold require() calls to packages that are not installed.
    config.resolve.alias = { ...config.resolve.alias, "pino-pretty": false, lokijs: false, encoding: false };
    return config;
  },
};

export default nextConfig;
