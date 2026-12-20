import test from "node:test";
import assert from "node:assert/strict";
import { paperStore } from "../src/features/paperSync.ts";
import {
  parseAccount,
  blank,
  openPosition,
  closePosition,
  adjustFunds,
  realizedProfit,
} from "../src/features/engine.ts";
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
