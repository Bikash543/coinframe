import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";

const origin = new URL(process.env.CHECK_ORIGIN || "http://127.0.0.1:3000");
if (!["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname))
  throw new Error("Run the smoke checks on your own local production build.");
const pages = [
  "",
  "overview",
  "signal",
  "scalp-radar",
  "scalp-replay",
  "risk-planner",
  "market-rotation",
  "heatmap",
  "compare",
  "watchlist",
  "strategy-tester",
  "paper-trading",
  "journal",
  "leaderboard",
  "derivatives",
  "news",
  "calendar",
  "login",
  "signup",
  "privacy",
];
const personal = new Set(["watchlist", "strategy-tester", "paper-trading", "journal", "leaderboard", "login", "signup"]);
async function check(path, expected = 200) {
  const response = await fetch(new URL(path, origin), {
    signal: AbortSignal.timeout(25000),
    redirect: "error",
  });
  assert.equal(response.status, expected, path + " returned " + response.status);
  return response;
}
const health = await check("/api/health");
assert.equal((await health.json()).status, "ok");
const sitemap = await (await check("/sitemap.xml")).text();
const robots = await (await check("/robots.txt")).text();
assert.match(robots, /Sitemap: https:\/\//);
const entries = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), (m) => m[1]);
assert.equal(entries.length, pages.length - personal.size);
const canonicalOrigin = new URL(entries[0]).origin;
assert.ok(robots.includes(canonicalOrigin + "/sitemap.xml"));
for (const slug of pages) {
  const path = "/" + slug;
  const response = await check(path);
  const page = await response.text();
  assert.doesNotMatch(page, /href="\/(?:whale-tracker|order-flow|unusual-activity|signal-lab)(?:["?#])/);
  if (!slug) {
    assert.match(page,/href="\/scalp-radar"/);
    assert.match(page,/aria-label="Play replay"/);
    assert.ok(page.includes('href="#leaderboard"') && page.includes('id="leaderboard"'));
    assert.match(page, /Example rankings/);
  }
  assert.match(page, /<title>[^<]*Coinframe[^<]*<\/title>/i, path);
  assert.match(response.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.has("x-powered-by"), false);
  assert.equal(entries.includes(canonicalOrigin + path), !personal.has(slug), path);
  assert.equal(/<meta name="robots" content="[^"]*noindex/.test(page), personal.has(slug), path);
  if (!personal.has(slug))
    assert.ok(
      page.includes('rel="canonical" href="' + canonicalOrigin + path + '"'),
      "Missing canonical for " + path,
    );
}
assert.match((await check("/coinframe-push.js")).headers.get("cache-control") || "", /no-cache/);
await check("/manifest.webmanifest");
const invalidLimit = await check("/api/markets?kind=candles&limit=50000", 400);
assert.equal(invalidLimit.headers.get("netlify-vary"), "query", "API cache must vary by query");
await check("/api/markets?symbol=INVALID_PAIR", 400);
await check("/api/markets?kind=trades&group=0",400);
for(const path of ["/whale-tracker","/order-flow","/signal-lab","/unusual-activity"]) await check(path,404);
await check("/api/markets/breadth?source=invalid",400);
console.log(
  "All",
  pages.length,
  "pages, headers, metadata, worker, manifest and invalid market parameters passed.",
);
if (process.argv.includes("--bench")) {
  // This is deliberately limited to localhost and same-origin read-only requests.
  // Requests reuse public data. No simulated trades, emails or Supabase writes.
  const paths = [
    "/",
    "/overview",
    "/news",
    "/signal",
    "/scalp-radar",
    "/scalp-replay",
    "/heatmap",
    "/api/markets?kind=featured",
    "/api/markets?kind=tickers",
    "/api/markets?kind=candles&symbol=BTC&interval=60&limit=4",
  ];
  const times = [];
  const sizes = {};
  for (const path of paths.concat("/api/markets?kind=candles&symbol=BTC&interval=60")) {
    const resp = await check(path);
    const body = await resp.text();
    sizes[path] = Buffer.byteLength(body);
    if (path.includes("featured")) assert.ok(JSON.parse(body).tickers.length <= 4);
    if (path.includes("limit=4")) assert.equal(JSON.parse(body).candles.length, 4);
  }
  console.log("Uncompressed bytes", sizes);
  const start = performance.now();
  await Promise.all(
    Array.from({ length: 20 }, async (_, worker) => {
      for (let i = 0; i < 20; i++) {
        const at = performance.now();
        const res = await check(paths[(i + worker) % paths.length]);
        await res.arrayBuffer();
        times.push(performance.now() - at);
      }
    }),
  );
  times.sort((a, b) => a - b);
  console.log({
    concurrent: 20,
    requests: times.length,
    seconds: +((performance.now() - start) / 1000).toFixed(2),
    p50Ms: Math.round(times[Math.ceil(times.length * 0.5) - 1]),
    p95Ms: Math.round(times[Math.ceil(times.length * 0.95) - 1]),
  });
}
