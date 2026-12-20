import type { Account } from "./engine";

type Snapshot = { revision: string; account: Account };
type Status = "loading" | "saved" | "syncing" | "offline" | "conflict";
type Copy = {
  account: Account | null | undefined;
  revision: string | null;
  dirty: boolean;
};
type View = Copy & { status: Status; privateMode: boolean; conflict: Snapshot | null };
type Sync = (base: string | null, account: Account | null, signal: AbortSignal) => Promise<unknown>;
type Dependencies = {
  parse: (raw: string | null) => Account | null;
  sync: Sync;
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

function read(raw: string | null, parse: Dependencies["parse"]): Copy {
  const parsed = parse(raw);
  if (!parsed) return { account: null, revision: null, dirty: false };
  const account = accountOnly(parsed);
  const metadata = (parsed as Account & { _cloud?: { revision?: unknown; dirty?: unknown } })._cloud;
  const revision = validRevision(metadata?.revision) ? metadata.revision : null;
  // Migrate existing browser-only data. A default empty wallet may safely adopt the cloud.
  const dirty = revision ? metadata?.dirty !== false : canonical(account) !== canonical(parse(null)!);
  return { account, revision, dirty };
}

const initial: View = {
  account: undefined,
  revision: null,
  dirty: false,
  status: "loading",
  privateMode: false,
  conflict: null,
};

export function paperStore(owner: string, { parse, sync, storage }: Dependencies) {
  const key = "market.paper.account.v1." + owner;
  const listeners = new Set<() => void>();
  let view = initial;
  let raw: string | null = null;
  let running: AbortController | null = null;
  let mounted = false;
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
  function persist(account: Account, revision: string | null, dirty: boolean) {
    if (!view.privateMode) {
      try {
        const next = JSON.stringify({ ...account, _cloud: { revision, dirty } });
        storage().setItem(key, next);
        raw = next;
      } catch {
        update({ privateMode: true });
      }
    }
    update({ account, revision, dirty, conflict: null, status: dirty ? "syncing" : "saved" });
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
    const sent = view.account;
    const origin = source;
    const base = view.revision;
    const write = view.dirty && !!sent;
    const fallback = setTimeout(() => {
      if (running === control && view.status === "loading") update({ status: "offline" });
    }, 3000);
    try {
      if (view.status === "offline") update({ status: "syncing" });
      const reply = await sync(base, write ? sent : null, control.signal);
      if (running !== control || !current() || source !== origin) return;
      if (!reply || typeof reply !== "object" || !("state" in reply)) throw Error("Invalid response");
      if (reply.state === "empty" && !write && !base) {
        if (view.account === sent) update({ status: "saved" });
      } else {
        if (!("revision" in reply) || !validRevision(reply.revision)) throw Error("Invalid revision");
        const rev = reply.revision;
        if (reply.state === "saved" && write && view.account) {
          // A second trade might have been placed while the first request was pending.
          persist(view.account, rev, view.account !== sent);
        } else if (view.account !== sent) {
          requested = true;
        } else if (reply.state === "unchanged" && !write && rev === base) {
          if (view.status !== "saved") update({ status: "saved" });
        } else if (reply.state === "snapshot" && "account" in reply) {
          const remote =
            reply.account && typeof reply.account === "object"
              ? parse(JSON.stringify(reply.account))
              : null;
          if (!remote) throw Error("Invalid account");
          const account = accountOnly(remote);
          if (view.dirty && sent && canonical(account) !== canonical(sent)) {
            update({ status: "conflict", conflict: { account, revision: rev } });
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
    save(expected: View["account"], next: Account) {
      if (!mounted || view.conflict || view.account !== expected || view.status === "loading")
        return false;
      if (!current()) {
        void check();
        return false;
      }
      persist(next, view.revision, true);
      void check();
      return true;
    },
    resolve(expected: Snapshot, choice: "local" | "cloud") {
      if (!mounted || !view.account || view.conflict !== expected) return;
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
