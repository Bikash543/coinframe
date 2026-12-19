"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BellRing, Trash2 } from "lucide-react";
import { SYMBOLS, venue } from "@/lib/market";
import { database } from "./WatchAccount";
import { ruleId, type Rule } from "./priceAlertRules";
import s from "./priceAlerts.module.css";

type RecordRow = Rule & {
  id: string;
  slot: number;
  price: number | null;
  delivered: boolean | null;
  waiting: boolean;
  observed: string;
};
type Device = { endpoint: string; key: string; here: boolean };
type Snapshot = { applicationKey: string; device: Device | null; rows: RecordRow[] };
const format = new Intl.NumberFormat("en-US", { maximumFractionDigits: 18 });
const supported = () =>
  window.isSecureContext &&
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

async function existing() {
  if (!supported()) return;
  return (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();
}

async function snapshot(owner: string): Promise<Snapshot> {
  const db = await database();
  const [key, device, rules] = await Promise.all([
    db.from("push_identity").select("application_key").single(),
    db.from("push_devices").select("endpoint,p256dh").eq("user_id", owner).maybeSingle(),
    db
      .from("push_rules")
      .select("id,slot,symbol,above,target,price,observed,waiting,delivered")
      .eq("user_id", owner)
      .order("observed", { ascending: false }),
  ]);
  if (key.error || rules.error || device.error || !key.data?.application_key) throw Error();
  const endpoint = device.data?.endpoint;
  const local = endpoint ? await existing().catch(() => null) : null;
  return {
    applicationKey: key.data.application_key,
    device: endpoint
      ? { endpoint, key: device.data?.p256dh, here: local?.endpoint === endpoint }
      : null,
    rows: rules.data as RecordRow[],
  };
}

async function register(owner: string, publicKey: string) {
  if (!supported())
    throw Error(
      "Use a supported browser over HTTPS. On iPhone, install Coinframe on your Home Screen first.",
    );
  const permission = await Notification.requestPermission();
  if (permission !== "granted")
    throw Error("Allow notifications in browser settings, or choose in-app alerts.");
  await navigator.serviceWorker.register("/coinframe-push.js", { scope: "/", updateViaCache: "none" });
  const reg = await navigator.serviceWorker.ready;
  const old = await reg.pushManager.getSubscription();
  if (old) await old.unsubscribe();
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: publicKey,
  });
  try {
    const keys = sub.toJSON().keys;
    if (!keys?.p256dh || !keys.auth) throw Error();
    const db = await database();
    const { error } = await db.from("push_devices").insert({
      user_id: owner,
      endpoint: sub.endpoint,
      p256dh: keys.p256dh,
      auth_key: keys.auth,
    });
    if (error) throw Error();
  } catch {
    await sub.unsubscribe().catch(() => false);
    throw Error("Couldn’t connect this browser. Refresh the alert list and try again.");
  }
}

export function useBackground(owner: string | null) {
  const [data, setData] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const revision = useRef(0);
  const active = useRef(false);
  const refresh = useCallback(async () => {
    if (!owner || active.current) return;
    const call = ++revision.current;
    try {
      const record = await snapshot(owner);
      if (call === revision.current) {
        setData(record);
        setUnavailable(false);
      }
    } catch {
      if (call === revision.current) setUnavailable(true);
    }
  }, [owner]);

  useEffect(() => {
    if (!owner) return;
    const sync = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const start = setTimeout(sync, 0);
    const id = setInterval(sync, 120000);
    window.addEventListener("online", sync);
    document.addEventListener("visibilitychange", sync);
    navigator.serviceWorker?.addEventListener("message", sync);
    return () => {
      clearTimeout(start);
      clearInterval(id);
      window.removeEventListener("online", sync);
      document.removeEventListener("visibilitychange", sync);
      navigator.serviceWorker?.removeEventListener("message", sync);
    };
  }, [owner, refresh]);

  async function change(operation: () => Promise<void>) {
    if (!owner || active.current) return false;
    revision.current++;
    active.current = true;
    setBusy(true);
    setMessage("");
    try {
      await operation();
      return true;
    } catch (error) {
      setMessage(
        error instanceof Error && error.name === "Error" && error.message
          ? error.message
          : "Couldn’t save the change. Check your connection and browser permissions.",
      );
      return false;
    } finally {
      active.current = false;
      await refresh();
      setBusy(false);
    }
  }
  function add(rule: Rule, waiting: boolean) {
    if (!owner || !data || unavailable) return false;
    return change(async () => {
      if (data.device && !data.device.here)
        throw Error("Another browser is connected. Disconnect it before switching.");
      if (data.rows.some((r) => r.price === null && ruleId(r) === ruleId(rule)))
        throw Error("Background alert already active.");
      const slot = Array.from({ length: 10 }, (_, i) => i + 1).find(
        (n) => !data.rows.some((r) => r.slot === n),
      );
      if (!slot) throw Error("Remove a background alert before adding another.");
      if (!data.device) await register(owner, data.applicationKey);
      const db = await database();
      const { error } = await db.from("push_rules").insert({
        user_id: owner,
        slot,
        ...rule,
        waiting,
        venue: venue(rule.symbol),
      });
      if (error) throw Error("Couldn’t add this alert. Check the refreshed list.");
    });
  }
  function remove(id: string) {
    if (!owner) return;
    void change(async () => {
      const db = await database();
      const { error } = await db.from("push_rules").delete().eq("user_id", owner).eq("id", id);
      if (error) throw Error();
    });
  }
  function disconnect() {
    if (
      !owner ||
      !data?.device ||
      !window.confirm(
        "Disconnect this account’s notification browser and delete all background alerts?",
      )
    )
      return;
    const { endpoint, key } = data.device;
    void change(async () => {
      const db = await database();
      const { error } = await db.from("push_devices").delete().eq("user_id", owner).eq("p256dh", key);
      if (error) throw Error();
      const local = await existing().catch(() => null);
      if (local?.endpoint === endpoint) await local.unsubscribe();
    });
  }
  return { data, busy, message, unavailable, add, remove, disconnect, refresh };
}

export function BackgroundList({
  state,
  view,
}: {
  state: ReturnType<typeof useBackground>;
  view: (symbol: string) => void;
}) {
  const { data, busy, unavailable } = state;
  return (
    <>
      {unavailable && (
        <div role="alert" className={s.error}>
          Background alerts unavailable.{" "}
          <button type="button" className="link" onClick={() => void state.refresh()}>
            Retry
          </button>
        </div>
      )}
      {data?.device && (
        <div className={s.device}>
          <span>{data.device.here ? "Connected on this browser" : "Connected on another browser"}</span>
          <button className="link" disabled={busy} onClick={state.disconnect}>
            Disconnect
          </button>
        </div>
      )}
      {data?.rows.length ? (
        <ul className={s.list}>
          {data.rows.map((row) => (
            <li className={s.row} key={row.id}>
              <button
                className={s.view}
                disabled={!SYMBOLS.includes(row.symbol)}
                onClick={() => view(row.symbol)}
              >
                <BellRing size={16} />
                <span>
                  <strong>{row.symbol}</strong> {row.above ? "≥" : "≤"} {format.format(row.target)} USDT
                  <small>
                    {row.price === null
                      ? row.waiting
                        ? "Waiting for a new crossing"
                        : "Monitoring"
                      : format.format(row.price) +
                        " · " +
                        new Date(row.observed).toLocaleString() +
                        " · " +
                        (row.delivered === null
                          ? "Queued"
                          : row.delivered
                            ? "Sent"
                            : "Delivery failed")}
                  </small>
                </span>
              </button>
              <button
                aria-label={"Remove " + row.symbol + " background alert"}
                className={"icon-button " + s.remove}
                disabled={busy}
                onClick={() => state.remove(row.id)}
              >
                <Trash2 size={15} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        !unavailable && (
          <p className={s.empty}>{data ? "No background alerts." : "Checking notifications…"}</p>
        )
      )}
      <p className={s.foot}>
        Up to 10 alerts including past triggers. Checks run every two minutes when data is available.
        Brief crossings can be missed and delivery can be delayed.
      </p>
    </>
  );
}
