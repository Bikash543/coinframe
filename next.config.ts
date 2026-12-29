import type { NextConfig } from "next";
const endpoint = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
const auth = endpoint && URL.canParse(endpoint) ? new URL(endpoint).origin : "";
const policy = [
  "default-src 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "form-action 'self'",
  // Static App Router pages carry inline React bootstrap and theme scripts.
  "script-src 'self' 'unsafe-inline'",
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "worker-src 'self'",
  "connect-src 'self' https://data-api.binance.vision https://api.bytick.com/v5/market/ wss://data-stream.binance.vision wss://stream.binance.com:443 wss://stream.binance.com:9443 wss://stream.bybit.com wss://api.gateio.ws wss://fx-ws.gateio.ws " +
    auth,
].join("; ");

const nextConfig: NextConfig = {
  devIndicators: false,
  poweredByHeader: false,
  ...(process.env.COINFRAME_STANDALONE === "1" ? { output: "standalone" as const } : {}),
  async headers() {
    const headers = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
    ];
    if (process.env.NODE_ENV === "production") {
      headers.push({ key: "Content-Security-Policy", value: policy });
    }
    return [
      { source: "/:path*", headers },
      {
        source: "/coinframe-push.js",
        headers: [{ key: "Cache-Control", value: "no-cache, must-revalidate" }],
      },
      {
        source: "/api/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          // The Netlify Next.js adapter otherwise varies only by its internal query keys.
          { key: "Netlify-Vary", value: "query" },
        ],
      },
    ];
  },
  outputFileTracingRoot: process.cwd(),
  outputFileTracingIncludes: { "/api/scalp": ["./history/scalp/*.json.gz"], "/\\[section\\]": ["./history/*USDT-5m.csv.gz"] },
  async redirects() {
    return [{ source: "/screener", destination: "/signal", permanent: true }];
  },
  turbopack: {
    root: process.cwd(),
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
};
export default nextConfig;
