import type { Account } from "./engine";

type Snapshot = { revision: string; account: Account };
type Status = "loading" | "saved" | "syncing" | "offline" | "conflict";
type Copy = {
  account: Account | null | undefined;
  revision: string | null;
  dirty: boolean;
  membershipPending: boolean;
  checkpoints: Account[];
};
type View = Copy & { status: Status; privateMode: boolean; conflict: Snapshot | null };
type Sync = (base: string | null, account: Account | null, signal: AbortSignal) => Promise<unknown>;
type Dependencies = {
  parse: (raw: string | null) => Account | null;
  sync: Sync;
  membership?: (base: string | null, nickname: string | null, signal: AbortSignal) => Promise<unknown>;
  storage: () => Pick<Storage, "getItem" | "setItem">;
};

function validRevision(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
}

// Keep sync metadata out of both the simulator and the cloud payload.
function accountOnly(account: Account): Account {
  const { balance, startingBalance, positions, pending, history } = account;
  return {
    balance,
    ...(startingBalance !== undefined && { startingBalance }),
    ...(account.rankedRun && { rankedRun: account.rankedRun }),
    ...(account.scalpReceipts && { scalpReceipts: account.scalpReceipts }),
    positions,
    pending,
    history,
  };
}

// Postgres jsonb reorders object keys. Identical retries after a lost reply must converge.
function canonical(account: Account) {
  return JSON.stringify(account, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, value[k]]),
        )
      : value,
  );
}

const historyLimit = 100;

// The server scores new receipt IDs and checks their sum against the balance on
// each revision. Save any receipts that would fall off the journal first.
function rankedWrite(previous: Account, next: Account, queue: Account[]) {
  const checkpoints = [...queue];
  const dropped = next.history.slice(historyLimit);
  const known = new Set((queue.at(-1) ?? previous).history.map((t) => t.id));
  const prior = new Set(previous.history.map((t) => t.id));
  const overflow = dropped.filter((t) => !prior.has(t.id));
  // Preserve a previous unsaved batch, including edits made while a write was in flight.
  if (
    previous.history.some((t) => !known.has(t.id)) &&
    (overflow.length || dropped.some((t) => !known.has(t.id)))
  ) {
    checkpoints.push(previous);
  }

  let partial = previous;
  for (let i = 0; i < overflow.length; i += historyLimit) {
    const batch = overflow.slice(i, i + historyLimit);
    const closed = new Set(batch.map((t) => t.id));
    partial = {
      ...partial,
      balance: Math.max(0, partial.balance + batch.reduce((sum, t) => sum + t.profit, 0)),
      positions: partial.positions.filter((t) => !closed.has(t.id)),
      pending: partial.pending.filter((t) => !closed.has(t.id)),
      history: [...batch, ...partial.history].slice(0, historyLimit),
    };
    checkpoints.push(partial);
  }
  return { account: { ...next, history: next.history.slice(0, historyLimit) }, checkpoints };
}

function read(raw: string | null, parse: Dependencies["parse"]): Copy {
  const parsed = parse(raw);
  const invalid = { account: null, revision: null, dirty: false, membershipPending: false, checkpoints: [] };
  if (!parsed) return invalid;
  const account = accountOnly(parsed);
  type Metadata = { revision?: unknown; dirty?: unknown; checkpoints?: unknown; membershipPending?: unknown };
  const metadata = (parsed as Account & { _cloud?: Metadata })._cloud;
  const revision = validRevision(metadata?.revision) ? metadata.revision : null;
  // Migrate existing browser-only data. A default empty wallet may safely adopt the cloud.
  const dirty = revision ? metadata?.dirty !== false : canonical(account) !== canonical(parse(null)!);
  const checkpoints: Account[] = [];
  if (dirty && account.rankedRun && metadata?.checkpoints !== undefined) {
    if (!Array.isArray(metadata.checkpoints)) return invalid;
    for (const value of metadata.checkpoints) {
      const step = parse(JSON.stringify(value));
      if (!step || step.rankedRun !== account.rankedRun || step.history.length > historyLimit) return invalid;
      checkpoints.push(accountOnly(step));
    }
  }
  const membershipPending = !dirty && metadata?.membershipPending === true;
  return { account, revision, dirty, checkpoints, membershipPending };
}

const initial: View = {
  account: undefined,
  revision: null,
  dirty: false,
  membershipPending: false,
  checkpoints: [],
  status: "loading",
  privateMode: false,
  conflict: null,
};

export function paperStore(owner: string, { parse, sync, storage, membership }: Dependencies) {
  const key = "market.paper.account.v1." + owner;
  const listeners = new Set<() => void>();
  let view = initial;
  let raw: string | null = null;
  let running: AbortController | null = null;
  let mounted = false;
  let switching = false;
  let requested = false;
  let lastCheck = 0;
  let source = 0;
  let retryAt = 0;
  let delay = 5000;

  function update(changes: Partial<View>) {
    view = { ...view, ...changes };
    listeners.forEach((listener) => listener());
  }

  function load(first = false) {
    if (view.privateMode) return;
    try {
      const value = storage().getItem(key);
      if (!first && value === raw) return;
      raw = value;
      source++;
      update({ ...read(raw, parse), conflict: null, status: first ? "loading" : "syncing" });
    } catch {
      update({ privateMode: true, account: view.account ?? parse(null) });
    }
  }

  function current() {
    if (view.privateMode) return true;
    const before = raw;
    load();
    if (before === raw) return true;
    requested = true;
    return false;
  }

  // The entire wallet and its version live in a single localStorage entry.
  function persist(
    account: Account,
    revision: string | null,
    dirty: boolean,
    checkpoints: Account[] = [],
    membershipPending = false,
  ) {
    if (!view.privateMode) {
      try {
        const metadata = {
          revision,
          dirty,
          ...(checkpoints.length && { checkpoints }),
          ...(membershipPending && { membershipPending }),
        };
        const next = JSON.stringify({ ...account, _cloud: metadata });
        storage().setItem(key, next);
        raw = next;
      } catch {
        update({ privateMode: true });
      }
    }
    update({
      account,
      revision,
      dirty,
      checkpoints,
      membershipPending,
      conflict: null,
      status: membershipPending ? "loading" : dirty ? "syncing" : "saved",
    });
  }

  // An unchanged revision (or no wallet yet) also settles an uncertain join or leave.
  function confirmRead() {
    if (view.membershipPending && view.account) persist(view.account, view.revision, false);
    else if (view.status !== "saved") update({ status: "saved" });
  }

  function acknowledge(sent: Account, revision: string) {
    if (!view.account) return;
    const pending = view.checkpoints;
    const remaining = pending[0] === sent ? pending.slice(1) : pending;
    const dirty = view.account !== sent;
    persist(view.account, revision, dirty, remaining);
    if (dirty) requested = true;
  }

  function readSnapshot(reply: unknown): Snapshot {
    if (
      !reply ||
      typeof reply !== "object" ||
      !("revision" in reply) ||
      !validRevision(reply.revision) ||
      !("account" in reply) ||
      !reply.account ||
      typeof reply.account !== "object"
    )
      throw Error("Invalid snapshot");
    const account = parse(JSON.stringify(reply.account));
    if (!account) throw Error("Invalid account");
    return { account: accountOnly(account), revision: reply.revision };
  }

  async function check(force = false) {
    if (!mounted || view.conflict || view.account === undefined) return;
    if (running) {
      requested = true;
      return;
    }
    if (!force && Date.now() < retryAt) {
      update({ status: "offline" });
      return;
    }
    const control = new AbortController();
    running = control;
    requested = false;
    lastCheck = Date.now();
    const draft = view.account;
    const sent = view.checkpoints[0] ?? draft;
    const origin = source;
    const base = view.revision;
    const write = view.dirty && !!sent;
    const fallback = setTimeout(() => {
      // A slow first read can offer ordinary offline trading. During recovery
      // keep checking until the request settles so Retry starts a fresh read.
      if (running === control && view.status === "loading" && !view.membershipPending)
        update({ status: "offline" });
    }, 3000);
    try {
      if (view.status === "offline") update({ status: "syncing" });
      const reply = await sync(base, write ? sent : null, control.signal);
      if (running !== control || !current() || source !== origin) return;
      if (!reply || typeof reply !== "object" || !("state" in reply)) throw Error("Invalid response");
      if (reply.state === "empty" && !write && !base) {
        if (view.account === sent) confirmRead();
      } else {
        if (!("revision" in reply) || !validRevision(reply.revision)) throw Error("Invalid revision");
        const rev = reply.revision;
        if (reply.state === "saved" && write && view.account) {
          if ("account" in reply) {
            // A forced exit restores the server's practice funds. Never upload
            // a later change from an expired run over the restored wallet.
            persist(readSnapshot(reply).account, rev, false);
          } else {
            // A second trade might have been placed while the first request was pending.
            acknowledge(sent, rev);
          }
        } else if (view.account !== draft) {
          requested = true;
        } else if (reply.state === "unchanged" && !write && rev === base) {
          confirmRead();
        } else if (reply.state === "snapshot" && "account" in reply) {
          const { account } = readSnapshot(reply);
          if (view.dirty && sent && canonical(account) !== canonical(sent)) {
            update({ status: "conflict", conflict: { account, revision: rev } });
          } else if (sent && view.checkpoints.length) {
            // A lost checkpoint acknowledgement must not replace the newer local wallet.
            acknowledge(sent, rev);
          } else {
            persist(account, rev, false);
          }
        } else throw Error("Unexpected response");
      }
      delay = 5000;
      retryAt = 0;
    } catch {
      if (running !== control) return;
      retryAt = Date.now() + delay;
      delay = Math.min(120000, delay * 2);
      update({ status: "offline" });
    } finally {
      clearTimeout(fallback);
      if (running === control) {
        running = null;
        if (requested) void check();
      }
    }
  }

  return {
    key,
    snapshot: () => view,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      mounted = true;
      load(true);
      void check(true);
      return () => {
        mounted = false;
        // Cancelling a request cannot roll back a membership change on the server.
        if (switching && current() && view.account && !view.dirty) {
          persist(view.account, view.revision, false, [], true);
        }
        switching = false;
        running?.abort();
        running = null;
      };
    },
    refresh(force = false) {
      const elapsed = Date.now() - lastCheck;
      if (force || (!running && elapsed > 5000)) void check(force);
    },
    tick(active: boolean) {
      if (running || !view.account || view.conflict) return;
      if (view.status === "offline") {
        if (Date.now() >= retryAt) void check();
      } else if (active && Date.now() - lastCheck >= 60000) void check();
    },
    storageChanged() {
      if (!current()) void check();
    },
    async changeMembership(expected: Account, nickname: string | null) {
      const joining = nickname !== null;
      if (
        !membership ||
        !mounted ||
        switching ||
        view.account !== expected ||
        view.status !== "saved" ||
        view.membershipPending ||
        view.dirty ||
        view.conflict ||
        !!expected.rankedRun === joining ||
        !current()
      ) {
        void check(true);
        throw Error("Wait for your account to sync and try again.");
      }
      if (joining && (expected.positions.length || expected.pending.length))
        throw Error("Close open positions and cancel pending orders before joining.");
      // Supersede a read-only refresh. A membership change uses the same
      // revision check as trading and returns the new wallet in one round trip.
      running?.abort();
      const control = new AbortController();
      running = control;
      switching = true;
      requested = false;
      const origin = source;
      const revision = view.revision;
      update({ status: "syncing" });
      try {
        const reply = await membership(revision, nickname, control.signal);
        if (running !== control || !current() || source !== origin) throw Error();
        const snap = readSnapshot(reply);
        const account = snap.account;
        if (
          snap.revision === revision ||
          joining !== !!account.rankedRun ||
          account.positions.length ||
          account.pending.length ||
          (joining && account.balance !== account.startingBalance)
        )
          throw Error();
        persist(account, snap.revision, false);
        lastCheck = Date.now();
        delay = 5000;
        retryAt = 0;
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "23505") {
          if (running === control && current() && source === origin) update({ status: "saved" });
          throw error;
        }
        if (running === control) {
          // The server could have committed despite a lost response. Re-read
          // before permitting actions on the old membership or balance.
          requested = true;
          if (current() && source === origin) persist(expected, revision, false, [], true);
        }
        throw Error("Couldn’t confirm the change. Check the synced account before retrying.");
      } finally {
        if (running === control) {
          switching = false;
          running = null;
          if (requested) void check(true);
        }
      }
    },
    save(expected: View["account"], next: Account) {
      if (
        !mounted ||
        switching ||
        view.membershipPending ||
        view.conflict ||
        view.account !== expected ||
        view.status === "loading" ||
        expected?.rankedRun !== next.rankedRun ||
        (expected?.rankedRun && expected.startingBalance !== next.startingBalance)
      )
        return false;
      if (!current()) {
        void check();
        return false;
      }
      // A ranked write may have committed even if its reply was lost. Keep its
      // exact payload for revision recovery before folding in further edits.
      const queue =
        expected?.rankedRun && view.dirty && !view.checkpoints.length ? [expected] : view.checkpoints;
      if (expected?.rankedRun && next.history.length > historyLimit) {
        const write = rankedWrite(expected, next, queue);
        persist(write.account, view.revision, true, write.checkpoints);
      } else {
        persist(next, view.revision, true, queue);
      }
      void check();
      return true;
    },
    resolve(expected: Snapshot, choice: "local" | "cloud") {
      if (!mounted || !view.account || view.conflict !== expected) return;
      if (choice === "local" && (expected.account.rankedRun || view.account.rankedRun)) return;
      if (current()) {
        persist(
          choice === "local" ? view.account : expected.account,
          expected.revision,
          choice === "local",
        );
      }
      void check(true);
    },
  };
}
