"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "./IntentLink";
import { LockKeyhole, RefreshCw, Trophy } from "lucide-react";
import { rankedCash, type Account } from "./engine";
import { accountToken, database } from "./WatchAccount";
import { parseBoard, validNickname, type Board } from "./rankings";
import { LoadingPulse } from "./Loading";
import s from "./leaderboard.module.css";

const format = new Intl.NumberFormat("en-US", {
  signDisplay: "exceptZero",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
function Score({ value }: { value: number }) {
  return <b className={value > 0 ? "positive" : value < 0 ? "negative" : ""}>{format.format(value)}</b>;
}

type Props = {
  owner: string;
  account: Account;
  ready: boolean;
  refreshAccount: () => void;
  change: (nickname: string | null) => Promise<void>;
};

export default function Leaderboard(props: Props) {
  // A different run must never inherit a pending leave confirmation or old rankings.
  return <Rankings key={props.account.rankedRun ?? "practice"} {...props} />;
}

function Rankings({ owner, account, ready, refreshAccount, change }: Props) {
  const [board, setBoard] = useState<Board>();
  const [nickname, setNickname] = useState("");
  const [leaving, setLeaving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState(false);
  const [version, setVersion] = useState(0);
  const changing = useRef(false);
  const mismatch = !!board && !!board.me !== !!account.rankedRun;
  const blocked = !!(account.positions.length || account.pending.length);
  const locked = !ready || loading || saving || mismatch || readError;
  function refresh() {
    refreshAccount();
    setVersion((n) => n + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    let busy = false;
    async function load() {
      if (busy || changing.current || document.hidden || controller.signal.aborted) return;
      busy = true;
      setLoading(true);
      try {
        const token = await accountToken(owner);
        const db = await database();
        const { data, error } = await db
          .rpc("paper_leaderboard")
          .setHeader("Authorization", "Bearer " + token)
          .abortSignal(AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]));
        if (controller.signal.aborted) return;
        const result = parseBoard(data);
        if (error || !result) throw Error();
        setBoard(result);
        setReadError(false);
      } catch {
        if (!controller.signal.aborted) setReadError(true);
      } finally {
        busy = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    const timer = window.setTimeout(load, 0);
    const poll = window.setInterval(load, 60000);
    document.addEventListener("visibilitychange", load);
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearInterval(poll);
      document.removeEventListener("visibilitychange", load);
    };
  }, [owner, version]);

  async function changeMembership(event: FormEvent) {
    event.preventDefault();
    if (
      !board ||
      changing.current ||
      locked ||
      (board.me ? !leaving : blocked || !validNickname(nickname))
    )
      return;
    changing.current = true;
    setSaving(true);
    setError("");
    try {
      await change(board.me ? null : nickname);
      setBoard(undefined);
      setNickname("");
      refresh();
    } catch (reason) {
      if (reason && typeof reason === "object" && "code" in reason && reason.code === "23505") {
        setError("This nickname is already in use. Choose another.");
      } else {
        setError(
          reason instanceof Error
            ? reason.message
            : "Couldn’t verify the change. Check your membership.",
        );
        refresh();
      }
    } finally {
      changing.current = false;
      setSaving(false);
      setLeaving(false);
    }
  }

  return (
    <section className={"panel " + s.panel} aria-label="Paper trader rankings">
      <div className={s.header + (board && loading ? " fetch-progress" : "")}>
        <Trophy size={20} aria-hidden />
        <h2>Net P&amp;L · USDT</h2>
        <span role="status" aria-atomic="true" data-stale={!!board && readError && !loading}>
          {board &&
            (loading
              ? "Refreshing…"
              : readError
                ? "Refresh failed · Prior results"
                : board.total + (board.total === 1 ? " participant" : " participants"))}
        </span>
        <button
          type="button"
          className="icon-button"
          onClick={() => {
            setError("");
            setLeaving(false);
            refresh();
          }}
          disabled={loading || saving}
          aria-label="Refresh rankings"
        >
          <RefreshCw size={16} />
        </button>
      </div>
      {error && (
        <p role="alert" className={s.error}>
          {error}
        </p>
      )}
      {!board && readError && !loading ? (
        <p className={s.error} role="alert">
          Rankings are unavailable. Refresh to try again.
        </p>
      ) : mismatch ? (
        <p className={s.empty} role="status">
          Your account and rankings are out of sync. Refresh rankings to check your membership.
        </p>
      ) : !ready && !saving ? (
        <p className={s.empty} role="status">
          Sync your demo account before joining or leaving.
        </p>
      ) : null}
      {!board && (loading || !readError) && !error && (
        <div className={s.loading}>
          <LoadingPulse label="Loading standings…" />
        </div>
      )}
      {board && (
        <>
          {!mismatch && (
            <form onSubmit={changeMembership} className={s.join}>
              {board.me ? (
                <>
                  <div>
                    <h3>
                      #{board.me.rank} · {board.me.nickname}
                    </h3>
                    <p>
                      <Score value={board.me.pnl} /> USDT · {board.me.trades} closed
                    </p>
                    <p className={s.lock}>
                      <LockKeyhole size={14} aria-hidden /> Starting balance locked at {rankedCash} USDT
                    </p>
                  </div>
                  {leaving ? (
                    <div className={s.confirm}>
                      <h3>Leave and reset your rank?</h3>
                      <p>
                        You’ll lose your rank and score. We’ll clear open positions and pending orders,
                        restore your previous demo balance and keep your trade history and journal.
                        Rejoining starts a new run at {rankedCash} USDT.
                      </p>
                      <div className={s.actions}>
                        <button
                          className="control"
                          type="button"
                          onClick={() => setLeaving(false)}
                          disabled={saving}
                        >
                          Cancel
                        </button>
                        <button className="primary" disabled={locked}>
                          {saving ? "Leaving…" : "Confirm leave"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      className="control"
                      type="button"
                      disabled={locked}
                      onClick={(event) => {
                        event.preventDefault();
                        setLeaving(true);
                      }}
                    >
                      Leave leaderboard
                    </button>
                  )}
                </>
              ) : (
                <>
                  <div>
                    <h3>Start with {rankedCash} virtual USDT</h3>
                    <p>
                      Your starting balance is locked while ranked. We’ll save your current demo balance
                      and restore it when you leave.
                    </p>
                    <p>
                      Other signed-in traders will see your nickname, rank, trade count and net P&amp;L.
                      Your email and journal stay private.
                    </p>
                  </div>
                  <div>
                    {blocked && (
                      <p role="status" className={s.blocked}>
                        Close open positions and cancel pending orders in{" "}
                        <Link className="link" href="/paper-trading">
                          Paper trading
                        </Link>{" "}
                        before joining.
                      </p>
                    )}
                    <div className={s.actions}>
                      <input
                        required
                        minLength={3}
                        maxLength={20}
                        pattern="[A-Za-z0-9_]{3,20}"
                        aria-label="Leaderboard nickname"
                        autoComplete="off"
                        placeholder="Choose a nickname"
                        value={nickname}
                        disabled={saving}
                        aria-describedby="nickname-help"
                        onChange={(e) => {
                          setError("");
                          setNickname(e.target.value);
                        }}
                      />
                      <button
                        className="primary"
                        disabled={locked || blocked || !validNickname(nickname)}
                      >
                        {saving ? "Joining…" : "Join leaderboard"}
                      </button>
                    </div>
                    <p id="nickname-help">3–20 letters, numbers or underscores.</p>
                  </div>
                </>
              )}
            </form>
          )}
          {board.rows.length ? (
            <table aria-busy={loading}>
              <caption>{board.total > 50 ? "Top 50 participants" : "Standings"}</caption>
              <thead>
                <tr>
                  <th scope="col">Rank</th>
                  <th scope="col">Trader</th>
                  <th scope="col" className={s.trades}>
                    Closed trades
                  </th>
                  <th scope="col">
                    Net P&amp;L <span className={s.unit}>(USDT)</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {board.rows.map((row) => (
                  <tr key={row.nickname} data-mine={row.mine}>
                    <td>
                      <span className={s.rank} data-rank={row.rank}>
                        {row.rank}
                      </span>
                    </td>
                    <th scope="row">
                      {row.nickname}
                      {row.mine && <small> You</small>}
                    </th>
                    <td className={s.trades}>{row.trades}</td>
                    <td>
                      <Score value={row.pnl} />
                      <small className={s.mobileTrades}>
                        {row.trades} {row.trades === 1 ? "closed trade" : "closed trades"}
                      </small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className={s.empty}>No participants yet. Join to appear here.</p>
          )}
        </>
      )}
      <div className={s.rules}>
        <h3>How ranking works</h3>
        <p>
          We rank you by net profit or loss in USDT on synced trades opened and closed during this run.
          Scores include trading fees and recorded funding. Equal scores share a rank.
        </p>
        <p>
          Leaving or confirming a funds change clears your rank, score, open positions and pending
          orders. Your trade history and journal stay saved. Each new run starts at {rankedCash} USDT
          with a score of zero.
        </p>
        <p>
          Results come from a browser simulator and are unverified. Standings refresh every minute while
          visible.
        </p>
      </div>
    </section>
  );
}
