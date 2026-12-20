"use client";

import { useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { CloudCheck, Eye, EyeOff, KeyRound, Mail, UserRound } from "lucide-react";
import { SYMBOLS } from "@/lib/market";
import { isPremium } from "./testWindow";
import { riskAgreement, signupConsent } from "@/lib/riskAgreement";
import styles from "./account.module.css";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
const enabled = Boolean(
  url &&
    URL.canParse(url) &&
    (url.startsWith("https://") || /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url)) &&
    key?.startsWith("sb_publishable_"),
);
const starters = ["BTC", "ETH", "SOL"];
type Edits = Record<string, boolean>;
type Saved = { list: string[]; edits: Edits };

let client: Promise<SupabaseClient> | undefined;
export function database() {
  if (!enabled || !url || !key) throw new Error("Accounts are unavailable.");
  const endpoint = url;
  const publishable = key;
  return (client ??= import("@supabase/supabase-js")
    .then(({ createClient }) =>
      createClient(endpoint, publishable, {
        auth: {
          flowType: "pkce",
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
        global: {
          fetch: (input, init) =>
            fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(15000) }),
        },
      }),
    )
    .catch((error) => {
      client = undefined;
      throw error;
    }));
}

// Only forward the current session to our own server action. The server rechecks the user and plan.
export async function accountToken(owner: string) {
  const db = await database();
  const {
    data: { session },
    error,
  } = await db.auth.getSession();
  if (error || !session || session.user.id !== owner)
    throw Error("Your account changed. Log in again.");
  return session.access_token;
}

function readList(id: string | null): Saved {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(id)) ?? "null");
    if (Array.isArray(value?.list)) {
      const list = [...new Set<string>(value.list)].filter((symbol) => SYMBOLS.includes(symbol));
      const edits: Edits = {};
      for (const symbol of SYMBOLS) {
        if (id && typeof value.edits?.[symbol] === "boolean") edits[symbol] = value.edits[symbol];
      }
      return { list, edits };
    }
  } catch {
    // A blocked or corrupted browser store must not prevent using the dashboard.
  }
  return { list: starters, edits: {} };
}

function storageKey(id: string | null) {
  return "market.watchlist.v1." + (id ?? "guest");
}

function apply(list: string[], edits: Edits) {
  const result = new Set(list);
  for (const [symbol, selected] of Object.entries(edits)) {
    if (selected) result.add(symbol);
    else result.delete(symbol);
  }
  return [...result];
}

function createWatchlist() {
  let state = {
    list: starters,
    email: null as string | null,
    userId: null as string | null,
    ready: false,
    premium: false,
    authFailed: false,
    pendingAgreement: false,
    syncing: false,
    failed: false,
    temporary: false,
  };
  const listeners = new Set<() => void>();
  let owner: string | null = null;
  let edits: Edits = {};
  let revision = 0;
  let retryAuth: (() => void) | undefined;

  function notify(values: Partial<typeof state>) {
    state = { ...state, ...values };
    listeners.forEach((callback) => callback());
  }

  function save(list: string[]) {
    try {
      localStorage.setItem(storageKey(owner), JSON.stringify({ list, edits }));
      notify({ list, temporary: false });
    } catch {
      notify({ list, temporary: true });
    }
  }

  async function sync() {
    if (!owner || state.syncing) return;
    const run = revision;
    const id = owner;
    const sent = edits;
    notify({ syncing: true, failed: false });
    try {
      const db = await database();
      if (run !== revision) return;
      const { data, error } = await db
        .rpc("sync_watchlist", {
          p_owner: id,
          p_initial: readList(null).list,
          p_add: Object.keys(sent).filter((symbol) => sent[symbol]),
          p_remove: Object.keys(sent).filter((symbol) => !sent[symbol]),
        })
        .abortSignal(AbortSignal.timeout(12000));
      if (run !== revision) return;
      if (error || !Array.isArray(data)) throw new Error("Watchlist unavailable");
      // Keep any changes made while the request was in flight, including reversals.
      edits = Object.fromEntries(
        Object.entries(edits).filter(([symbol, value]) => sent[symbol] !== value),
      );
      save(
        apply(
          data.filter((symbol) => SYMBOLS.includes(symbol)),
          edits,
        ),
      );
      notify({ syncing: false });
      if (Object.keys(edits).length) void sync();
    } catch {
      if (run === revision) notify({ syncing: false, failed: true });
    }
  }

  function select(
    user: User | null,
    ready = true,
    authFailed = false,
    pendingAgreement = false,
  ) {
    owner = user?.id ?? null;
    revision++;
    const saved = readList(owner);
    edits = saved.edits;
    notify({
      email: user?.email ?? null,
      userId: owner,
      premium: isPremium(user),
      ready,
      authFailed,
      pendingAgreement,
      failed: false,
      syncing: false,
      list: saved.list,
      temporary: false,
    });
    if (owner) void sync();
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => state,
    retryAuth: () => retryAuth?.(),
    sync,
    toggle(symbol: string) {
      if (!SYMBOLS.includes(symbol)) return;
      const change = { [symbol]: !state.list.includes(symbol) };
      if (owner) edits = { ...edits, ...change };
      save(apply(state.list, change));
      if (owner) void sync();
    },
    mount() {
      let check = 0;
      let unsubscribe: (() => void) | undefined;
      let pending: number | undefined;
      let expiry: number | undefined;

      // Invalidate outstanding checks before switching back to the guest watchlist.
      function reset(failed = false) {
        check++;
        window.clearTimeout(pending);
        window.clearTimeout(expiry);
        select(null, true, failed);
      }

      // getSession() lets the SDK renew an expired token, including after a sleeping tab wakes.
      // Only publish the account after Auth and the agreement check confirm the same identity.
      async function verify(db: SupabaseClient, expectedId: string, run: number) {
        if (run !== check) return;
        try {
          const {
            data: { session },
            error,
          } = await db.auth.getSession();
          if (run !== check) return;
          if (error || !session || session.user?.id !== expectedId) {
            reset(true);
            return;
          }
          const [identity, agreement] = await Promise.all([
            db.auth.getUser(session.access_token),
            db
              .rpc("coinframe_agreement_accepted")
              .setHeader("Authorization", "Bearer " + session.access_token)
              .abortSignal(AbortSignal.timeout(12000)),
          ]);
          if (run !== check) return;
          const user = identity.data.user;
          const expiresIn = (session.expires_at ?? 0) * 1000 - Date.now();
          if (
            identity.error ||
            !user?.id ||
            user.is_anonymous ||
            user.id !== expectedId ||
            agreement.error ||
            typeof agreement.data !== "boolean" ||
            !Number.isFinite(expiresIn) ||
            expiresIn <= 0
          ) {
            reset(true);
            return;
          }

          // Normally TOKEN_REFRESHED replaces this timer before it runs.
          window.clearTimeout(expiry);
          expiry = window.setTimeout(() => {
            if (run === check) void verify(db, expectedId, ++check);
          }, Math.min(expiresIn, 2_147_483_647));
          if (!agreement.data) select(null, true, false, true);
          else if (owner === user.id) notify({ email: user.email ?? null, premium: isPremium(user) });
          else select(user);
        } catch {
          if (run === check) reset(true);
        }
      }

      async function listen() {
        const attempt = ++check;
        unsubscribe?.();
        select(null, false);
        try {
          const db = await database();
          if (attempt !== check) return;
          const { data } = db.auth.onAuthStateChange((event, session) => {
            window.clearTimeout(pending);
            window.clearTimeout(expiry);
            if (!session?.user?.id || event === "SIGNED_OUT") {
              reset();
              return;
            }
            const run = ++check;
            const id = session.user.id;
            if (owner !== id) select(null, false);
            // Never await another auth call inside Supabase's event callback.
            pending = window.setTimeout(() => void verify(db, id, run), 0);
          });
          unsubscribe = () => data.subscription.unsubscribe();
        } catch {
          if (attempt === check) reset(true);
        }
      }

      if (enabled) {
        retryAuth = listen;
        void listen();
      } else select(null);

      const refresh = () => {
        if (state.authFailed) retryAuth?.();
        else if (owner) void sync();
      };
      const storage = (event: StorageEvent) => {
        if (event.key !== storageKey(owner)) return;
        if (owner) {
          if (!state.syncing && !Object.keys(edits).length) notify({ list: readList(owner).list });
        } else notify({ list: readList(null).list });
      };
      window.addEventListener("online", refresh);
      window.addEventListener("focus", refresh);
      window.addEventListener("storage", storage);
      return () => {
        check++;
        retryAuth = undefined;
        window.clearTimeout(pending);
        window.clearTimeout(expiry);
        revision++;
        unsubscribe?.();
        window.removeEventListener("online", refresh);
        window.removeEventListener("focus", refresh);
        window.removeEventListener("storage", storage);
      };
    },
  };
}

export function useWatchlist() {
  const [store] = useState(createWatchlist);
  useEffect(() => store.mount(), [store]);
  const view = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  return {
    watchlist: view.list,
    toggle: store.toggle,
    account: { ...view, retry: store.sync, retryAuth: store.retryAuth },
  };
}

type Mode = "login" | "signup";
type Account = ReturnType<typeof useWatchlist>["account"];

function PasswordField() {
  const [visible, setVisible] = useState(false);
  const [caps,setCaps]=useState(false);
  return (
    <div className={styles.field}>
      <label htmlFor="account-password">Password</label>
      <div className={styles.control}>
        <KeyRound size={16} aria-hidden="true" />
        <input
          id="account-password"
          name="password"
          type={visible ? "text" : "password"}
          autoComplete="current-password"
          autoCapitalize="none"
          spellCheck={false}
          onKeyUp={event=>setCaps(event.getModifierState("CapsLock"))}
          onBlur={()=>setCaps(false)}
          placeholder="Your password"
          required
        />
        <button
          type="button"
          aria-label={(visible ? "Hide " : "Show ") + "password"}
          aria-controls="account-password"
          onClick={() => setVisible(!visible)}
        >
          {visible ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </div>
      {caps && <p className={styles.setup} role="status">Caps Lock is on.</p>}
    </div>
  );
}

function GoogleMark() {
  return (
    <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.76h3.57c2.09-1.92 3.27-4.75 3.27-8.09Z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.29-2.66l-3.57-2.76c-.98.66-2.24 1.05-3.72 1.05-2.86 0-5.29-1.93-6.16-4.53H2.15v2.84A11 11 0 0 0 12 23Z" />
      <path fill="#FBBC05" d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.15a11 11 0 0 0 0 9.88l3.69-2.84Z" />
      <path fill="#EA4335" d="M12 5.37c1.62 0 3.07.56 4.21 1.65l3.15-3.15A10.57 10.57 0 0 0 12 1a11 11 0 0 0-9.85 6.06L5.84 9.9C6.71 7.3 9.14 5.37 12 5.37Z" />
    </svg>
  );
}

function Agreement({ onAccepted }: { onAccepted: () => void }) {
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const consent = signupConsent(new FormData(event.currentTarget));
    if (!consent || !accepted || busy) return;
    setBusy(true);
    setError("");
    try {
      const db = await database();
      const { data, error } = await db.rpc("accept_coinframe_agreement", {
        p_version: consent.risk_agreement_version,
      });
      if (error || data !== true) throw Error();
      onAccepted();
    } catch {
      setError("We couldn’t save your agreement. Check your connection and try again.");
      setBusy(false);
    }
  }
  return (
    <div className={styles.panel}>
      <form onSubmit={confirm} className={styles.panel} aria-busy={busy}>
        <div className={styles.risk}>
          <strong>Crypto risk disclosure</strong>
          <p id="risk-disclosure">{riskAgreement.notice}</p>
          <label>
            <input
              type="checkbox"
              name="riskAgreement"
              value={riskAgreement.version}
              required
              checked={accepted}
              disabled={busy}
              onChange={(event) => setAccepted(event.target.checked)}
              aria-describedby="risk-disclosure"
            />
            <span>{riskAgreement.acceptance}</span>
          </label>
        </div>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <button type="submit" disabled={!accepted || busy} className={styles.primary}>
          {busy ? "Saving…" : "Continue to Coinframe"}
        </button>
      </form>
      <SignOut />
    </div>
  );
}

function AccountForm({
  initialMode,
  standalone,
  ready,
}: {
  initialMode: Mode;
  standalone: boolean;
  ready: boolean;
}) {
  const [mode, setMode] = useState(initialMode);
  const [busy, setBusy] = useState<"google" | "password" | null>(null);
  const [error, setError] = useState("");
  const signup = mode === "signup";
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(null);
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  useEffect(() => {
    if (!standalone || !ready) return;
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    const failed = ["error", "error_code", "error_description", "code", "access_token"]
      .some((field) => url.searchParams.has(field) || fragment.has(field));
    if (!failed) return;
    const handle = window.setTimeout(() => {
      window.history.replaceState(window.history.state, "", url.pathname);
      setError("Sign-in didn’t finish. Try Google again in this browser.");
    }, 0);
    return () => clearTimeout(handle);
  }, [standalone, ready]);

  async function google() {
    if (!enabled || busy || !ready) return;
    setError("");
    setBusy("google");
    try {
      const db = await database();
      const { data, error } = await db.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: window.location.origin + "/login",
          queryParams: { prompt: "select_account" },
          skipBrowserRedirect: true,
        },
      });
      if (error || !data.url) throw Error();
      window.location.assign(data.url);
    } catch {
      setError("Couldn’t open Google. Check your connection and try again.");
      setBusy(null);
    }
  }

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!enabled || busy || signup || !ready) return;
    const form = new FormData(event.currentTarget);
    setError("");
    setBusy("password");
    try {
      const db = await database();
      const { error } = await db.auth.signInWithPassword({
        email: String(form.get("email") ?? "").trim(),
        password: String(form.get("password") ?? ""),
      });
      if (error) {
        setError(
          error.status === 429
            ? "Password sign-in is temporarily limited. You can still use Google."
            : error.code === "invalid_credentials"
              ? "Email or password incorrect. If you joined with Google, continue with Google."
              : "Couldn’t log in with this password. Try again or continue with Google.",
        );
      }
    } catch {
      setError("Couldn’t connect. Please check your internet connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className={styles.panel} aria-busy={!!busy}>
      {!standalone && (
        <div className={styles.switcher} role="group" aria-label="Account options">
          {(["login", "signup"] as const).map((option) => (
            <button type="button" key={option} aria-pressed={mode === option} disabled={!!busy}
              onClick={() => { setMode(option); setError(""); }}>
              {option === "login" ? "Log in" : "Sign up"}
            </button>
          ))}
        </div>
      )}
      {!enabled && <p className={styles.setup}>Sign-in is unavailable right now.</p>}
      <button type="button" className={styles.google} onClick={google} disabled={!enabled || !ready || !!busy}>
        <GoogleMark />
        {busy === "google" ? "Opening Google…" : signup ? "Sign up with Google" : "Continue with Google"}
      </button>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {signup ? (
        <p className={styles.signupHint}>Choose your Google account, then review the crypto risk disclosure to finish signing up.</p>
      ) : (
        <>
          <div className={styles.divider}>or log in with your password</div>
          <form className={styles.panel} method="post" onSubmit={login}>
            <div className={styles.field}>
              <label htmlFor="account-email">Email address</label>
              <div className={styles.control}>
                <Mail size={16} aria-hidden="true" />
                <input id="account-email" name="email" autoCapitalize="none" spellCheck={false}
                  type="email" autoComplete="username" maxLength={254} placeholder="you@example.com" required />
              </div>
            </div>
            <PasswordField />
            <button className={styles.primary} type="submit" disabled={!ready || !!busy || !enabled}>
              {busy === "password" ? "Logging in…" : "Log in"}
            </button>
          </form>
        </>
      )}
    </div>
  );
}

// Disconnect only the current browser. A failed cleanup must never prevent sign-out.
async function disconnectPush(db: SupabaseClient, owner: string) {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
  const reg = await navigator.serviceWorker.getRegistration("/");
  const sub = await reg?.pushManager.getSubscription();
  const key = sub?.toJSON().keys?.p256dh;
  if (!sub || !key) return;
  await Promise.allSettled([
    sub.unsubscribe(),
    db
      .from("push_devices")
      .delete()
      .eq("user_id", owner)
      .eq("p256dh", key)
      .abortSignal(AbortSignal.timeout(2000)),
    reg?.getNotifications().then((rows) => rows.forEach((n) => n.close())),
  ]);
}
function SignOut({ owner }: { owner?: string }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function logout() {
    setBusy(true);
    setFailed(false);
    try {
      const db = await database();
      if (owner) await disconnectPush(db, owner).catch(() => undefined);
      const { error } = await db.auth.signOut({ scope: "local" });
      if (error) throw error;
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button className={styles.secondary} type="button" disabled={busy} onClick={logout}>
        {busy ? "Signing out…" : "Sign out"}
      </button>
      {failed && (
        <p role="alert" className={styles.error}>
          Couldn’t sign out. Please try again.
        </p>
      )}
    </>
  );
}

export function AccountPanel({
  account,
  initialMode = "login",
  standalone = false,
}: {
  account: Account;
  initialMode?: Mode;
  standalone?: boolean;
}) {
  const { email, userId, ready, authFailed, syncing, temporary, failed } = account;
  const status = userId
    ? failed
      ? "Sync paused. Retry to save your changes."
      : syncing
        ? "Syncing your watchlist…"
        : "Watchlist synced across devices"
    : temporary
      ? "Watchlist available for this session only"
      : "Watchlist saved on this device";

  if (!ready && !standalone) return <p role="status">Checking your session…</p>;
  return (
    <section
      className={standalone ? styles.panel + " " + styles.standalone : styles.panel}
      aria-label="Account"
    >
      {authFailed && (
        <div className={styles.identity} role="alert">
          <p>Couldn’t verify your session. Check your connection or log in again.</p>
          <button type="button" className={styles.secondary} onClick={account.retryAuth}>
            Retry
          </button>
        </div>
      )}
      {account.pendingAgreement && <Agreement onAccepted={account.retryAuth} />}
      {!userId && !account.pendingAgreement && (
        <AccountForm
          key={initialMode}
          initialMode={initialMode}
          standalone={standalone}
          ready={ready}
        />
      )}
      {!standalone && !account.pendingAgreement && (
        <div className={styles.identity}>
          <span className={styles.icon} aria-hidden="true">
            {userId && !failed ? <CloudCheck size={17} /> : <UserRound size={17} />}
          </span>
          <div>
            <strong>{userId ? email || "Signed in" : "Guest mode"}</strong>
            <p aria-live="polite">{status}</p>
          </div>
          {userId && failed && (
            <button className={styles.secondary} type="button" onClick={account.retry}>
              Retry
            </button>
          )}
        </div>
      )}
      {userId && <SignOut owner={userId} />}
    </section>
  );
}
