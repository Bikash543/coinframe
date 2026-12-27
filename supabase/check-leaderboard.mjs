// Offline PostgreSQL integration tests. See README.md for the isolated PGlite install.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { parseAccount, placeOrder, processQuote } from "../src/features/engine.ts";
import { paperStore } from "../src/features/paperSync.ts";
import { parseBoard } from "../src/features/rankings.ts";

const { PGlite } = createRequire(import.meta.url)(
  "../.qa/leaderboard-tools/node_modules/@electric-sql/pglite",
);
const script = (name) => readFileSync(new URL(name + ".sql", import.meta.url), "utf8");

test("leaderboard opt-in, scoring and permissions on a clean database", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role authenticated;
    create role anon;
    create schema auth;
    create table auth.users (
      id uuid primary key,
      is_anonymous boolean default false,
      deleted_at timestamptz,
      raw_app_meta_data jsonb default '{"provider":"google"}'
    );
    create function auth.uid() returns uuid language sql as
      $$ select current_setting('request.jwt.claim.sub',true)::uuid $$;
    create function auth.jwt() returns jsonb language sql as
      $$ select jsonb_build_object('is_anonymous',current_setting('request.jwt.claim.anon',true)::boolean) $$;
    grant usage on schema auth to authenticated, anon;
  `);
  for (const name of ["watchlist", "trading-sync", "signup-agreement", "leaderboard"]) {
    await db.exec(script(name));
  }

  const single = async (sql, params = []) => Object.values((await db.query(sql, params)).rows[0])[0];
  const uid = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
  async function login(n, anonymous = false) {
    await db.exec("reset role;");
    await db.query("insert into auth.users(id) values ($1) on conflict do nothing", [uid(n)]);
    await db.exec("set role authenticated;");
    await db.query(
      "select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.anon',$2,false)",
      [uid(n), String(anonymous)],
    );
  }
  const agree = () => single("select public.accept_coinframe_agreement('crypto-risk-v1')");
  const board = async () => {
    const data = await single("select public.paper_leaderboard()");
    assert.deepEqual(parseBoard(data), data);
    return data;
  };
  const join = (name, base = null) =>
    single("select public.join_paper_leaderboard($1, $2)", [name, base]);
  const leave = (base = null) => single("select public.leave_paper_leaderboard($1)", [base]);
  const sync = (base = null, account = null) =>
    single("select public.sync_paper_account(auth.uid(), $1, $2)", [
      base,
      account === null ? null : JSON.stringify(account),
    ]);
  const save = async (base, account) => {
    const saved = await sync(base, account);
    assert.equal(saved.state, "saved");
    assert.notEqual(saved.revision, base);
    return saved.revision;
  };
  const checkMembership = async (reply, expected) => {
    assert.deepEqual(reply.account, expected);
    const snapshot = await sync();
    assert.equal(snapshot.revision, reply.revision);
    assert.deepEqual(snapshot.account, expected);
  };
  const checkScore = async (pnl, trades) => {
    const { me } = await board();
    assert.equal(me.pnl, pnl);
    assert.equal(me.trades, trades);
  };
  const empty = { rows: [], total: 0, me: null };
  const denied = { code: "42501" };
  await db.exec("set role anon");
  await assert.rejects(board(), denied);
  await assert.rejects(join("Guest"), denied);
  await assert.rejects(leave(), denied);
  await login(1);
  await assert.rejects(board(), denied);
  await assert.rejects(join("User1"), denied);
  assert.equal(await agree(), true);
  await login(1, true);
  await assert.rejects(join("Anon"), denied);
  await assert.rejects(board(), denied);
  await login(1);
  assert.deepEqual(await board(), empty);
  await assert.rejects(db.query("update coinframe_private.standings set pnl = 42"), denied);
  await assert.rejects(db.query("select * from coinframe_private.scored_closes"), denied);
  for (const bad of ["ab", "123456789012345678901", "bad name", "Éva", null]) {
    await assert.rejects(join(bad), { code: "22023" });
  }

  // Use the database clock on both sides, with an explicit millisecond gap.
  const timestamp = async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return Number(await single("select floor(extract(epoch from clock_timestamp()) * 1000)::bigint"));
  };
  const trade = (id, time, fields = {}) => ({
    id,
    opened: time,
    closed: time,
    side: "Long",
    symbol: "BTC",
    reason: "Manual",
    margin: 100,
    leverage: 2,
    entry: 100,
    exit: 110,
    profit: 20,
    liquidated: false,
    ...fields,
  });
  // Exercise the same private scoring rule for the slider boundaries before
  // switching back to a test user. A consistent 51x close must be rejected.
  await db.exec("reset role");
  for (const leverage of [1, 20, 50, 50.5, 51]) {
    const closed = trade("limits", 10_000, { leverage, profit: leverage * 10 });
    const score = await single("select coinframe_private.close_score($1::jsonb, 9999, 10001)", [JSON.stringify(closed)]);
    if (leverage <= 50) assert.equal(Number(score), closed.profit);
    else assert.equal(score, null);
  }
  await login(1);
  const orders = (time) => {
    const terms = { symbol: "BTC", margin: 10, leverage: 2, side: "Long" };
    return {
      positions: [{ ...terms, id: "position", entry: 100, opened: time }],
      pending: [{ ...terms, id: "limit", limit: 95, placed: time }],
    };
  };

  const before = await timestamp();
  const journal = trade("practice", before, { review: { note: "Keep me", tags: ["test"] } });
  const personal = {
    startingBalance: 3500,
    balance: 3520,
    positions: [],
    pending: [],
    history: [journal],
  };
  const { positions, pending } = orders(before);
  let base = await save(null, { ...personal, positions });
  await assert.rejects(join("Busy", base), { code: "22023" });
  base = await save(base, { ...personal, pending });
  await assert.rejects(join("Busy", base), { code: "22023" });
  assert.deepEqual(await board(), empty);
  const stale = base;
  base = await save(base, personal);
  await assert.rejects(join("Outdated", stale), { code: "40001" });
  await assert.rejects(join("NoBase"));
  assert.deepEqual((await sync()).account, personal);

  const first = await join("User_One", base);
  const run = first.account.rankedRun;
  assert.match(run, /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  assert.notEqual(first.revision, base);
  await checkMembership(first, { ...personal, balance: 500, startingBalance: 500, rankedRun: run });
  assert.deepEqual((await board()).me, { rank: 1, nickname: "User_One", pnl: 0, trades: 0, mine: true });
  const staleWrite = await sync(base, { ...personal, balance: 50000 });
  assert.equal(staleWrite.state, "snapshot");
  assert.deepEqual(staleWrite.account, first.account);
  await assert.rejects(leave(base), { code: "40001" });

  const opened = await timestamp();
  const net = trade("net", opened, {
    feePct: 0.05,
    exitFeePct: 0.02,
    entryFee: 0.1,
    exitFee: 0.044,
    fundingPaid: 0.5,
    profit: 19.356,
  });
  const loss = trade("loss", opened, { side: "Short", profit: -20 });
  let account = { ...first.account, balance: 499.356, history: [net, loss, journal] };
  base = await save(first.revision, account);
  await checkScore(-0.64, 2);
  await assert.rejects(join("NewName", base), { code: "22023" });
  await assert.rejects(leave(first.revision), { code: "40001" });
  await checkScore(-0.64, 2);
  assert.equal((await sync()).revision, base);

  // Editing a journal note, retrying a save and rolling past 100 closes never rescore a trade.
  const reviewed = { ...net, review: { note: "Edited", tags: [] } };
  account = { ...account, history: [reviewed, loss, journal] };
  base = await save(base, account);
  base = await save(base, account);
  await checkScore(-0.64, 2);
  const rolling = Array.from({ length: 100 }, (_, i) => trade("roll-" + i, opened));
  account = { ...account, history: rolling, balance: 2499.356 };
  base = await save(base, account);
  await checkScore(1999.36, 102);
  account = { ...account, history: [reviewed, ...rolling.slice(0, 99)], ...orders(opened) };
  base = await save(base, account);
  await checkScore(1999.36, 102);

  const left = await leave(base);
  assert.notEqual(left.revision, base);
  await checkMembership(left, { ...personal, history: account.history });
  assert.deepEqual(await board(), empty);
  assert.equal((await sync(base, account)).state, "snapshot");
  assert.deepEqual(await board(), empty);
  await db.exec("reset role");
  assert.equal(await single("select count(*)::int from coinframe_private.scored_closes"), 0);
  await login(1);

  // A regular wallet can still be adjusted after leaving. Each rejoin has a fresh, locked 500.
  const free = { ...left.account, startingBalance: 700, balance: 720 };
  base = await save(left.revision, free);
  let previousRun = run;
  for (const change of ["startingBalance", "balance", "reset", "direct"]) {
    const joined = await join("Again", base);
    assert.notEqual(joined.account.rankedRun, previousRun);
    previousRun = joined.account.rankedRun;
    await checkMembership(joined, {
      ...free,
      rankedRun: previousRun,
      startingBalance: 500,
      balance: 500,
    });
    await checkScore(0, 0);

    const time = await timestamp();
    const next = trade("new-" + change, time);
    const history = [next, ...joined.account.history].slice(0, 100);
    const open = { ...joined.account, balance: 520, history, ...orders(time) };
    base = await save(joined.revision, open);
    await checkScore(20, 1);

    const expected = { ...free, history };
    if (change === "direct") {
      await db.query("update public.paper_accounts set account = $1 where user_id = auth.uid()", [
        JSON.stringify({ ...open, balance: 1100, startingBalance: 1080 }),
      ]);
    } else {
      const changed =
        change === "reset"
          ? { balance: 10000, history: [], positions: [], pending: [] }
          : { ...open, [change]: 2000 };
      const corrected = await sync(base, changed);
      assert.equal(corrected.state, "saved");
      assert.deepEqual(corrected.account, expected);
      assert.equal(corrected.revision, (await sync()).revision);
    }
    const restored = await sync();
    assert.deepEqual(restored.account, expected);
    assert.notEqual(restored.revision, base);
    base = restored.revision;
    free.history = history;
    assert.deepEqual(await board(), empty);
    await db.exec("reset role");
    assert.equal(await single("select count(*)::int from coinframe_private.scored_closes"), 0);
    await login(1);
  }

  const joined = await join("Rejoined", base);
  await checkScore(0, 0);
  const active = await timestamp();
  const valid = trade("after", active);
  const invalid = [
    trade("old", before),
    trade("bad", active, { profit: 100 }),
    trade("bogus", active, { leverage: { x: 1 } }),
    trade("future", active, { closed: active + 60_000 }),
    trade("dup", active),
    trade("dup", active),
    null,
    {},
  ];
  await save(joined.revision, { ...joined.account, history: [valid, ...invalid], balance: 520 });
  await checkScore(20, 1);
  await db.exec("reset role");
  await db.exec(script("leaderboard"));
  await login(1);
  await checkScore(20, 1);
  assert.equal((await sync()).account.rankedRun, joined.account.rankedRun);

  // Another trader sees only public leaderboard fields and starts with 500 on a first-ever join.
  await login(2);
  await agree();
  assert.equal((await sync()).state, "empty");
  await assert.rejects(join("reJoined"), { code: "23505" });
  assert.equal((await sync()).state, "empty");
  assert.deepEqual(await board(), {
    total: 1,
    me: null,
    rows: [{ rank: 1, nickname: "Rejoined", pnl: 20, trades: 1, mine: false }],
  });
  const second = await join("Second");
  await checkMembership(second, {
    startingBalance: 500,
    balance: 500,
    positions: [],
    pending: [],
    history: [],
    rankedRun: second.account.rankedRun,
  });
  assert.ok(second.account.rankedRun);
  assert.notEqual(second.account.rankedRun, joined.account.rankedRun);
  await checkScore(0, 0);
  // Different unrounded results share the same cent rank, including across the top-50 cutoff.
  const tied = [];
  for (let n = 3; n <= 52; n++) {
    await login(n);
    await agree();
    const nickname = "Trader_" + n;
    tied.push(nickname);
    const entry = await join(nickname);
    const profit = [0.996, 1, 1.004][n % 3];
    const winner = trade("winner", await timestamp(), { exit: 100 + profit / 2, profit });
    await save(entry.revision, { ...entry.account, balance: 500 + profit, history: [winner] });
  }
  tied.sort();
  await login(Number(tied.at(-1).slice("Trader_".length)));
  const outside = await board();
  assert.deepEqual(outside.me, { rank: 2, nickname: tied.at(-1), pnl: 1, trades: 1, mine: true });
  assert.ok(outside.rows.every((row) => !row.mine));
  await login(2);
  const result = await board();
  assert.equal(result.total, 52);
  assert.equal(result.rows.length, 50);
  assert.deepEqual(
    result.rows.slice(1),
    tied.slice(0, 49).map((nickname) => ({ rank: 2, nickname, pnl: 1, trades: 1, mine: false })),
  );
  assert.deepEqual(result.me, { rank: 52, nickname: "Second", pnl: 0, trades: 0, mine: true });
  const original = await leave(second.revision);
  assert.equal(original.account.balance, 10000);
  assert.equal(original.account.rankedRun, undefined);

  await t.test("one quote scores 101 exits across two saves and rejoining clears them", async (t) => {
    const ranked = await join("Second", original.revision);
    const opened = await timestamp();
    const quote = { symbol: "BTC", price: 100, asOf: opened };
    const order = { margin: 1, leverage: 2, side: "Long", takeProfit: 120 };
    let wallet = ranked.account;
    for (let i = 0; i < 101; i++) {
      wallet = placeOrder(wallet, quote, opened, order);
    }
    assert.equal(wallet.positions.length, 101);
    const initial = await save(ranked.revision, wallet);
    const closed = processQuote(wallet, { ...quote, price: 150, asOf: opened + 1 }, opened + 1);
    assert.equal(closed.history.length, 101);
    // An oversized single save must roll back both the wallet and the scoring trigger.
    await assert.rejects(sync(initial, closed), { code: "23514" });
    await checkScore(0, 0);
    assert.equal((await sync()).revision, initial);

    const writes = [];
    let raw = null;
    const store = paperStore(uid(2), {
      parse: parseAccount,
      storage: () => ({
        getItem: () => raw,
        setItem: (_, value) => {
          raw = value;
        },
      }),
      async sync(base, account) {
        const reply = await sync(base, account);
        if (account) {
          const { rank, pnl, trades } = (await board()).me;
          writes.push({ history: account.history.length, open: account.positions.length, rank, pnl, trades });
        }
        return reply;
      },
    });
    async function saved() {
      const pending = () => ["loading", "syncing"].includes(store.snapshot().status);
      if (pending()) {
        await new Promise((resolve) => {
          const unsubscribe = store.subscribe(() => {
            if (pending()) return;
            unsubscribe();
            resolve();
          });
        });
      }
      assert.equal(store.snapshot().status, "saved");
      return store.snapshot();
    }
    t.after(store.start());
    const current = await saved();
    assert.equal(current.revision, initial);
    assert.ok(store.save(current.account, closed));
    const final = await saved();
    assert.deepEqual(writes, [
      { history: 1, open: 100, rank: 2, pnl: 1, trades: 1 },
      { history: 100, open: 0, rank: 1, pnl: 101, trades: 101 },
    ]);
    assert.deepEqual(final.account, { ...closed, history: closed.history.slice(0, 100) });
    assert.deepEqual((await sync()).account, final.account);
    await checkScore(101, 101);

    const restored = await leave(final.revision);
    assert.deepEqual(restored.account, { ...original.account, history: final.account.history });
    const next = await join("Second", restored.revision);
    assert.notEqual(next.account.rankedRun, ranked.account.rankedRun);
    assert.equal(next.account.balance, 500);
    const retry = await sync(final.revision, final.account);
    assert.equal(retry.state, "snapshot");
    assert.deepEqual(retry.account, next.account);
    await checkScore(0, 0);
    await leave(next.revision);
  });
  await db.exec("reset role");
  const receipts = () =>
    single("select count(*)::int from coinframe_private.scored_closes where user_id = $1", [uid(1)]);
  assert.equal(await receipts(), 1);
  await db.query("delete from auth.users where id = $1", [uid(1)]);
  assert.equal(await receipts(), 0);
});
