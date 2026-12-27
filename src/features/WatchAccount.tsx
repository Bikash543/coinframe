"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import {
  CloudAlert,
  CloudCheck,
  CloudOff,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  RefreshCw,
  UserRound,
} from "lucide-react";
import { SYMBOLS } from "@/lib/market";
import { isPremium } from "./testWindow";
import { riskAgreement, signupConsent } from "@/lib/riskAgreement";
import styles from "./account.module.css";
import watch from "./watchlist.module.css";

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
  if (error || !session || session.user.id !== owner) throw Error("Your account changed. Log in again.");
  return session.access_token;
}

function readList(id: string | null): Saved & { raw?: string | null } {
  try {
    const raw = localStorage.getItem(storageKey(id));
    if (raw === null) return { list: starters, edits: {}, raw };
    const value = JSON.parse(raw);
    if (Array.isArray(value?.list)) {
      const list = value.list.filter((symbol: string) => SYMBOLS.includes(symbol));
      const edits: Edits = {};
      if (id) {
        for (const symbol of SYMBOLS) {
          if (typeof value.edits?.[symbol] === "boolean") edits[symbol] = value.edits[symbol];
        }
      }
      return { list: apply(list, edits), edits, raw };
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

// Keep public pages usable while account code loads, but never skip
// verification for a stored session, a sign-in return or blocked storage.
function emptyGuestSession(sessionKey: string) {
  if (client || !sessionKey) return false;
  try {
    if (window.location.hash) return false;
    const query = new URLSearchParams(window.location.search);
    return (
      Array.from(query.keys()).every((key) => key === "market" || key === "interval") &&
      localStorage.getItem(sessionKey) === null
    );
  } catch {
    return false;
  }
}

// Only check after the SDK has finished processing the sign-in return.
// A leftover code, token or provider error means that attempt did not finish.
export function unfinishedSignIn() {
  const url = new URL(window.location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  return ["error", "error_code", "error_description", "code", "access_token"].some(
    (field) => url.searchParams.has(field) || fragment.has(field),
  );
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
    agreementFor: null as string | null,
    syncing: false,
    failed: false,
    temporary: false,
  };
  const listeners = new Set<() => void>();
  let owner: string | null = null;
  let edits: Edits = {};
  let raw: string | null = null;
  let externalChanges = 0;
  let running: AbortController | undefined;
  let retry: number | undefined;
  let delay = 5000;
  let lastSync = -Infinity;
  let retryAuth: (() => void) | undefined;
  let prepareAuth: (() => void) | undefined;

  function notify(values: Partial<typeof state>) {
    state = { ...state, ...values };
    listeners.forEach((callback) => callback());
  }

  function cancelRetry() {
    window.clearTimeout(retry);
    retry = undefined;
  }

  function stopSync() {
    cancelRetry();
    running?.abort();
    running = undefined;
    delay = 5000;
    lastSync = -Infinity;
  }

  function retryLater(ms: number) {
    cancelRetry();
    if (!document.hidden && navigator.onLine !== false) {
      retry = window.setTimeout(sync, ms);
    }
  }

  function hasEdits() {
    return Object.keys(edits).length > 0;
  }

  // Storage events can arrive after a click or a network response. Always check
  // the shared queue before writing, including while an earlier request runs.
  function pull() {
    if (state.temporary) return;
    const saved = readList(owner);
    if (saved.raw === undefined || saved.raw === raw) return;
    raw = saved.raw;
    edits = saved.edits;
    externalChanges++;
    if (running) {
      notify({ list: saved.list });
      return;
    }
    cancelRetry();
    if (hasEdits()) {
      // Give the writing tab time to finish. Take over if it closes mid-save.
      retryLater(15000);
    } else {
      delay = 5000;
      lastSync = Date.now();
    }
    notify({ list: saved.list, failed: false, syncing: hasEdits() });
  }

  function save(list: string[]) {
    try {
      const next = JSON.stringify({ list, edits });
      localStorage.setItem(storageKey(owner), next);
      raw = next;
      notify({ list, temporary: false });
    } catch {
      notify({ list, temporary: true });
    }
  }

  async function sync() {
    if (!owner || running) return;
    cancelRetry();
    if (document.hidden || navigator.onLine === false) {
      notify({ syncing: false, failed: true });
      return;
    }
    const id = owner;
    const request = new AbortController();
    running = request;
    const start = externalChanges;
    const writing = hasEdits();
    notify({ syncing: true, failed: false });

    async function flush() {
      const db = await database();
      if (request.signal.aborted) return;
      pull();
      // Another tab may have already saved our edits while we waited for the lock.
      if (!hasEdits() && (writing || externalChanges !== start)) return;
      if (document.hidden || navigator.onLine === false) throw new Error("Watchlist paused");
      const sent = edits;
      const source = externalChanges;
      const { data, error } = await db
        .rpc("sync_watchlist", {
          p_owner: id,
          p_initial: readList(null).list,
          p_add: Object.keys(sent).filter((symbol) => sent[symbol]),
          p_remove: Object.keys(sent).filter((symbol) => !sent[symbol]),
        })
        .abortSignal(AbortSignal.any([request.signal, AbortSignal.timeout(12000)]));
      if (request.signal.aborted) return;
      pull();
      // An older snapshot must not resurrect a removal acknowledged by another tab.
      if (
        externalChanges !== source &&
        !Object.keys(sent).some((symbol) => edits[symbol] === sent[symbol])
      )
        return;
      if (
        error ||
        !Array.isArray(data) ||
        !data.every((symbol) => typeof symbol === "string") ||
        Object.entries(sent).some(([symbol, selected]) => data.includes(symbol) !== selected)
      ) {
        throw new Error("Watchlist unavailable");
      }
      // Only clear acknowledged edits. Keep reversals and additions made in flight.
      edits = Object.fromEntries(
        Object.entries(edits).filter(([symbol, value]) => sent[symbol] !== value),
      );
      save(
        apply(
          data.filter((symbol) => SYMBOLS.includes(symbol)),
          edits,
        ),
      );
    }

    try {
      if (!state.temporary && navigator.locks) {
        await navigator.locks
          .request(storageKey(id), { signal: request.signal }, flush)
          .catch((error) => {
            // Some private browsing contexts expose the API but deny access.
            if (error?.name !== "SecurityError") throw error;
            return flush();
          });
      } else await flush();
      if (request.signal.aborted) return;
      running = undefined;
      lastSync = Date.now();
      delay = 5000;
      if (hasEdits()) void sync();
      else notify({ syncing: false });
    } catch {
      if (request.signal.aborted) return;
      running = undefined;
      notify({ syncing: false, failed: true });
      retryLater(delay);
      delay = Math.min(120000, delay * 2);
    }
  }

  function select(
    user: User | null,
    ready = true,
    authFailed = false,
    agreementFor: string | null = null,
  ) {
    stopSync();
    owner = user?.id ?? null;
    const saved = readList(owner);
    raw = saved.raw ?? null;
    edits = saved.edits;
    notify({
      email: user?.email ?? null,
      userId: owner,
      premium: isPremium(user),
      ready,
      authFailed,
      pendingAgreement: !!agreementFor,
      agreementFor,
      failed: false,
      syncing: false,
      list: saved.list,
      temporary: saved.raw === undefined,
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
    prepareAuth: () => prepareAuth?.(),
    sync,
    toggle(symbol: string) {
      if (!SYMBOLS.includes(symbol)) return;
      const change = { [symbol]: !state.list.includes(symbol) };
      pull();
      if (change[symbol] === state.list.includes(symbol)) return;
      if (owner) edits = { ...edits, ...change };
      save(apply(state.list, change));
      if (owner && (!state.failed || retry === undefined)) void sync();
    },
    mount(deferGuest = false) {
      let check = 0;
      let waitingForLogin = false;
      const sessionKey =
        enabled && url ? "sb-" + new URL(url).hostname.split(".")[0] + "-auth-token" : "";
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
          expiry = window.setTimeout(
            () => {
              // Never leave private state mounted beyond the last verified
              // expiry, even when a refresh for this same user is in flight.
              if (owner === expectedId || state.agreementFor === expectedId) select(null, false);
              if (run === check) void verify(db, expectedId, ++check);
            },
            Math.min(expiresIn, 2_147_483_647),
          );
          if (!agreement.data) select(null, true, false, expectedId);
          else if (owner === user.id) notify({ email: user.email ?? null, premium: isPremium(user) });
          else select(user);
        } catch {
          if (run === check) reset(true);
        }
      }

      async function listen() {
        waitingForLogin = false;
        const attempt = ++check;
        unsubscribe?.();
        window.clearTimeout(expiry);
        window.clearTimeout(pending);
        select(null, attempt === 1 && emptyGuestSession(sessionKey));
        try {
          const db = await database();
          if (attempt !== check) return;
          const { data } = db.auth.onAuthStateChange((event, session) => {
            window.clearTimeout(pending);
            if (!session?.user?.id || event === "SIGNED_OUT") {
              reset();
              return;
            }
            const run = ++check;
            const id = session.user.id;
            if (owner !== id && state.agreementFor !== id) {
              window.clearTimeout(expiry);
              select(null, false);
            }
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
        prepareAuth = () => {
          if (waitingForLogin) void listen();
        };
        waitingForLogin = deferGuest && emptyGuestSession(sessionKey);
        if (waitingForLogin) select(null);
        else void listen();
      } else select(null);

      const refresh = () => {
        if (document.hidden) {
          cancelRetry();
          return;
        }
        if (!owner) return;
        pull();
        const stale = Date.now() - lastSync >= 15000;
        if (retry === undefined && (state.failed || hasEdits() || stale)) void sync();
      };
      const resume = (event: Event) => {
        if (waitingForLogin) {
          try {
            if (localStorage.getItem(sessionKey) !== null) prepareAuth?.();
          } catch {
            prepareAuth?.();
          }
        }
        if (state.authFailed) retryAuth?.();
        else if (event.type === "online" && owner && !document.hidden) void sync();
        else refresh();
      };
      const storage = (event: StorageEvent) => {
        if (waitingForLogin && event.key === sessionKey && event.newValue !== null) prepareAuth?.();
        if (event.key === null || event.key === storageKey(owner)) pull();
      };
      document.addEventListener("visibilitychange", refresh);
      window.addEventListener("online", resume);
      window.addEventListener("focus", resume);
      window.addEventListener("storage", storage);
      return () => {
        check++;
        retryAuth = prepareAuth = undefined;
        window.clearTimeout(pending);
        window.clearTimeout(expiry);
        stopSync();
        unsubscribe?.();
        document.removeEventListener("visibilitychange", refresh);
        window.removeEventListener("online", resume);
        window.removeEventListener("focus", resume);
        window.removeEventListener("storage", storage);
      };
    },
  };
}

export function useWatchlist(deferGuest = false) {
  const [store] = useState(createWatchlist);
  useEffect(() => store.mount(deferGuest), [store, deferGuest]);
  const view = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  return {
    watchlist: view.list,
    toggle: store.toggle,
    account: { ...view, retry: store.sync, retryAuth: store.retryAuth, prepareAuth: store.prepareAuth },
  };
}

type Mode = "login" | "signup";
type Account = ReturnType<typeof useWatchlist>["account"];

function PasswordField({
  locked,
  invalid,
  visible,
  onToggle,
}: {
  locked: boolean;
  invalid: boolean;
  visible: boolean;
  onToggle: () => void;
}) {
  const [caps, setCaps] = useState(false);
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
          autoCorrect="off"
          enterKeyHint="go"
          readOnly={locked}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? "account-login-error" : undefined}
          onKeyDown={(event) => setCaps(event.getModifierState("CapsLock"))}
          onKeyUp={(event) => setCaps(event.getModifierState("CapsLock"))}
          onBlur={() => setCaps(false)}
          placeholder="Your password"
          required
        />
        <button
          type="button"
          aria-label={(visible ? "Hide " : "Show ") + "password"}
          aria-controls="account-password"
          disabled={locked}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onToggle}
        >
          {visible ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </div>
      {caps && !locked && (
        <p className={styles.setup} role="status">
          Caps Lock is on.
        </p>
      )}
    </div>
  );
}

function GoogleMark() {
  return (
    <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.76h3.57c2.09-1.92 3.27-4.75 3.27-8.09Z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.29-2.66l-3.57-2.76c-.98.66-2.24 1.05-3.72 1.05-2.86 0-5.29-1.93-6.16-4.53H2.15v2.84A11 11 0 0 0 12 23Z"
      />
      <path fill="#FBBC05" d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.15a11 11 0 0 0 0 9.88l3.69-2.84Z" />
      <path
        fill="#EA4335"
        d="M12 5.37c1.62 0 3.07.56 4.21 1.65l3.15-3.15A10.57 10.57 0 0 0 12 1a11 11 0 0 0-9.85 6.06L5.84 9.9C6.71 7.3 9.14 5.37 12 5.37Z"
      />
    </svg>
  );
}

function Agreement({ identity, onAccepted }: { identity: string; onAccepted: () => void }) {
  const disclosureId = useId();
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
      // Bind consent to the identity that saw the form. A second tab may
      // have switched the active SDK session while this form was open.
      const token = await accountToken(identity);
      const { data, error } = await db
        .rpc("accept_coinframe_agreement", {
          p_version: consent.risk_agreement_version,
        })
        .setHeader("Authorization", "Bearer " + token)
        .abortSignal(AbortSignal.timeout(12_000));
      if (error || data !== true) throw Error();
      onAccepted();
    } catch {
      setError("We couldn’t save your agreement. Check your connection and try again.");
      setBusy(false);
    }
  }
  return (
    <div className={styles.panel}>
      <span role="status" className="sr-only">
        {busy ? "Saving your agreement…" : ""}
      </span>
      <form
        onSubmit={confirm}
        className={styles.panel}
        aria-labelledby={disclosureId + "-title"}
        aria-busy={busy}
      >
        <div className={styles.risk}>
          <strong id={disclosureId + "-title"}>Crypto risk disclosure</strong>
          <p id={disclosureId}>{riskAgreement.notice}</p>
          <label>
            <input
              type="checkbox"
              name="riskAgreement"
              value={riskAgreement.version}
              required
              checked={accepted}
              disabled={busy}
              onChange={(event) => setAccepted(event.target.checked)}
              aria-describedby={disclosureId}
            />
            <span>{riskAgreement.acceptance}</span>
          </label>
        </div>
        {error && (
          <p id={disclosureId + "-error"} role="alert" className={styles.error}>
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={!accepted || busy}
          aria-describedby={error ? disclosureId + "-error" : undefined}
          className={styles.primary}
        >
          {busy ? "Saving…" : "Continue to Coinframe"}
        </button>
      </form>
      <SignOut />
    </div>
  );
}

const loginMessages = {
  invalid: "Check your email and password. If you signed up with Google, continue with Google.",
  limited: "Too many attempts. Try again later or continue with Google.",
  connection: "Couldn’t connect. Check your connection and try again.",
  failed: "Couldn’t log in. Try again or continue with Google.",
};

function AccountForm({
  recoverSubscription,
  initialMode,
  standalone,
  ready,
}: {
  initialMode: Mode;
  standalone: boolean;
  ready: boolean;
  recoverSubscription?: () => void;
}) {
  const [mode, setMode] = useState(initialMode);
  const [busy, setBusy] = useState<"google" | "password" | null>(null);
  const [error, setError] = useState("");
  const [loginError, setLoginError] = useState<keyof typeof loginMessages | null>(null);
  const [visible, setVisible] = useState(false);
  const pending = useRef<symbol | null>(null);
  const signup = mode === "signup";
  const signupHintId = useId();
  const locked = !!busy || !enabled;
  const invalid = loginError === "invalid";
  const progress =
    busy === "google"
      ? "Opening Google…"
      : busy === "password"
        ? "Logging in…"
        : enabled && !ready
          ? "Checking your session…"
          : "";

  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      pending.current = null;
      setBusy(null);
      setVisible(false);
      setLoginError(null);
    };
    window.addEventListener("pageshow", restore);
    return () => {
      pending.current = null;
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  useEffect(() => {
    if (!standalone || !ready || !unfinishedSignIn()) return;
    const handle = window.setTimeout(() => {
      window.history.replaceState(window.history.state, "", window.location.pathname);
      setError("Sign-in didn’t finish. Try Google again in this browser.");
    }, 0);
    return () => clearTimeout(handle);
  }, [standalone, ready]);

  // Lock both methods before React commits. A restored page can start a new attempt.
  function begin(method: "google" | "password") {
    if (!ready || locked || pending.current) return;
    const request = Symbol(method);
    pending.current = request;
    setVisible(false);
    setError("");
    setLoginError(null);
    setBusy(method);
    return request;
  }

  useEffect(() => {
    if (busy !== "google") return;
    // An aborted provider navigation may leave this document open without a
    // pageshow event. Release both sign-in methods for a deliberate retry.
    const timer = window.setTimeout(() => {
      if (!pending.current) return;
      pending.current = null;
      setBusy(null);
      setError("Google didn’t open. Check your connection and try again.");
    }, 12_000);
    return () => window.clearTimeout(timer);
  }, [busy]);

  async function google() {
    const request = begin("google");
    if (!request) return;
    const offline = () => navigator.onLine === false;
    try {
      if (offline()) throw Error();
      const db = await database();
      if (pending.current !== request) return;
      const { data, error } = await db.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: window.location.origin + "/login",
          queryParams: { prompt: "select_account" },
          skipBrowserRedirect: true,
        },
      });
      if (pending.current !== request) return;
      if (error || !data.url || offline()) throw Error();
      window.location.assign(data.url);
    } catch {
      if (pending.current !== request) return;
      pending.current = null;
      setError("Couldn’t open Google. Check your connection and try again.");
      setBusy(null);
    }
  }

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (signup) return;
    const request = begin("password");
    if (!request) return;
    try {
      if (navigator.onLine === false) {
        setLoginError("connection");
        return;
      }
      const form = new FormData(event.currentTarget);
      const db = await database();
      if (pending.current !== request) return;
      const { error } = await db.auth.signInWithPassword({
        email: String(form.get("email") ?? "").trim(),
        password: String(form.get("password") ?? ""),
      });
      if (pending.current !== request) return;
      if (!error) {
        recoverSubscription?.();
        return;
      }
      if (error.status === 429) setLoginError("limited");
      else if (error.code === "invalid_credentials") setLoginError("invalid");
      else if (!error.status) setLoginError("connection");
      else setLoginError("failed");
    } catch {
      if (pending.current === request) setLoginError("connection");
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(null);
      }
    }
  }

  return (
    <div className={styles.panel}>
      {!standalone && (
        <div className={styles.switcher} role="group" aria-label="Account options">
          {(["login", "signup"] as const).map((option) => (
            <button
              type="button"
              key={option}
              aria-pressed={mode === option}
              disabled={!!busy}
              onClick={() => {
                setMode(option);
                setVisible(false);
                setLoginError(null);
                setError("");
              }}
            >
              {option === "login" ? "Log in" : "Sign up"}
            </button>
          ))}
        </div>
      )}
      {!enabled && (
        <p id={signup ? signupHintId : undefined} className={styles.setup}>
          Sign-in is unavailable right now.
        </p>
      )}
      <button
        type="button"
        className={styles.google}
        onClick={google}
        disabled={!enabled || !ready || !!busy}
        aria-busy={signup ? !!progress : undefined}
        aria-describedby={signup ? signupHintId : undefined}
      >
        <GoogleMark />
        {signup
          ? progress || "Sign up with Google"
          : busy === "google"
            ? "Opening Google…"
            : "Continue with Google"}
      </button>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {signup ? (
        <>
          <span role="status" className="sr-only">
            {progress}
          </span>
          {enabled && (
            <p id={signupHintId} className={styles.signupHint}>
              Choose your Google account, then review the crypto risk disclosure to finish signing up.
            </p>
          )}
        </>
      ) : (
        <>
          <div className={styles.divider}>or log in with your password</div>
          <span role="status" className="sr-only">
            {progress}
          </span>
          <form
            className={styles.panel}
            method="post"
            aria-label="Log in with your password"
            aria-busy={!!busy}
            onSubmit={login}
            onInput={() => {
              if (loginError) setLoginError(null);
              if (error) setError("");
            }}
          >
            <div className={styles.field}>
              <label htmlFor="account-email">Email address</label>
              <div className={styles.control}>
                <Mail size={16} aria-hidden="true" />
                <input
                  id="account-email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="next"
                  maxLength={254}
                  placeholder="you@example.com"
                  readOnly={locked}
                  aria-invalid={invalid || undefined}
                  aria-describedby={invalid ? "account-login-error" : undefined}
                  required
                />
              </div>
            </div>
            <PasswordField
              locked={locked}
              invalid={invalid}
              visible={visible}
              onToggle={() => setVisible((shown) => !shown)}
            />
            {loginError && (
              <p role="alert" id="account-login-error" className={styles.error}>
                {loginMessages[loginError]}
              </p>
            )}
            <button className={styles.primary} type="submit" disabled={!ready || locked}>
              {busy !== "google" && progress ? progress : "Log in"}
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
export function SignOut({ owner }: { owner?: string }) {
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

function subscribeToConnection(update: () => void) {
  window.addEventListener("online", update);
  window.addEventListener("offline", update);
  return () => {
    window.removeEventListener("online", update);
    window.removeEventListener("offline", update);
  };
}

function watchlistStatus({ userId, temporary, syncing, failed }: Account, offline: boolean) {
  if (!userId) {
    return {
      Icon: UserRound,
      state: temporary ? "temporary" : "guest",
      text: temporary
        ? "Watchlist changes last until you close or reload this tab."
        : "Watchlist saved in this browser.",
    };
  }
  if (offline) {
    return {
      Icon: CloudOff,
      state: "offline",
      text: temporary
        ? "Offline. Keep this tab open until your watchlist syncs."
        : "Offline. Watchlist sync resumes when you reconnect.",
    };
  }
  if (failed) {
    return {
      Icon: CloudAlert,
      state: "delayed",
      text: temporary
        ? "Watchlist sync delayed. Keep this tab open while we retry."
        : "Watchlist sync delayed. We’ll retry automatically.",
    };
  }
  if (syncing) return { Icon: RefreshCw, state: "syncing", text: "Syncing your watchlist…" };
  return { Icon: CloudCheck, state: "synced", text: "Watchlist synced to your account." };
}

function WatchlistIdentity({ account }: { account: Account }) {
  const offline = useSyncExternalStore(
    subscribeToConnection,
    () => navigator.onLine === false,
    () => false,
  );
  const status = useRef<HTMLParagraphElement>(null);
  const { Icon, state, text } = watchlistStatus(account, offline);

  // A background retry or connection change can also remove the focused button.
  const retryRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (button === document.activeElement) status.current?.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div className={styles.identity + " " + watch.syncRow} data-state={state}>
      <span className={styles.icon} aria-hidden="true">
        <Icon size={17} />
      </span>
      <div>
        <strong>{account.userId ? account.email || "Signed in" : "Guest mode"}</strong>
        <p role="status" aria-atomic="true" ref={status} tabIndex={-1}>
          {text}
        </p>
      </div>
      {state === "delayed" && (
        <button
          className={styles.secondary}
          type="button"
          aria-label="Retry watchlist sync"
          ref={retryRef}
          onClick={account.retry}
        >
          Retry
        </button>
      )}
    </div>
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
  const { userId, ready, authFailed, prepareAuth } = account;
  useEffect(() => {
    prepareAuth?.();
  }, [prepareAuth]);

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
      {account.pendingAgreement && account.agreementFor && (
        <Agreement
          key={account.agreementFor}
          identity={account.agreementFor}
          onAccepted={account.retryAuth}
        />
      )}
      {!userId && !account.pendingAgreement && (
        <AccountForm
          key={initialMode}
          recoverSubscription={authFailed ? account.retryAuth : undefined}
          initialMode={initialMode}
          standalone={standalone}
          ready={ready}
        />
      )}
      {!standalone && !account.pendingAgreement && <WatchlistIdentity account={account} />}
      {userId && <SignOut owner={userId} />}
    </section>
  );
}
