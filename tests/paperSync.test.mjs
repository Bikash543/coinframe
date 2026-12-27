import test from "node:test";
import assert from "node:assert/strict";
import { paperStore } from "../src/features/paperSync.ts";
import {
  parseAccount,
  rankedCash,
  placeOrder,
  processQuote,
  blank,
  openPosition,
  closePosition,
  adjustFunds,
  realizedProfit,
} from "../src/features/engine.ts";
import { applyFunding } from "../src/features/paperFunding.ts";
import { annotate } from "../src/features/journal.ts";
const id = "acct-a",
  tick = () => new Promise((resolve) => setImmediate(resolve));
const wallet = (balance) => ({ ...blank, balance });
const rev = () => crypto.randomUUID();
function memory() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
}
function device(api, storage = memory(), owner = id) {
  const store = paperStore(owner, { parse: parseAccount, storage: () => storage, sync: api });
  return { ...store, storage };
}
function server(initial) {
  let data = initial ? { revision: rev(), account: initial } : null;
  const calls = [];
  return {
    get: () => data,
    calls,
    async sync(base, account) {
      calls.push({ base, account });
      if (account && base === (data?.revision ?? null)) {
        data = { revision: rev(), account };
        return { state: "saved", revision: data.revision };
      }
      if (!data) return { state: "empty" };
      if (data.revision === base) return { state: "unchanged", revision: base };
      return { state: "snapshot", ...data };
    },
  };
}
test("an empty device pulls an existing account without uploading an empty wallet", async (t) => {
  const cloud = server(wallet(1234.56));
  const local = device(cloud.sync);
  t.after(local.start());
  assert.equal(local.snapshot().status, "loading");
  assert.equal(local.save(local.snapshot().account, blank), false);
  await tick();
  assert.equal(local.snapshot().account.balance, 1234.56);
  assert.deepEqual(cloud.calls, [{ base: null, account: null }]);
  local.refresh(true);
  await tick();
  assert.deepEqual(cloud.calls[1], { base: cloud.get().revision, account: null });
  assert.equal(local.snapshot().status, "saved");
});
test("existing local wallet, paper orders and journal migrate together into an empty account", async (t) => {
  const open = openPosition(blank, { symbol: "BTC", price: 100, asOf: 2000 }, 2000, 100, 5, "Long");
  const closed = closePosition(
    open,
    open.positions[0].id,
    { symbol: "BTC", price: 110, asOf: 3000 },
    3000,
  );
  const reviewed = annotate(closed, closed.history[0], { note: "review", tags: ["tag"] });
  const local = openPosition(reviewed, { symbol: "BTC", price: 120, asOf: 4000 }, 4000, 50, 4, "Short");
  const cloud = server();
  const a = device(cloud.sync);
  a.storage.setItem(a.key, JSON.stringify(local));
  t.after(a.start());
  await tick();
  const b = device(cloud.sync);
  t.after(b.start());
  await tick();
  assert.deepEqual(b.snapshot().account, local);
  assert.equal(b.snapshot().account.history[0].review.note, "review");
  assert.equal(b.snapshot().account.positions.length, 1);
  assert.equal(cloud.calls.length, 2);
  assert.equal("_cloud" in cloud.get().account, false);
});
test("two devices diverge, pause trading and explicitly choose either copy with revision protection", async (t) => {
  const cloud = server(wallet(9100)),
    a = device(cloud.sync),
    b = device(cloud.sync);
  t.after(a.start());
  t.after(b.start());
  await tick();
  assert(a.save(a.snapshot().account, wallet(9200)));
  await tick();
  assert(b.save(b.snapshot().account, wallet(9300)));
  await tick();
  assert.equal(cloud.get().account.balance, 9200);
  assert.equal(b.snapshot().status, "conflict");
  assert.equal(b.save(b.snapshot().account, wallet(9400)), false);
  const stale = b.snapshot().conflict;
  a.save(a.snapshot().account, wallet(9150));
  await tick();
  b.resolve(stale, "local");
  await tick();
  assert.equal(b.snapshot().conflict.account.balance, 9150);
  b.resolve(stale, "cloud");
  await tick();
  assert.equal(b.snapshot().account.balance, 9300);
  b.resolve(b.snapshot().conflict, "local");
  await tick();
  assert.equal(cloud.get().account.balance, 9300);
  a.save(a.snapshot().account, wallet(11100));
  await tick();
  a.resolve(a.snapshot().conflict, "cloud");
  await tick();
  assert.equal(a.snapshot().account.balance, 9300);
  assert.equal(a.snapshot().dirty, false);
});
test("edits made during a slow save are flushed using the acknowledged revision", async (t) => {
  const cloud = server();
  let unblock;
  const local = device(async (base, account) => {
    if (account?.balance === 9000)
      await new Promise((resolve) => {
        unblock = resolve;
      });
    return cloud.sync(base, account);
  });
  t.after(local.start());
  await tick();
  const old = local.snapshot().account;
  local.save(old, wallet(9000));
  assert.equal(local.save(old, wallet(8000)), false);
  local.save(local.snapshot().account, wallet(10020));
  unblock();
  await tick();
  assert.equal(cloud.get().account.balance, 10020);
  assert.equal(local.snapshot().dirty, false);
  assert.equal(cloud.calls.length, 3);
});
test("offline edits survive reload, stay per-owner and are retried online", async (t) => {
  const storage = memory(),
    a = device(async () => {
      throw Error("offline");
    }, storage);
  const stop = a.start();
  await tick();
  assert.equal(a.snapshot().status, "offline");
  a.save(a.snapshot().account, wallet(8123));
  stop();
  const cloud = server(),
    b = device(cloud.sync, storage, "acct-b");
  t.after(b.start());
  await tick();
  assert.equal(b.snapshot().account.balance, 10000);
  assert.equal(cloud.get(), null);
  const a2 = device(cloud.sync, storage);
  t.after(a2.start());
  await tick();
  assert.equal(cloud.get().account.balance, 8123);
});
test("a lost response with the same content in different key order avoids a false conflict", async (t) => {
  const cloud = server({ pending: [], positions: [], balance: 8520, history: [] }),
    a = device(cloud.sync);
  a.storage.setItem(a.key, JSON.stringify(wallet(8520)));
  t.after(a.start());
  await tick();
  assert.equal(a.snapshot().status, "saved");
  assert.equal(a.snapshot().revision, cloud.get().revision);
});
test("stale server replies are ignored on unmount, invalid responses preserve local trades", async (t) => {
  let release;
  const local = device(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const stop = local.start();
  stop();
  release({ state: "snapshot", revision: rev(), account: wallet(5000) });
  await tick();
  assert.equal(local.storage.getItem(local.key), null);
  const b = device(async () => ({ state: "snapshot", revision: rev(), account: { balance: -1 } }));
  b.storage.setItem(b.key, JSON.stringify(wallet(321)));
  t.after(b.start());
  await tick();
  assert.equal(b.snapshot().status, "offline");
  assert.equal(b.snapshot().account.balance, 321);
});
test("a second tab cannot overwrite a changed local wallet with a stale edit", async (t) => {
  const cloud = server(),
    storage = memory(),
    a = device(cloud.sync, storage),
    b = device(cloud.sync, storage);
  t.after(a.start());
  t.after(b.start());
  await tick();
  a.save(a.snapshot().account, wallet(1234));
  assert.equal(b.save(b.snapshot().account, wallet(6789)), false);
  await tick();
  b.storageChanged();
  await tick();
  assert.equal(cloud.get().account.balance, 1234);
  assert.equal(b.snapshot().account.balance, 1234);
});
test("blocked browser storage still supports signed-in cloud trading", async (t) => {
  const blocked = () => {
    throw Error("disabled");
  };
  const cloud = server(wallet(8750)),
    a = device(cloud.sync, { getItem: blocked, setItem: blocked });
  t.after(a.start());
  await tick();
  assert.equal(a.snapshot().privateMode, true);
  assert.equal(a.snapshot().account.balance, 8750);
  a.save(a.snapshot().account, wallet(9001));
  await tick();
  assert.equal(cloud.get().account.balance, 9001);
});
test("corrupt browser data restores from a valid cloud copy or offers reset without uploading it", async (t) => {
  for (const existing of [wallet(4567), null]) {
    const cloud = server(existing),
      a = device(cloud.sync);
    a.storage.setItem(a.key, "{");
    t.after(a.start());
    await tick();
    assert.deepEqual(a.snapshot().account, existing);
    assert.notEqual(a.snapshot().status, "loading");
    assert.equal(cloud.calls[0].account, null);
    if (!existing) assert(a.save(null, blank));
  }
});
test("a late reply from another tab's previous version cannot take ownership of new edits", async (t) => {
  const cloud = server(wallet(10002));
  const storage = memory();
  let finish;
  const a = device(async (base, account) => {
    const response = await cloud.sync(base, account);
    if (account?.balance === 9000)
      await new Promise((resolve) => {
        finish = resolve;
      });
    return response;
  }, storage);
  t.after(a.start());
  await tick();
  const base = a.snapshot().revision;
  a.save(a.snapshot().account, wallet(9000));
  await tick();
  storage.setItem(a.key, JSON.stringify({ ...wallet(8000), _cloud: { revision: base, dirty: true } }));
  a.storageChanged();
  finish();
  await tick();
  assert.equal(a.snapshot().status, "conflict");
  assert.equal(a.snapshot().account.balance, 8000);
  assert.equal(cloud.get().account.balance, 9000);
});

test("custom starting funds survive sync, journal reviews and reload until explicit account reset", async (t) => {
  const a = openPosition(blank, { symbol: "BTC", price: 100, asOf: 1000 }, 1000, 200, 3, "Long");
  const b = closePosition(a, a.positions[0].id, { symbol: "BTC", price: 110, asOf: 2000 }, 2000);
  const reviewed = annotate(b, b.history[0], { note: "previous review", tags: [] });
  const cloud = server(reviewed);
  const one = device(cloud.sync);
  const stop = one.start();
  await tick();
  const current = one.snapshot().account;
  const changed = adjustFunds(current, 1500.55);
  assert.ok(one.save(current, changed));
  await tick();
  assert.equal(cloud.get().account.startingBalance, 1500.55);
  stop();
  const reload = device(cloud.sync, one.storage);
  const other = device(cloud.sync);
  t.after(reload.start());
  t.after(other.start());
  await tick();
  for (const d of [reload, other]) {
    const wallet = d.snapshot().account;
    assert.deepEqual(wallet, changed);
    assert.equal(realizedProfit(wallet), 60);
    assert.equal(wallet.history[0].review.note, "previous review");
  }
  assert.ok(other.save(other.snapshot().account, blank));
  await tick();
  reload.refresh(true);
  await tick();
  assert.deepEqual(reload.snapshot().account, blank);
  assert.equal(realizedProfit(reload.snapshot().account), 0);
});

function rankedWallet() {
  return { ...wallet(500), startingBalance: 500, rankedRun: rev() };
}

test("joining locks 500 USDT, trades and reload retain the run, leaving restores practice funds", async (t) => {
  const practice = { ...wallet(735), startingBalance: 700 };
  const cloud = server(practice);
  const storage = memory();
  const calls = [];
  const connect = () =>
    paperStore(id, {
      storage: () => storage,
      parse: parseAccount,
      sync: cloud.sync,
      async membership(base, name) {
        calls.push({ base, name });
        const account = {
          ...(name === null ? practice : rankedWallet()),
          history: cloud.get().account.history,
        };
        await cloud.sync(base, account);
        return cloud.get();
      },
    });
  const first = connect();
  const stop = first.start();
  await tick();
  const base = first.snapshot().revision;
  const joining = first.changeMembership(first.snapshot().account, "Example");
  assert.equal(first.save(first.snapshot().account, blank), false);
  await joining;
  const joined = first.snapshot().account;
  assert.equal(rankedCash, 500);
  assert.equal(joined.balance, rankedCash);
  assert.equal(joined.startingBalance, rankedCash);
  assert.ok(joined.rankedRun);
  assert.equal(adjustFunds(joined, 900), null);
  assert.equal(first.save(joined, blank), false);
  assert.equal(first.save(joined, { ...joined, startingBalance: 900 }), false);
  assert.equal(first.save(joined, { ...joined, rankedRun: rev() }), false);
  assert.equal(parseAccount(JSON.stringify({ ...joined, startingBalance: 900 })), null);
  assert.equal(parseAccount(JSON.stringify({ ...joined, rankedRun: "bad" })), null);
  const open = openPosition(joined, { symbol: "BTC", price: 100, asOf: 1000 }, 1000, 100, 2, "Long");
  const close = closePosition(
    open,
    open.positions[0].id,
    { symbol: "BTC", price: 110, asOf: 2000 },
    2000,
  );
  assert.ok(first.save(joined, close));
  await tick();
  assert.equal(cloud.get().account.rankedRun, joined.rankedRun);
  assert.equal(cloud.get().account.balance, 520);
  stop();

  const next = connect();
  t.after(next.start());
  await tick();
  const saved = next.snapshot();
  assert.deepEqual(saved.account, close);
  assert.equal(adjustFunds(saved.account, 600), null);
  await next.changeMembership(saved.account, null);
  assert.deepEqual(calls, [
    { base, name: "Example" },
    { base: saved.revision, name: null },
  ]);
  const restored = next.snapshot().account;
  assert.deepEqual(restored, { ...practice, history: close.history });
  assert.ok(adjustFunds(restored, 600));
  await next.changeMembership(restored, "Example");
  assert.notEqual(next.snapshot().account.rankedRun, joined.rankedRun);
  assert.equal(realizedProfit(next.snapshot().account), 0);
});

test("active or pending orders block joining before any membership request", async (t) => {
  const quote = { symbol: "BTC", price: 100, asOf: 1000 };
  for (const limit of [undefined, 90]) {
    const account = placeOrder(blank, quote, quote.asOf, {
      side: "Long",
      margin: 100,
      leverage: 2,
      limit,
    });
    const cloud = server(account);
    let calls = 0;
    const storage = memory();
    const d = paperStore(id, {
      storage: () => storage,
      parse: parseAccount,
      sync: cloud.sync,
      membership: async () => {
        calls++;
      },
    });
    t.after(d.start());
    await tick();
    await assert.rejects(d.changeMembership(d.snapshot().account, "Demo"));
    assert.equal(calls, 0);
    assert.equal(d.snapshot().status, "saved");
  }
});

test("a server-forced exit overrides later local edits from the expired run", async (t) => {
  const ranked = rankedWallet();
  const cloud = server(ranked);
  const practice = wallet(9100);
  let saves = 0;
  const local = device(async (base, draft) => {
    if (!draft) return cloud.sync(base, null);
    saves++;
    const reply = await cloud.sync(base, practice);
    return { ...reply, account: practice };
  });
  t.after(local.start());
  await tick();
  const first = local.snapshot().account;
  const open = openPosition(first, { symbol: "BTC", price: 100, asOf: 1000 }, 1000, 100, 2, "Long");
  assert(local.save(first, open));
  assert(
    local.save(
      open,
      closePosition(open, open.positions[0].id, { symbol: "BTC", price: 101, asOf: 2000 }, 2000),
    ),
  );
  await tick();
  assert.equal(saves, 1);
  assert.equal(local.snapshot().dirty, false);
  assert.deepEqual(local.snapshot().account, practice);
  assert.equal(local.snapshot().revision, cloud.get().revision);
  assert.equal(local.save(open, ranked), false);
  const reload = device(cloud.sync, local.storage);
  t.after(reload.start());
  await tick();
  assert.deepEqual(reload.snapshot().account, practice);
});

test("a stale practice or leaderboard copy cannot overwrite a membership change on another device", async (t) => {
  for (const [stale, current] of [
    [wallet(8200), rankedWallet()],
    [rankedWallet(), wallet(8200)],
  ]) {
    const cloud = server(stale);
    const local = device(cloud.sync);
    t.after(local.start());
    await tick();
    const account = local.snapshot().account;
    await cloud.sync(local.snapshot().revision, current);
    const open = openPosition(account, { symbol: "BTC", price: 100, asOf: 1000 }, 1000, 100, 2, "Long");
    assert(local.save(account, open));
    await tick();
    const conflict = local.snapshot().conflict;
    assert.ok(conflict);
    local.resolve(conflict, "local");
    await tick();
    assert.equal(local.snapshot().status, "conflict");
    assert.deepEqual(cloud.get().account, current);
    local.resolve(conflict, "cloud");
    await tick();
    assert.deepEqual(local.snapshot().account, current);
    assert.equal(local.snapshot().status, "saved");
  }
});

test("a lost membership response refreshes the committed wallet before more changes", async (t) => {
  const ranked = rankedWallet();
  const cloud = server();
  const storage = memory();
  const local = paperStore(id, {
    parse: parseAccount,
    storage: () => storage,
    sync: cloud.sync,
    async membership(base) {
      await cloud.sync(base, ranked);
      throw Error("Lost reply");
    },
  });
  t.after(local.start());
  await tick();
  const original = local.snapshot().account;
  await assert.rejects(local.changeMembership(original, "Trader"));
  await tick();
  assert.equal(local.snapshot().status, "saved");
  assert.deepEqual(local.snapshot().account, ranked);
  assert.equal(local.save(original, blank), false);
  assert.equal(local.save(local.snapshot().account, blank), false);
});

test("a lost join or leave pauses stale edits across offline retries and reloads", async (t) => {
  for (const joining of [true, false]) {
    const practice = wallet(9000);
    const ranked = rankedWallet();
    const cloud = server(joining ? practice : ranked);
    const committed = joining ? ranked : practice;
    const storage = memory();
    let offline = false;
    const connect = () =>
      paperStore(id, {
        parse: parseAccount,
        storage: () => storage,
        async sync(base, account) {
          if (offline) throw Error("Offline");
          return cloud.sync(base, account);
        },
        async membership(base) {
          await cloud.sync(base, committed);
          offline = true;
          throw Error("Lost reply");
        },
      });
    const first = connect();
    const stop = first.start();
    await tick();
    const original = first.snapshot().account;
    const stale = openPosition(original, { symbol: "BTC", price: 100, asOf: 1000 }, 1000, 10, 1, "Long");
    await assert.rejects(first.changeMembership(original, joining ? "Trader" : null));
    await tick();
    assert.equal(first.snapshot().status, "offline");
    assert.equal(first.snapshot().membershipPending, true);
    assert.equal(first.save(original, stale), false);
    stop();

    const restored = connect();
    t.after(restored.start());
    await tick();
    const before = restored.snapshot().account;
    assert.equal(restored.snapshot().status, "offline");
    assert.equal(restored.save(before, stale), false);
    offline = false;
    restored.refresh(true);
    assert.equal(restored.snapshot().status, "syncing");
    assert.equal(restored.save(before, stale), false);
    await tick();
    assert.equal(restored.snapshot().status, "saved");
    assert.equal(restored.snapshot().membershipPending, false);
    assert.deepEqual(restored.snapshot().account, committed);
    assert.equal(restored.snapshot().conflict, null);
    assert.equal(JSON.parse(storage.getItem(restored.key))._cloud.membershipPending, undefined);
    assert.equal(cloud.calls.filter((call) => call.account).length, 1);
  }
});

test("a confirmed empty or unchanged wallet resumes after an unsuccessful membership change", async (t) => {
  for (const existing of [undefined, rankedWallet()]) {
    const storage = memory();
    const cloud = server(existing);
    const local = paperStore(id, {
      parse: parseAccount,
      storage: () => storage,
      sync: cloud.sync,
      async membership() {
        throw Error("No reply");
      },
    });
    t.after(local.start());
    await tick();
    const original = local.snapshot().account;
    await assert.rejects(local.changeMembership(original, existing ? null : "Trader"));
    await tick();
    assert.equal(local.snapshot().status, "saved");
    assert.equal(local.snapshot().membershipPending, false);
    assert.equal(JSON.parse(storage.getItem(local.key))._cloud.membershipPending, undefined);
    const open = openPosition(original, { symbol: "BTC", price: 100, asOf: 1000 }, 1000, 10, 1, "Long");
    assert.ok(local.save(original, open));
    await tick();
    assert.deepEqual(cloud.get().account, open);
  }
});

test("unmounting during a membership change requires verification on the next device read", async (t) => {
  const storage = memory();
  const gate = Promise.withResolvers();
  const first = paperStore(id, {
    parse: parseAccount,
    storage: () => storage,
    sync: server().sync,
    membership: () => gate.promise,
  });
  const stop = first.start();
  await tick();
  const attempt = assert.rejects(first.changeMembership(first.snapshot().account, "Trader"));
  stop();
  gate.reject(Error("Cancelled"));
  await attempt;

  const offline = device(async () => {
    throw Error("Offline");
  }, storage);
  t.after(offline.start());
  await tick();
  assert.equal(offline.snapshot().status, "offline");
  assert.equal(offline.snapshot().membershipPending, true);
  assert.equal(offline.save(offline.snapshot().account, wallet(1234)), false);
});

const quote = (symbol, price, asOf) => ({ symbol, price, asOf });
function orders(account, count, symbol = "BTC", extra = {}) {
  for (let i = 0; i < count; i++) {
    account = placeOrder(account, quote(symbol, 100, 1000), 1000, {
      side: "Long",
      margin: 1,
      leverage: 2,
      takeProfit: 120,
      ...extra,
    });
  }
  return account;
}
const rally = (account, symbol = "BTC") => processQuote(account, quote(symbol, 150, 3000), 3000);

// Each revision must explain its entire cash change with previously unscored receipts.
function verifyLedger(initial, drafts, expectedCount) {
  let balance = initial.balance;
  const scored = new Set(initial.history.map((t) => t.id));
  for (const draft of drafts) {
    assert.equal(draft.rankedRun, initial.rankedRun);
    assert.ok(parseAccount(JSON.stringify(draft)));
    assert.ok(draft.history.length <= 100);
    assert.equal("_cloud" in draft, false);
    for (const trade of draft.history) {
      if (scored.has(trade.id)) continue;
      scored.add(trade.id);
      balance += trade.profit;
    }
    assert.ok(Math.abs(balance - draft.balance) < 1e-8);
  }
  assert.equal(scored.size - initial.history.length, expectedCount);
}

test("ranked quotes reconcile every receipt across the journal boundary without limiting practice", async (t) => {
  for (const n of [100, 101, 201]) {
    const initial = orders(rankedWallet(), n);
    const cloud = server(initial);
    const local = device(cloud.sync);
    t.after(local.start());
    await tick();
    const account = local.snapshot().account;
    const closed = rally(account);
    assert.ok(local.save(account, closed));
    assert.equal(local.snapshot().account.history.length, 100);
    await tick();
    const writes = cloud.calls.slice(1).map((call) => call.account);
    assert.equal(writes.length, Math.ceil(n / 100));
    verifyLedger(initial, writes, n);
    assert.deepEqual(cloud.get().account.history, closed.history.slice(0, 100));
    assert.equal(cloud.get().account.balance, 500 + n);
    assert.equal(local.snapshot().status, "saved");
  }
  const practice = rally(orders(blank, 101));
  assert.equal(practice.history.length, 100);
  assert.equal(practice.balance, blank.balance + 101);
});

test("slow ranked saves and lost replies retain each market's pending closes", async (t) => {
  for (const loseReply of [false, true]) {
    const markets = ["BTC", "ETH", "SOL"];
    const initial = markets.reduce((a, symbol) => orders(a, 60, symbol), rankedWallet());
    const cloud = server(initial);
    const gate = Promise.withResolvers();
    let first = true;
    const local = device(async (base, account) => {
      if (account) await gate.promise;
      const reply = await cloud.sync(base, account);
      if (account && first && loseReply) {
        first = false;
        throw Error("Lost first reply");
      }
      return reply;
    });
    t.after(local.start());
    await tick();
    for (const symbol of markets) {
      const account = local.snapshot().account;
      assert.ok(local.save(account, rally(account, symbol)));
    }
    assert.equal(local.snapshot().account.history.length, 100);
    gate.resolve();
    await tick();
    if (loseReply) {
      assert.equal(local.snapshot().status, "offline");
      local.refresh(true);
      await tick();
    }
    verifyLedger(
      initial,
      cloud.calls.slice(1).map((call) => call.account),
      180,
    );
    assert.equal(cloud.get().account.balance, 680);
    assert.equal(local.snapshot().status, "saved");
  }
});

test("a gap filling and stopping 101 ranked limits preserves unrelated reserved orders", async (t) => {
  const initial = orders(
    orders(rankedWallet(), 101, "BTC", {
      limit: 95,
      stopLoss: 90,
      feePct: 0.02,
      exitFeePct: 0.05,
    }),
    1,
    "ETH",
    { limit: 95 },
  );
  const cloud = server(initial);
  const local = device(cloud.sync);
  t.after(local.start());
  await tick();
  const account = local.snapshot().account;
  const settled = processQuote(account, quote("BTC", 80, 3000), 3000);
  assert.ok(local.save(account, settled));
  await tick();
  const writes = cloud.calls.slice(1).map((call) => call.account);
  verifyLedger(initial, writes, 101);
  assert.equal(writes[0].pending.length, 101);
  assert.deepEqual(cloud.get().account.pending, [initial.pending[0]]);
  assert.ok(Math.abs(cloud.get().account.balance - (500 - 101 * 0.0014)) < 1e-8);
});

test("a reload after a lost ranked checkpoint reply submits only the remaining balance", async (t) => {
  const initial = orders(rankedWallet(), 101);
  const cloud = server(initial);
  const local = device(async (base, account) => {
    const reply = await cloud.sync(base, account);
    if (account) throw Error("Lost reply");
    return reply;
  });
  const stop = local.start();
  await tick();
  const account = local.snapshot().account;
  assert.ok(local.save(account, rally(account)));
  await tick();
  assert.equal(local.snapshot().status, "offline");
  const first = cloud.get().account;
  assert.equal(first.balance, 501);
  stop();
  const restored = device(cloud.sync, local.storage);
  t.after(restored.start());
  await tick();
  assert.equal(restored.snapshot().status, "saved");
  assert.equal(cloud.get().account.balance, 601);
  verifyLedger(initial, [first, cloud.get().account], 101);
  assert.deepEqual(restored.snapshot().account, cloud.get().account);
  assert.equal(JSON.parse(local.storage.getItem(local.key))._cloud.checkpoints, undefined);
});

test("late ranked funding liquidations post even when all 100 journal entries are newer", async (t) => {
  const initial = rally(orders(orders(rankedWallet(), 100), 1, "ETH", { fundingEnabled: true }));
  const cloud = server(initial);
  const local = device(cloud.sync);
  t.after(local.start());
  await tick();
  const account = local.snapshot().account;
  const feed = new Map([
    [
      "ETH",
      {
        symbol: "ETH",
        asOf: 4000,
        rate: 0,
        nextFundingTime: 5000,
        history: [{ time: 2000, markPrice: 40, rate: 0 }],
      },
    ],
  ]);
  assert.ok(local.save(account, applyFunding(account, feed, 4000)));
  await tick();
  verifyLedger(
    initial,
    cloud.calls.slice(1).map((call) => call.account),
    1,
  );
  assert.equal(cloud.get().account.balance, 599);
  assert.equal(cloud.get().account.positions.length, 0);
  assert.deepEqual(cloud.get().account.history, initial.history);
});
