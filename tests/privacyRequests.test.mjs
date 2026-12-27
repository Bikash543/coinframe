import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createContext, Script } from "node:vm";
import ts from "typescript";

// Execute the pre-hydration hook and its real helpers with no network or account client.
const scripts = new Map();
const publicHandshake = { socket: ["wss://data-stream.binance.vision:443/ws"] };
function boot(path, inline = false, saved = null) {
  const requests = [];
  const storage = [];
  const events = new EventTarget();
  const context = createContext({
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    URL,
    URLSearchParams,
    location: new URL(path, "https://coinframe.test"),
    navigator: { onLine: true },
    document: {
      hidden: false,
      createElement: (tag) => ({ tag }),
      head: { appendChild: (link) => requests.push({ ...link }) },
    },
    localStorage: {
      getItem(key) {
        storage.push(key);
        return key === "coinframe.workspace.v1" ? saved : null;
      },
      setItem: (key) => storage.push(["set", key]),
      removeItem: (key) => storage.push(["remove", key]),
      clear: () => storage.push(["clear"]),
    },
    fetch: (...args) => requests.push({ fetch: args }),
    WebSocket: class extends EventTarget {
      static CONNECTING = 0;
      static OPEN = 1;
      readyState = 0;
      close() {
        this.readyState = 3;
      }
      constructor(...args) {
        super();
        requests.push({ socket: args });
      }
      send(data) {
        requests.push({ send: data });
      }
    },
    setTimeout() {},
    clearTimeout() {},
  });
  context.window = context;
  const modules = new Map();
  function load(name) {
    if (name === "./features/MarketChart") return {};
    if (name === "./marketSocket" || name === "./marketWarmup") name = "./lib/" + name.slice(2);
    if (modules.has(name)) return modules.get(name);
    if (!scripts.has(name)) {
      const source = readFileSync(new URL("../src/" + name + ".ts", import.meta.url), "utf8");
      const { outputText } = ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      });
      scripts.set(
        name,
        new Script("(function(exports, require) {" + outputText + "\n})", { filename: name }),
      );
    }
    const exports = {};
    modules.set(name, exports);
    scripts.get(name).runInContext(context)(exports, load);
    return exports;
  }
  const start = () => new Script(load("./lib/marketBoot").marketBoot).runInContext(context);
  if (inline === true) start();
  const { onRouterTransitionStart: navigate } = load("./instrumentation-client");
  if (inline === "late") start();
  return { navigate, requests, storage };
}

test("privacy loads and policy navigation never open market connections or read workspace data", () => {
  for (const path of ["/", "/privacy", "/privacy/?market=ETH#storage", "/login", "/signup"]) {
    const { navigate, requests, storage } = boot(path);
    for (const href of [
      "/privacy#google",
      "/privacy?market=ETH#deletion",
      "/",
      "https://other.test/overview",
    ]) {
      navigate(href);
    }
    assert.deepEqual(requests, [], path);
    assert.deepEqual(storage, [], path);
  }
});

test("quiet pages and protected tools wait for an actual price consumer before opening a socket", () => {
  for (const path of ["/paper-trading", "/strategy-tester", "/journal", "/leaderboard","/scalp-replay","/news","/calendar"]) {
    const { requests, storage } = boot(path + "?market=ETH&note=private#local");
    assert.deepEqual(storage, [], path);
    assert.deepEqual(requests, [], path);
  }
});

test("leaving privacy for a public chart preloads only the selected market", () => {
  const { navigate, requests, storage } = boot("/privacy");
  navigate("/overview?market=eth&note=private#local");
  assert.deepEqual(storage, ["coinframe.workspace.v1"]);
  assert.deepEqual(requests, [
    publicHandshake,
    {
      tag: "link",
      rel: "preload",
      as: "fetch",
      crossOrigin: "anonymous",
      href: "/api/markets?kind=candles&symbol=ETH&interval=60",
    },
  ]);
});

test("parsing the workspace early or late makes one public handshake and reuses one chart preload", () => {
  for (const inline of [true, "late"]) {
    const { requests, storage } = boot(
      "/overview?market=eth&note=private",
      inline,
      JSON.stringify({ symbol: "BTC", interval: 15 }),
    );
    assert.deepEqual(requests, [
      publicHandshake,
      {
        tag: "link",
        as: "fetch",
        rel: "preload",
        crossOrigin: "anonymous",
        href: "/api/markets?kind=candles&symbol=ETH&interval=15",
      },
    ]);
    assert.deepEqual(storage, ["coinframe.workspace.v1"]);
  }
});

test("Signal preloads just its timeframes and open interest once", () => {
  for (const inline of [true, "late"]) {
    const { requests } = boot("/signal", inline);
    assert.deepEqual(
      requests.filter((r) => r.socket),
      [publicHandshake],
    );
    assert.deepEqual(
      requests.filter((r) => r.href).map((r) => r.href),
      [
        ...[5, 15, 60].map(
          (minutes) => "/api/markets?kind=candles&limit=120&symbol=BTC&interval=" + minutes,
        ),
        "/api/signals?symbol=BTC&part=oi",
      ],
    );
  }
});

test("workspace boot never warms account or privacy pages", () => {
  for (const path of ["/privacy", "/login?code=test", "/signup", "/"]) {
    const { requests, storage } = boot(path, true);
    assert.deepEqual(requests, []);
    assert.deepEqual(storage, []);
  }
});
