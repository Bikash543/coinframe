import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";

function httpsOrigin(value) {
  const url = new URL(value);
  assert.ok(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/" &&
      !["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].includes(url.hostname),
  );
  return url.origin;
}

try {
  const origin = httpsOrigin(
    process.env.SITE_URL ||
      (process.env.NETLIFY === "true" && process.env.URL) ||
      (process.env.VERCEL_PROJECT_PRODUCTION_URL &&
        "https://" + process.env.VERCEL_PROJECT_PRODUCTION_URL),
  );
  httpsOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!/^sb_publishable_[A-Za-z0-9_-]{15,}$/.test(key || "")) throw Error("key");
  for (const [key, value] of Object.entries(process.env)) {
    if (
      key.startsWith("NEXT_PUBLIC_") &&
      (/SERVICE_ROLE|SECRET|PRIVATE_KEY|DB_PASSWORD/.test(key) || value?.startsWith("sb_secret_"))
    )
      throw Error("private config");
  }
  console.log("Public origins and key format checked for", origin);
} catch {
  console.error(
    "Check SITE_URL, NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY. Use HTTPS origins and keep secrets out of NEXT_PUBLIC_ variables.",
  );
  process.exit(1);
}
const manifest = JSON.parse(await readFile("src/lib/archives.json", "utf8"));
assert.ok(manifest.BTC && manifest.ETH, "Core history is missing");
for (const [symbol, info] of Object.entries(manifest)) {
  assert.match(symbol, /^[A-Z0-9]{1,20}$/);
  const buf = await readFile("history/" + symbol + "USDT-5m.csv.gz");
  assert.equal(
    createHash("sha256").update(buf).digest("hex"),
    info.sha256,
    "Incorrect archive for " + symbol,
  );
  assert.ok(gunzipSync(buf, { maxOutputLength: 32 * 1024 * 1024 }).length > 0);
}
await readFile("public/coinframe-push.js");
console.log(Object.keys(manifest).length, "compressed market archives and notification worker checked.");
