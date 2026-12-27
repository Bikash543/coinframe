import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { blank, parseAccount } from "../src/features/engine.ts";
import { paperStore } from "../src/features/paperSync.ts";
import { isPremium } from "../src/features/testWindow.ts";

// Use the same isolated browser approach as watchlistSync, with a controllable auth subscription.
function feature(file, expose) {
  const source = readFileSync(new URL("../src/features/" + file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source + "\nexport { " + expose + " };", {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  return compileFunction(outputText, [
    "exports",
    "require",
    "process",
    "window",
    "document",
    "localStorage",
    "navigator",
  ]);
}
const watch = feature("WatchAccount.tsx", "createWatchlist");
const paper = feature("PaperCloud.tsx", "connect");

async function browser(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 100000 });
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const window = Object.assign(new EventTarget(), {
    setTimeout,
    clearTimeout,
    localStorage: storage,
    location: new URL("http://localhost/login"),
  });
  const checks = [];
  const synced = [];
  const wallets = [];
  let change,
    session = null;
  const db = {
    auth: {
      onAuthStateChange(callback) {
        change = callback;
        change("INITIAL_SESSION", session);
        return { data: { subscription: { unsubscribe() {} } } };
      },
      getSession: () => ({ data: { session } }),
      getUser(token) {
        const identity = Promise.withResolvers();
        checks.push({ token, identity, consent: Promise.withResolvers() });
        return identity.promise;
      },
    },
    rpc(name, args) {
      if (name === "coinframe_agreement_accepted") {
        const check = checks.at(-1);
        return {
          setHeader(field, value) {
            check.header = [field, value];
            return { abortSignal: () => check.consent.promise };
          },
        };
      }
      if (name === "sync_watchlist") {
        synced.push(args.p_owner);
        return { abortSignal: () => ({ data: ["ETH"] }) };
      }
      assert.equal(name, "sync_paper_account");
      return {
        abortSignal(signal) {
          const reply = Promise.withResolvers();
          wallets.push({ args, signal, reply });
          return reply.promise;
        },
      };
    },
  };
  const deps = {
    "@/lib/market": { SYMBOLS: ["BTC", "ETH", "SOL"] },
    "./testWindow": { isPremium },
    "@supabase/supabase-js": { createClient: () => db },
    "./engine": { parseAccount },
    "./paperSync": { paperStore },
    "./WatchAccount": {},
  };
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "http://localhost",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  };
  const load = (fn, exports) =>
    fn(exports, (name) => deps[name] ?? {}, { env }, window, new EventTarget(), storage, {
      onLine: true,
    });
  const auth = deps["./WatchAccount"];
  const cloud = {};
  load(watch, auth);
  load(paper, cloud);
  const store = auth.createWatchlist();
  t.after(store.mount());
  await setImmediate();

  async function login(id) {
    session = { user: { id }, access_token: "test-" + id, expires_at: Date.now() / 1000 + 3600 };
    change("SIGNED_IN", session);
    t.mock.timers.tick(1);
    await setImmediate();
    const check = checks.at(-1);
    assert.equal(check.token, session.access_token);
    assert.deepEqual(check.header, ["Authorization", "Bearer " + check.token]);
    return async (accepted, user = { id }) => {
      check.identity.resolve({ data: { user } });
      check.consent.resolve({ data: accepted });
      await setImmediate();
    };
  }
  function logout() {
    session = null;
    change("SIGNED_OUT", session);
  }
  return {
    ...store,
    login,
    logout,
    checks,
    synced,
    wallets,
    storage,
    token: auth.accountToken,
    connect: cloud.connect,
  };
}

test("a late verification cannot replace the current account or restore it after logout", async (t) => {
  const b = await browser(t);
  assert.equal(b.snapshot().ready, true);
  assert.equal(b.checks.length, 0);
  b.toggle("ETH");
  const first = await b.login("a");
  const second = await b.login("b");
  assert.equal(b.snapshot().userId, null);
  assert.deepEqual(b.synced, []);
  await second(true);
  await first(true, { id: "a", app_metadata: { plan: "premium" } });
  assert.equal(b.snapshot().userId, "b");
  assert.equal(b.snapshot().premium, false);
  assert.deepEqual(b.synced, ["b"]);
  assert.equal(await b.token("b"), "test-b");
  await assert.rejects(b.token("a"));

  const next = await b.login("c");
  assert.equal(b.snapshot().userId, null);
  assert.deepEqual(b.snapshot().list, ["BTC", "SOL"]);
  b.logout();
  await next(true);
  await assert.rejects(b.token("c"));
  assert.equal(b.snapshot().userId, null);
  assert.deepEqual(b.synced, ["b"]);
});

test("missing consent, an unexpected identity and malformed consent all keep private data hidden", async (t) => {
  const b = await browser(t);
  const pending = await b.login("a");
  await pending(false);
  assert.equal(b.snapshot().pendingAgreement, true);
  assert.equal(b.snapshot().userId, null);
  for (const [answer, user] of [
    [true, { id: "b" }],
    [true, { id: "a", is_anonymous: true }],
    ["true", { id: "a" }],
  ]) {
    const finish = await b.login("a");
    await finish(answer, user);
    assert.equal(b.snapshot().authFailed, true);
    assert.equal(b.snapshot().userId, null);
    assert.equal(b.snapshot().pendingAgreement, false);
  }
  assert.deepEqual(b.synced, []);
});

test("an identity response alone cannot unlock an account while consent is delayed past expiry", async (t) => {
  const b = await browser(t);
  const finish = await b.login("a");
  b.checks[0].identity.resolve({ data: { user: { id: "a" } } });
  await setImmediate();
  assert.equal(b.snapshot().userId, null);
  assert.deepEqual(b.synced, []);
  t.mock.timers.tick(3_600_000);
  await finish(true);
  assert.equal(b.snapshot().authFailed, true);
  assert.equal(b.snapshot().userId, null);
  assert.deepEqual(b.synced, []);
});

test("a superseded consent result for the same owner cannot undo a newer approval", async (t) => {
  const b = await browser(t);
  const old = await b.login("a");
  const current = await b.login("a");
  await current(true);
  await old(false);
  assert.equal(b.snapshot().userId, "a");
  assert.equal(b.snapshot().pendingAgreement, false);
  assert.deepEqual(b.synced, ["a"]);
});

test("switching owners aborts the previous wallet read and rejects stale trade callbacks", async (t) => {
  const b = await browser(t);
  const first = await b.login("a");
  await first(true);
  const a = b.connect(b.snapshot().userId);
  const stop = a.start();
  await setImmediate();
  const second = await b.login("b");
  assert.equal(b.snapshot().userId, null);
  stop(); // Dashboard unmounts the old TradingWorkspace as soon as the owner clears.
  assert.equal(b.wallets[0].signal.aborted, true);
  await second(true);
  const next = b.connect(b.snapshot().userId);
  t.after(next.start());
  await setImmediate();
  assert.deepEqual(
    b.wallets.map(({ args }) => args),
    [
      { p_owner: "a", p_base: null, p_account: null },
      { p_owner: "b", p_base: null, p_account: null },
    ],
  );
  function reply(index, balance) {
    b.wallets[index].reply.resolve({
      data: { state: "snapshot", revision: crypto.randomUUID(), account: { ...blank, balance } },
    });
  }
  reply(1, 9200);
  await setImmediate();
  reply(0, 8400);
  await setImmediate();
  assert.equal(a.save(a.snapshot().account, blank), false);
  assert.equal(b.storage.getItem(a.key), null);
  assert.equal(next.snapshot().account.balance, 9200);
  assert.equal(JSON.parse(b.storage.getItem(next.key)).balance, 9200);
});

test("same-account verification cannot extend a previously verified session past its expiry", async t=>{
  const b=await browser(t);
  const first=await b.login("a");
  await first(true);
  assert.equal(b.snapshot().userId,"a");
  t.mock.timers.tick(3_599_900);
  const confirm=await b.login("a");
  assert.equal(b.snapshot().userId,"a");
  t.mock.timers.tick(150);
  assert.equal(b.snapshot().userId,null);
  assert.equal(b.snapshot().ready,false);
  await confirm(true);
  assert.equal(b.snapshot().userId,"a");
  assert.equal(b.snapshot().ready,true);
});

test("a repeat auth event preserves the pending form only for its verified identity",async t=>{
  const b=await browser(t);
  const first=await b.login("a");
  await first(false);
  assert.equal(b.snapshot().agreementFor,"a");
  const same=await b.login("a");
  assert.equal(b.snapshot().agreementFor,"a");
  await same(false);
  const other=await b.login("b");
  assert.equal(b.snapshot().agreementFor,null);
  assert.equal(b.snapshot().userId,null);
  await assert.rejects(b.token("a"),/account changed/);
  await other(false);
  assert.equal(b.snapshot().agreementFor,"b");
  assert.equal(b.snapshot().userId,null);
  b.logout();
  assert.equal(b.snapshot().agreementFor,null);
});
