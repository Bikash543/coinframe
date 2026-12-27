import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { getGlobalDispatcher } from "undici";

const globalPool = getGlobalDispatcher();
const { exchangeGet } = await import("../src/lib/exchangeHttp.mjs");

test("public exchange requests reuse a connection without replaying bodies, following redirects or retrying throttles", async () => {
  const requests = [],
    sockets = new Set();
  const server = createServer((req, res) => {
    sockets.add(req.socket);
    requests.push(req.url);
    if (req.url === "/limit") res.writeHead(429, { "Retry-After": "9" });
    if (req.url === "/redirect") res.writeHead(302, { Location: "/elsewhere" });
    if (req.url === "/delay") return;
    res.end(String(requests.length));
  });
  server.keepAliveTimeout = 15000;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    for (const n of [1, 2, 3, 4]) {
      const response = await exchangeGet(base + "/current", 2500);
      assert.equal(await response.text(), String(n));
      // Give the socket pool a chance to mark this request complete.
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.ok(sockets.size < 4);
    const limit = await exchangeGet(base + "/limit", 2500);
    assert.equal(limit.status, 429);
    assert.equal(limit.headers.get("retry-after"), "9");
    await limit.text();
    await assert.rejects(exchangeGet(base + "/redirect", 2500), { name: "TypeError" });
    await assert.rejects(exchangeGet(base + "/delay", 150), { name: "TimeoutError" });
    const recovered = await exchangeGet(base + "/current", 2500);
    assert.equal(await recovered.text(), "8");
    assert.deepEqual(requests, [
      "/current",
      "/current",
      "/current",
      "/current",
      "/limit",
      "/redirect",
      "/delay",
      "/current",
    ]);
    assert.equal(getGlobalDispatcher(), globalPool);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
