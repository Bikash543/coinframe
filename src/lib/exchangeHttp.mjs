import { Agent } from "undici";

// Server-only, shared by public exchange GETs. Keep sockets for the next
// 20–40s refresh without polling, caching responses or changing global fetch.
// Leave room for the two eight-worker scan lanes and interactive charts.
const pool = new Agent({
  connections: 24,
  keepAliveTimeout: 50_000,
  keepAliveMaxTimeout: 55_000,
  allowH2: false,
});

// Respect environments that supply their own proxy routing.
const useDefault = !!(
  process.env.HTTPS_PROXY ||
  process.env.https_proxy ||
  process.env.HTTP_PROXY ||
  process.env.http_proxy ||
  process.env.ALL_PROXY ||
  process.env.all_proxy ||
  process.env.NODE_USE_ENV_PROXY === "1"
);

// Known restricted function regions cannot serve Bybit V5 public data.
// Avoid a guaranteed 403 and let the other eligible providers proceed.
export function bybitRegionAvailable() {
  return !/^(us|cn)-/i.test(process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "");
}

/** @param {string} url @param {number} timeout */
export function exchangeGet(url, timeout) {
  return fetch(url, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
    ...(useDefault ? {} : { dispatcher: pool }),
  });
}
