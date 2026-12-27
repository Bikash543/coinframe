import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { compileFunction } from "node:vm";
import ts from "typescript";

// Exercise the actual store with isolated browser tabs and controlled RPC responses.
const source = readFileSync(new URL("../src/features/WatchAccount.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source + "\nexport { createWatchlist };", {
  fileName: "WatchAccount.tsx",
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX,
  },
});
const load = compileFunction(outputText, [
  "exports",
  "require",
  "process",
  "window",
  "document",
  "localStorage",
  "navigator",
]);
const key = "market.watchlist.v1.user";
const starters = ["BTC", "ETH", "SOL"];

function browser(t, locks = false) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 100000 });
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, raw) => values.set(key, raw),
  };
  const navigator = { onLine: true };
  if (locks) {
    let tail = Promise.resolve();
    navigator.locks = {
      request(name, { signal }, action) {
        assert.equal(name, key);
        const next = tail.then(() => {
          signal.throwIfAborted();
          return action();
        });
        tail = next.catch(() => {});
        return next;
      },
    };
  }
  const calls = [];
  async function tab(id = "user", deferGuest = false, path = "/overview") {
    const document = Object.assign(new EventTarget(), { hidden: false });
    const window = Object.assign(new EventTarget(), {
      setTimeout,
      clearTimeout,
      location: new URL(path, "https://coinframe.test"),
    });
    let loaded = 0;
    let change;
    const user = { id };
    const session = id ? { user, expires_at: Date.now() / 1000 + 3600 } : null;
    const db = {
      auth: {
        onAuthStateChange(callback) {
          change = callback;
          callback("INITIAL_SESSION", session);
          return { data: { subscription: { unsubscribe() {} } } };
        },
        getSession: () => ({ data: { session } }),
        getUser: () => ({ data: { user } }),
      },
      rpc(name, args) {
        if (name === "coinframe_agreement_accepted") {
          return { setHeader: () => ({ abortSignal: () => ({ data: true }) }) };
        }
        assert.equal(name, "sync_watchlist");
        return {
          abortSignal(signal) {
            const { resolve, reject, promise } = Promise.withResolvers();
            calls.push({
              args,
              signal,
              reply: (data) => resolve({ data }),
              fail: () => reject(Error("Offline")),
            });
            return promise;
          },
        };
      },
    };
    const deps = {
      "@/lib/market": { SYMBOLS: [...starters, "DOGE", "XRP"] },
      "./testWindow": { isPremium: () => false },
      "@supabase/supabase-js": {
        createClient: () => {
          loaded++;
          return db;
        },
      },
    };
    const env = {
      NEXT_PUBLIC_SUPABASE_URL: "http://localhost",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
    };
    const exports = {};
    load(exports, (module) => deps[module] ?? {}, { env }, window, document, storage, navigator);
    const store = exports.createWatchlist();
    const stop = store.mount(deferGuest);
    t.after(stop);
    await setImmediate();
    t.mock.timers.tick(1);
    await setImmediate();
    if (!deferGuest) assert.equal(store.snapshot().userId, id);
    return {
      ...store,
      loaded: () => loaded,
      event: (type, key) => window.dispatchEvent(Object.assign(new Event(type), { key })),
      hide(hidden) {
        document.hidden = hidden;
        document.dispatchEvent(new Event("visibilitychange"));
      },
      logout: () => change("SIGNED_OUT", null),
    };
  }
  return { tab, calls, storage, navigator, saved: () => JSON.parse(storage.getItem(key)) };
}

test("edits during a failed request survive backoff, malformed acknowledgments and a reversal", async (t) => {
  const { tab, calls, saved } = browser(t);
  const view = await tab();
  view.toggle("ETH");
  calls[0].fail();
  await setImmediate();
  assert.equal(view.snapshot().failed, true);
  view.toggle("DOGE");
  view.event("focus");
  t.mock.timers.tick(4999);
  await setImmediate();
  assert.equal(calls.length, 1);
  assert.deepEqual(saved().edits, { ETH: false, DOGE: true });
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(calls[1].args.p_remove, ["ETH"]);
  assert.deepEqual(calls[1].args.p_add, ["DOGE"]);
  calls[1].reply(starters);
  await setImmediate();
  assert.equal(view.snapshot().failed, true);
  assert.deepEqual(saved().edits, { ETH: false, DOGE: true });
  t.mock.timers.tick(10000);
  await setImmediate();
  view.toggle("ETH");
  calls[2].reply(["BTC", "SOL", "DOGE"]);
  await setImmediate();
  assert.deepEqual(calls[3].args.p_add, ["ETH"]);
  calls[3].reply([...starters, "DOGE"]);
  await setImmediate();
  assert.deepEqual(saved(), { list: [...starters, "DOGE"], edits: {} });
  assert.equal(view.snapshot().failed, false);
  assert.equal(view.snapshot().syncing, false);
});

test("two tabs merge edits before storage events arrive and avoid duplicate writes", async (t) => {
  const { tab, calls, saved } = browser(t, true);
  const a = await tab();
  const b = await tab();
  calls[0].reply(starters);
  await setImmediate();
  assert.equal(calls.length, 1);
  a.toggle("BTC");
  await setImmediate();
  b.toggle("XRP");
  await setImmediate();
  assert.deepEqual(saved().edits, { BTC: false, XRP: true });
  assert.equal(calls.length, 2);
  calls[1].reply(["ETH", "SOL"]);
  await setImmediate();
  assert.deepEqual(calls[2].args.p_add, ["XRP"]);
  assert.deepEqual(calls[2].args.p_remove, []);
  calls[2].reply(["ETH", "SOL", "XRP"]);
  await setImmediate();
  a.event("storage", key);
  b.event("storage", key);
  t.mock.timers.tick(30000);
  await setImmediate();
  assert.equal(calls.length, 3);
  assert.deepEqual(saved(), { list: ["ETH", "SOL", "XRP"], edits: {} });
  assert.deepEqual(a.snapshot().list, b.snapshot().list);
});

test("a late response without Web Locks cannot replace a newer confirmed selection", async (t) => {
  const { tab, calls, saved } = browser(t);
  const a = await tab();
  const b = await tab();
  b.toggle("SOL");
  calls[1].reply(starters);
  await setImmediate();
  calls[2].reply(["BTC", "ETH"]);
  await setImmediate();
  calls[0].reply(starters);
  await setImmediate();
  assert.deepEqual(a.snapshot().list, ["BTC", "ETH"]);
  assert.deepEqual(saved().list, ["BTC", "ETH"]);
});

test("hidden and offline tabs resume once, focus is throttled and logout cancels work", async (t) => {
  const { tab, calls, navigator, saved } = browser(t);
  const view = await tab();
  view.toggle("XRP");
  calls[0].fail();
  await setImmediate();
  view.hide(true);
  t.mock.timers.tick(15000);
  view.event("online");
  await setImmediate();
  assert.equal(calls.length, 1);
  view.hide(false);
  view.event("focus");
  await setImmediate();
  calls[1].reply([...starters, "XRP"]);
  await setImmediate();
  view.event("focus");
  await setImmediate();
  assert.equal(calls.length, 2);
  navigator.onLine = false;
  view.toggle("BTC");
  await setImmediate();
  assert.equal(calls.length, 2);
  navigator.onLine = true;
  view.event("online");
  await setImmediate();
  view.logout();
  assert.equal(calls[2].signal.aborted, true);
  calls[2].reply(["ETH", "SOL", "XRP"]);
  t.mock.timers.tick(60000);
  await setImmediate();
  assert.deepEqual(saved().edits, { BTC: false });
  assert.deepEqual(view.snapshot().list, starters);
  assert.equal(calls.length, 3);
});

test("guests share changes locally and keep in-memory changes when writes fail", async (t) => {
  const { tab, calls, storage } = browser(t);
  const a = await tab(null);
  const b = await tab(null);
  a.toggle("BTC");
  b.toggle("DOGE");
  a.event("storage", "market.watchlist.v1.guest");
  assert.deepEqual(a.snapshot().list, ["ETH", "SOL", "DOGE"]);
  storage.setItem = () => {
    throw Error("Blocked");
  };
  a.toggle("XRP");
  a.toggle("ETH");
  assert.deepEqual(a.snapshot().list, ["SOL", "DOGE", "XRP"]);
  assert.equal(a.snapshot().temporary, true);
  assert.equal(calls.length, 0);
});

test("another tab takes over an abandoned edit once, then honors manual retry", async (t) => {
  const { tab, storage, saved, calls } = browser(t);
  const view = await tab();
  calls[0].reply(starters);
  await setImmediate();
  storage.setItem(key, JSON.stringify({ list: starters, edits: { SOL: false, UNKNOWN: true } }));
  view.event("storage", key);
  assert.deepEqual(view.snapshot().list, ["BTC", "ETH"]);
  assert.equal(view.snapshot().syncing, true);
  t.mock.timers.tick(14999);
  await setImmediate();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(calls[1].args.p_remove, ["SOL"]);
  calls[1].fail();
  await setImmediate();
  const manual = view.sync();
  await setImmediate();
  calls[2].reply(["BTC", "ETH"]);
  await manual;
  t.mock.timers.tick(120000);
  await setImmediate();
  assert.equal(calls.length, 3);
  assert.deepEqual(saved(), { list: ["BTC", "ETH"], edits: {} });
});

test("denied locks and a storage interruption do not discard pending in-memory edits", async (t) => {
  const { tab, storage, navigator, calls, saved } = browser(t);
  navigator.locks = {
    request: async () => {
      throw new DOMException("Blocked", "SecurityError");
    },
  };
  const view = await tab();
  calls[0].reply(starters);
  await setImmediate();
  view.toggle("SOL");
  await setImmediate();
  const read = storage.getItem;
  const write = storage.setItem;
  storage.getItem = storage.setItem = () => {
    throw Error("Blocked");
  };
  view.toggle("XRP");
  assert.equal(view.snapshot().temporary, true);
  assert.deepEqual(view.snapshot().list, ["BTC", "ETH", "XRP"]);
  storage.getItem = read;
  storage.setItem = write;
  calls[1].reply(["BTC", "ETH"]);
  await setImmediate();
  assert.deepEqual(calls[2].args.p_add, ["XRP"]);
  calls[2].reply(["BTC", "ETH", "XRP"]);
  await setImmediate();
  assert.deepEqual(saved(), { list: ["BTC", "ETH", "XRP"], edits: {} });
  assert.equal(view.snapshot().temporary, false);
});

test("a late read cannot revive a removed symbol while another edit is pending", async (t) => {
  const { tab, calls, saved } = browser(t);
  const a = await tab();
  const b = await tab();
  b.toggle("SOL");
  calls[1].reply(starters);
  await setImmediate();
  calls[2].reply(["BTC", "ETH"]);
  await setImmediate();
  b.toggle("XRP");
  calls[0].reply(starters);
  await setImmediate();
  assert.deepEqual(a.snapshot().list, ["BTC", "ETH", "XRP"]);
  assert.deepEqual(saved().list, ["BTC", "ETH", "XRP"]);
  calls[3].reply(["BTC", "ETH", "XRP"]);
  await setImmediate();
  assert.deepEqual(saved().list, ["BTC", "ETH", "XRP"]);
});

test("a guest skips the account SDK and an explicit request starts it only once", async (t) => {
  const { tab } = browser(t);
  const view = await tab(null, true, "/overview?market=ETH");
  assert.equal(view.loaded(), 0);
  assert.equal(view.snapshot().ready, true);
  assert.equal(view.snapshot().userId, null);
  view.prepareAuth();
  view.prepareAuth();
  await setImmediate();
  assert.equal(view.loaded(), 1);
});

test("a session appearing in another tab triggers full verification", async (t) => {
  const { tab, storage } = browser(t);
  const view = await tab("user", true);
  assert.equal(view.loaded(), 0);
  assert.equal(view.snapshot().userId, null);
  storage.setItem("sb-localhost-auth-token", "other-tab");
  view.event("storage", "sb-localhost-auth-token");
  await setImmediate();
  assert.equal(view.loaded(), 1);
  assert.equal(view.snapshot().userId, null);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(view.snapshot().userId, "user");
});

test("a stored session or sign-in redirect never goes through deferred guest startup", async (t) => {
  const { tab, storage } = browser(t);
  for (const path of [
    "/login?code=allowed",
    "/login#error=access_denied",
    "/login?error_description=cancelled",
  ]) {
    const view = await tab("user", true, path);
    assert.equal(view.loaded(), 1);
    assert.equal(view.snapshot().userId, "user");
  }
  storage.setItem("sb-localhost-auth-token", "existing-session");
  const existing = await tab("user", true);
  assert.equal(existing.loaded(), 1);
  assert.equal(existing.snapshot().userId, "user");
});
