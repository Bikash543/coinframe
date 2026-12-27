"use client";

import {
  memo,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowDownRight,
  ArrowUpRight,
  Bell,
  BellRing,
  ChevronDown,
  Clock3,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { SYMBOLS, venue, type Ticker } from "@/lib/market";
import { watchPaperPrices } from "@/lib/paperPrices";
import { coinNames } from "@/lib/sections";
import { Coin } from "./Prices";
import {
  arm,
  targetDistance,
  evaluate,
  fresh,
  keyFor,
  maxActive,
  parseTarget,
  reached,
  readAlerts,
  ruleId,
  type Active,
  type AlertBook,
  type Hit,
  type Rule,
} from "./priceAlertRules";
import { BackgroundList, useBackground } from "./BackgroundAlerts";
import s from "./priceAlerts.module.css";

type Props = {
  owner: string | null;
  symbol: string;
  tickers: Ticker[];
  status: string;
  now: number;
  open: boolean;
  onClose: () => void;
  select: (symbol: string) => void;
  onCount: (active: number) => void;
};
const supported = new Set(SYMBOLS);
const MarketOptions = memo(function MarketOptions() {
  return [...SYMBOLS].sort().map((symbol) => (
    <option key={symbol} value={symbol}>
      {symbol} · {coinNames[symbol]}
    </option>
  ));
});
const decimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 18 });
const stamp = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "UTC",
});
const label = (rule: Rule) =>
  rule.symbol + (rule.above ? " above " : " below ") + decimal.format(rule.target);

function activeStatus(row: Active, quote: Ticker | undefined, now: number) {
  if (row.pending) return "Waiting for the first " + venue(row.symbol) + " quote";
  if (!fresh(quote, now)) return "Waiting for a fresh " + venue(row.symbol) + " quote";
  if (row.waiting) return "Waiting for a move " + (row.above ? "below" : "above") + " target";
  return "Spot " + decimal.format(quote.price) + " · " + targetDistance(row.target, quote.price);
}

function useAlerts(owner: string | null) {
  const key = keyFor(owner);
  // WebSocket messages can arrive in the same React batch. Keep a synchronous
  // snapshot so a second crossing sees the first transition before repaint.
  const [snapshot, setSnapshot] = useState<{ raw: string | null | undefined; book: AlertBook }>(() => ({
    raw: undefined,
    book: readAlerts(null, supported),
  }));
  const latest = useRef(snapshot);
  const [temporary, setTemporary] = useState(false);
  useEffect(() => {
    if (temporary) return;
    const load = () => {
      let raw: string | null;
      try {
        raw = localStorage.getItem(key);
      } catch {
        setTemporary(true);
        raw = null;
      }
      if (latest.current.raw !== raw) {
        latest.current = { raw, book: readAlerts(raw, supported) };
        setSnapshot(latest.current);
      }
    };
    let mounted = true;
    queueMicrotask(() => {
      if (mounted) load();
    });
    const sync = (e: StorageEvent) => {
      if (e.key === key || e.key === null) load();
    };
    window.addEventListener("storage", sync);
    return () => {
      mounted = false;
      window.removeEventListener("storage", sync);
    };
  }, [key, temporary]);
  function save(next: AlertBook, expected = snapshot) {
    if (expected.raw === undefined || expected !== latest.current) return false;
    const serialized = JSON.stringify(next);
    if (!temporary) {
      try {
        const stored = localStorage.getItem(key);
        if (expected.raw !== stored) {
          latest.current = { raw: stored, book: readAlerts(stored, supported) };
          setSnapshot(latest.current);
          return false;
        }
        localStorage.setItem(key, serialized);
      } catch {
        setTemporary(true);
      }
    }
    latest.current = { raw: serialized, book: next };
    setSnapshot(latest.current);
    return true;
  }
  function checkPrices(observed: Parameters<typeof evaluate>[1]) {
    const prior = latest.current;
    const { next, hits } = evaluate(prior.book, observed, Date.now());
    if (next !== prior.book && save(next, prior)) return hits;
    return [];
  }
  return { book: snapshot.book, ready: snapshot.raw !== undefined, temporary, save, checkPrices };
}

type EditorProps = Pick<Props, "owner" | "symbol" | "status" | "now" | "onClose" | "select"> &
  ReturnType<typeof useAlerts> & { quotes: Map<string, Ticker>; notice: string };

function Editor({
  owner,
  symbol,
  status,
  now,
  onClose,
  select,
  book,
  ready,
  temporary,
  save,
  quotes,
  notice,
}: EditorProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [asset, setAsset] = useState(symbol);
  const [above, setAbove] = useState(true);
  const [text, setText] = useState("");
  const [background, setBackground] = useState(false);
  const push = useBackground(background ? owner : null);
  const [history, setHistory] = useState(false);
  const [error, setError] = useState("");
  const quote = quotes.get(asset);
  const current = fresh(quote, now) ? quote.price : null;
  const pending = current === null && !background;
  const target = parseTarget(text);
  const waiting =
    current !== null && target !== null && reached({ symbol: asset, above, target }, current);
  const rows = history ? book.history : book.active;

  useEffect(() => {
    const el = ref.current!;
    const old = document.body.style.overflow;
    el.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      el.close();
      document.body.style.overflow = old;
    };
  }, []);

  function commit(next: AlertBook) {
    if (!save(next)) {
      setError("Your alerts changed in another tab. Try again.");
      return false;
    }
    setError("");
    return true;
  }
  function create(rule: Rule) {
    const q = quotes.get(rule.symbol);
    if (book.active.length >= maxActive)
      return setError("Remove an active alert before adding another.");
    const next = arm(book, rule, fresh(q, now) ? q : undefined, now);
    if (next === book) return setError("This alert is already active.");
    if (commit(next)) {
      setHistory(false);
      setText("");
      setAsset(rule.symbol);
      setAbove(rule.above);
    }
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!target) return setError("Enter a positive USDT price with up to 18 decimal places.");
    if (background) {
      if (current === null) return setError("Wait for a fresh quote.");
      setError("");
      if (await push.add({ symbol: asset, target, above }, waiting)) setText("");
      return;
    }
    create({ symbol: asset, target, above });
  }
  return (
    <dialog
      ref={ref}
      className={"popup " + s.dialog}
      aria-labelledby="price-alert-title"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <div className="popup-content">
        <div className="popup-heading">
          <h2 id="price-alert-title" className={s.title}>
            <Bell size={18} />
            Price alerts
          </h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close price alerts"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        {owner && (
          <div className={s.modes} role="group" aria-label="Alert delivery">
            <button
              disabled={push.busy}
              aria-pressed={!background}
              onClick={() => {
                setBackground(false);
                setError("");
              }}
            >
              In-app
            </button>
            <button
              disabled={push.busy}
              aria-pressed={background}
              onClick={() => {
                setBackground(true);
                setError("");
              }}
            >
              Background
            </button>
          </div>
        )}
        {background && (
          <p className={s.explain}>
            Receive a notification on one browser, even when the tab is closed. Your browser subscription
            and targets are saved to your account.
          </p>
        )}
        <form onSubmit={submit} className={s.form}>
          <div className={s.market}>
            <label className={s.symbol}>
              <Coin symbol={asset} size={26} />
              <b>{asset}/USDT</b>
              <ChevronDown size={16} />
              <select
                aria-label="Alert market"
                value={asset}
                onChange={(e) => {
                  setAsset(e.target.value);
                  setText("");
                  setError("");
                }}
              >
                <MarketOptions />
              </select>
            </label>
            <div>
              <small>
                {venue(asset)} · {status === "delayed" ? "Last snapshot" : "Spot price"}
              </small>
              <strong>{current === null ? "Waiting for price" : decimal.format(current)}</strong>
            </div>
          </div>
          <div className={s.direction} role="group" aria-label="Price crossing">
            {[true, false].map((up) => {
              const Arrow = up ? ArrowUpRight : ArrowDownRight;
              return (
                <button
                  key={String(up)}
                  type="button"
                  aria-pressed={above === up}
                  onClick={() => {
                    setAbove(up);
                    setError("");
                  }}
                >
                  <Arrow size={16} className={up ? "positive" : "negative"} />
                  {up ? "Crosses above" : "Crosses below"}
                </button>
              );
            })}
          </div>
          <div className={s.inputRow}>
            <label className="input-search">
              <input
                inputMode="decimal"
                autoComplete="off"
                placeholder="Target price"
                aria-label="Target price in USDT"
                aria-describedby={pending ? "price-alert-pending" : undefined}
                maxLength={22}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  setError("");
                }}
              />
              <small>USDT</small>
            </label>
            <button
              className="primary"
              type="submit"
              disabled={
                !ready ||
                (background &&
                  (current === null ||
                    !push.data ||
                    push.unavailable ||
                    push.busy ||
                    push.data.device?.here === false))
              }
            >
              {background
                ? push.busy
                  ? "Saving…"
                  : push.data?.device
                    ? "Create alert"
                    : "Enable & add"
                : "Create alert"}
            </button>
          </div>
          {pending ? (
            <div id="price-alert-pending" className={s.pending} role="status">
              <Clock3 size={15} aria-hidden="true" />
              <span>
                You can save a target now. The first fresh {venue(asset)} quote sets the starting price.
                Only a later crossing triggers the alert.
              </span>
            </div>
          ) : (
            <div className={s.presets}>
              {[1, 3, 5, 10].map((pct) => (
                <button
                  type="button"
                  key={pct}
                  disabled={current === null}
                  onClick={() => {
                    if (current === null) return;
                    setText(
                      decimal
                        .format(Number((current * (1 + (above ? pct : -pct) / 100)).toPrecision(10)))
                        .replaceAll(",", ""),
                    );
                    setError("");
                  }}
                >
                  {above ? "+" : "−"}
                  {pct}%
                </button>
              ))}
              <small>from spot</small>
            </div>
          )}
          {current !== null && target !== null && !waiting && (
            <small className={s.hint} role="status">
              {targetDistance(target, current)}
            </small>
          )}
          {waiting && (
            <small className={s.hint} role="status">
              Price must first move {above ? "below" : "above"} your target to trigger a new crossing.
            </small>
          )}
        </form>
        {error && (
          <div className={s.error} role="alert">
            {error}
          </div>
        )}
        {background ? (
          <>
            {push.message && (
              <div role="alert" className={s.error}>
                {push.message}
              </div>
            )}
            <BackgroundList
              state={push}
              view={(market) => {
                onClose();
                select(market);
              }}
            />
          </>
        ) : (
          <>
            <div className={s.historyHeading}>
              <div className="tabs" role="group" aria-label="Saved price alerts">
                <button
                  aria-pressed={!history}
                  onClick={() => {
                    setHistory(false);
                    setError("");
                  }}
                >
                  Active ({book.active.length})
                </button>
                <button
                  aria-pressed={history}
                  onClick={() => {
                    setHistory(true);
                    setError("");
                  }}
                >
                  History ({book.history.length})
                </button>
              </div>
            </div>
            <div role="status" className={s.notice}>
              {notice}
            </div>
            {!rows.length ? (
              <p className={s.empty}>
                {!ready
                  ? "Loading alerts…"
                  : history
                    ? "No triggered alerts yet."
                    : "No active price alerts."}
              </p>
            ) : (
              <ul className={s.list}>
                {rows.map((row) => {
                  const q = quotes.get(row.symbol);
                  const amount = decimal.format(row.target);
                  const hit = "time" in row;
                  const timestamp = hit ? stamp.format(row.time) + " UTC" : "";
                  const active = hit && book.active.some((a) => ruleId(a) === ruleId(row));
                  return (
                    <li key={ruleId(row) + (hit ? "-" + row.time : "")} className={s.row}>
                      <button
                        className={s.view}
                        aria-label={"View " + row.symbol + " market"}
                        onClick={() => {
                          onClose();
                          select(row.symbol);
                        }}
                      >
                        <Coin symbol={row.symbol} size={24} />
                        <span>
                          <strong>{row.symbol}</strong>{" "}
                          <span className={row.above ? "positive" : "negative"}>
                            {row.above ? "≥" : "≤"}
                          </span>{" "}
                          {amount} USDT
                          <small>
                            {hit
                              ? decimal.format(row.price) + " · " + timestamp
                              : activeStatus(row, q, now)}
                          </small>
                        </span>
                      </button>
                      {hit && (
                        <button
                          className="link"
                          aria-label={"Rearm " + label(row)}
                          disabled={active}
                          onClick={() => create(row)}
                        >
                          {!active && <RotateCcw size={13} />}
                          {active ? "Active" : "Rearm"}
                        </button>
                      )}
                      <button
                        className={"icon-button " + s.remove}
                        aria-label={"Delete " + label(row) + (hit ? " at " + timestamp : "")}
                        onClick={() =>
                          commit(
                            hit
                              ? { ...book, history: book.history.filter((h) => h !== row) }
                              : { ...book, active: book.active.filter((r) => r !== row) },
                          )
                        }
                      >
                        <Trash2 size={15} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className={s.foot}>
              {temporary
                ? "Storage unavailable. Alerts last for this session only."
                : "Saved in this browser."}{" "}
              Alerts check incoming trades and fresh quotes while Coinframe is open. Feed gaps can miss
              brief moves.
              {!owner && " Log in for background notifications."}
            </p>
          </>
        )}
      </div>
    </dialog>
  );
}

function observeFullscreen(sync: () => void) {
  document.addEventListener("fullscreenchange", sync);
  return () => document.removeEventListener("fullscreenchange", sync);
}
function Toast({ message, view, dismiss }: { message: string; view: () => void; dismiss: () => void }) {
  const fullscreen = useSyncExternalStore(
    observeFullscreen,
    () => document.fullscreenElement,
    () => null,
  );
  const toast = (
    <div role="status" className={s.toast}>
      <button onClick={view}>
        <BellRing size={19} />
        <span>
          <strong>Price alert</strong>
          <span>{message}</span>
        </span>
      </button>
      <button aria-label="Dismiss price alert" onClick={dismiss} className="icon-button">
        <X size={17} />
      </button>
    </div>
  );
  return fullscreen ? createPortal(toast, fullscreen) : toast;
}

export default memo(function PriceAlerts({
  owner,
  symbol,
  tickers,
  status,
  now,
  open,
  onClose,
  select,
  onCount,
}: Props) {
  const state = useAlerts(owner);
  const { book, checkPrices } = state;
  const [hits, setHits] = useState<Hit[]>([]);
  useEffect(() => {
    onCount(book.active.length);
  }, [onCount, book.active.length]);
  useEffect(() => {
    if (!hits.length) return;
    const handle = setTimeout(() => setHits([]), 10000);
    return () => clearTimeout(handle);
  }, [hits]);
  const watching = useMemo(() => new Set(book.active.map((r) => r.symbol)), [book.active]);
  const quotes = useMemo(() => {
    const map = new Map<string, Ticker>();
    if ((open || watching.size) && (status === "live" || status === "delayed")) {
      for (const q of tickers) if (open || watching.has(q.symbol)) map.set(q.symbol, q);
    }
    return map;
  }, [watching, tickers, status, open]);

  const check = useEffectEvent((observed: Parameters<typeof evaluate>[1] = quotes) => {
    const triggered = checkPrices(observed);
    if (triggered.length) setHits((old) => [...triggered, ...old].slice(0, maxActive));
  });
  useEffect(() => {
    if (!watching.size) return;
    return watchPaperPrices(watching, (q) => {
      if (q.price === null) return;
      check(new Map([[q.symbol, { symbol: q.symbol, price: q.price, asOf: q.asOf }]]));
    });
  }, [watching]);
  // Check the latest available snapshots on first use and after reconnects.
  useEffect(() => {
    if (!watching.size || !quotes.size) return;
    let current = true;
    queueMicrotask(() => {
      if (current) check();
    });
    return () => {
      current = false;
    };
  }, [quotes, watching]);

  const latest = hits[0];
  const notice = latest
    ? label(latest) +
      " USDT · " +
      decimal.format(latest.price) +
      (hits.length > 1 ? " and " + (hits.length - 1) + " more" : "")
    : "";
  if (open)
    return <Editor {...state} {...{ owner, symbol, status, now, quotes, onClose, select, notice }} />;
  return latest ? (
    <Toast
      message={notice}
      view={() => {
        setHits([]);
        select(latest.symbol);
      }}
      dismiss={() => setHits([])}
    />
  ) : null;
});
