"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { CloudCheck, CloudOff, LoaderCircle } from "lucide-react";
import { accountToken, database } from "./WatchAccount";
import { leaderboardEnabled } from "./rankings";
import { parseAccount, startingCash, type Account } from "./engine";
import { paperStore } from "./paperSync";
import s from "./paperCloud.module.css";

function connect(owner: string) {
  return paperStore(owner, {
    parse: parseAccount,
    storage: () => window.localStorage,
    async membership(base, nickname, signal) {
      if (!leaderboardEnabled) throw Error("Leaderboard unavailable");
      const token = await accountToken(owner);
      const db = await database();
      const action =
        nickname === null
          ? db.rpc("leave_paper_leaderboard", { p_base: base })
          : db.rpc("join_paper_leaderboard", { p_nickname: nickname, p_base: base });
      const { data, error } = await action
        .setHeader("Authorization", "Bearer " + token)
        .abortSignal(AbortSignal.any([signal, AbortSignal.timeout(12000)]));
      if (error) throw error;
      return data;
    },
    async sync(base, account, signal) {
      const db = await database();
      if (signal.aborted) throw signal.reason;
      const { data, error } = await db
        .rpc("sync_paper_account", {
          p_owner: owner,
          p_base: base,
          p_account: account,
        })
        .abortSignal(AbortSignal.any([signal, AbortSignal.timeout(10000)]));
      if (error) throw error;
      return data;
    },
  });
}

export function usePaperAccount(owner: string, visible: boolean) {
  const [wallet] = useState(() => connect(owner));
  const view = useSyncExternalStore(wallet.subscribe, wallet.snapshot, wallet.snapshot);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const stop = wallet.start();
    function storage(event: StorageEvent) {
      if (event.key === null || event.key === wallet.key) wallet.storageChanged();
    }
    function online() {
      wallet.refresh(true);
    }
    function focus() {
      if (!document.hidden) wallet.refresh();
    }
    window.addEventListener("storage", storage);
    window.addEventListener("online", online);
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    return () => {
      stop();
      window.removeEventListener("storage", storage);
      window.removeEventListener("online", online);
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
    };
  }, [wallet]);
  useEffect(() => {
    if (visible) wallet.refresh();
    const timer = setInterval(() => {
      const { account } = wallet.snapshot();
      const hasOrders = Boolean(account?.positions.length || account?.pending.length);
      wallet.tick(!document.hidden && (visible || hasOrders));
      if (visible || hasOrders) setNow(Date.now());
    }, 2000);
    const ready = setTimeout(() => setNow(Date.now()), 0);
    return () => {
      clearTimeout(ready);
      clearInterval(timer);
    };
  }, [wallet, visible]);
  const store = useCallback((next: Account) => wallet.save(view.account, next), [wallet, view.account]);
  return {
    wallet,
    view,
    now,
    account: view.status === "loading" ? undefined : view.account,
    store,
  };
}

function summary(a: Account) {
  return (
    a.balance.toLocaleString("en-US", { maximumFractionDigits: 2 }) +
    " USDT · started with " +
    (a.startingBalance ?? startingCash).toLocaleString("en-US") +
    " · " +
    a.positions.length +
    " open · " +
    a.pending.length +
    " pending · " +
    a.history.length +
    " closed"
  );
}
function download(account: Account, source: string) {
  const href = URL.createObjectURL(
    new Blob([JSON.stringify(account, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = href;
  a.download = "coinframe-paper-" + source + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 5000);
}

type Wallet = ReturnType<typeof connect>;
export function PaperCloud({ wallet, view }: { wallet: Wallet; view: ReturnType<Wallet["snapshot"]> }) {
  const { status, account, privateMode, conflict } = view;
  if (conflict && account) {
    const ranked = !!(account.rankedRun || conflict.account.rankedRun);
    return (
      <section className={"panel " + s.conflict} role="alert">
        <h3>Two copies of your demo account</h3>
        <p>
          {ranked
            ? "A leaderboard wallet changed on another device. Download your local copy before resuming with the cloud balance."
            : "Another device saved changes. Orders are paused until you choose which trades and journal notes to keep. Download both copies before replacing one."}
        </p>
        <div className={s.options}>
          {(["local", "cloud"] as const).map((choice) => {
            const copy = choice === "local" ? account : conflict.account;
            const name = choice === "local" ? "this device" : "the cloud";
            return (
              <div key={choice}>
                <strong>{choice === "local" ? "This device" : "Cloud copy"}</strong>
                <span>{summary(copy)}</span>
                <div className={s.actions}>
                  <button
                    type="button"
                    className="control"
                    onClick={() => download(copy, choice)}
                    aria-label={"Download copy from " + name}
                  >
                    Download
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={ranked && choice === "local"}
                    onClick={() => {
                      if (
                        window.confirm(
                          "Keep the copy from " +
                            name +
                            " and replace the other copy, including journal notes?",
                        )
                      )
                        wallet.resolve(conflict, choice);
                    }}
                  >
                    Keep {choice === "local" ? "this device’s copy" : "cloud copy"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  }
  if (view.membershipPending) {
    const offline = status === "offline";
    const Icon = offline ? CloudOff : LoaderCircle;
    return (
      <div role="status" className={s.sync}>
        <Icon size={15} aria-hidden />
        <span>
          {offline ? "Couldn’t confirm your leaderboard membership." : "Checking your leaderboard membership…"}{" "}
          Trading and journal edits are paused until your account syncs.
        </span>
        {offline && (
          <button type="button" className="link" onClick={() => wallet.refresh(true)}>
            Retry
          </button>
        )}
      </div>
    );
  }
  if (status === "offline") {
    return (
      <div role="status" className={s.sync}>
        <CloudOff size={15} />
        <span>
          {privateMode
            ? "Cloud and browser storage unavailable. Leave this tab open to keep changes."
            : "Cloud sync paused. Trades and notes are saved on this device and will retry automatically."}
        </span>
        <button type="button" className="link" onClick={() => wallet.refresh(true)}>
          Retry
        </button>
      </div>
    );
  }
  return (
    <div role="status" className={s.sync}>
      {status === "saved" ? <CloudCheck size={15} /> : <LoaderCircle size={15} />}
      <span>
        {status === "saved" ? "Trades and journal synced" : "Syncing trades and journal…"}
        {privateMode ? " · No offline storage" : ""}
      </span>
    </div>
  );
}
