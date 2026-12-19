"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import Brand from "./Brand";
import { AccountPanel, useWatchlist } from "./WatchAccount";
import s from "./authPage.module.css";

function MarketArt() {
  // A decorative illustration, intentionally without a price scale or instrument labels.
  const bars = [
    [58, 234, 36],
    [104, 202, 54],
    [150, 185, 27],
    [196, 202, 59],
    [242, 155, 44],
    [288, 119, 57],
    [334, 145, 53],
    [380, 96, 52],
    [426, 63, 43],
  ];
  return (
    <svg className={s.art} viewBox="0 0 500 320" aria-hidden="true">
      <defs>
        <pattern id="lattice" width="46" height="26" patternUnits="userSpaceOnUse">
          <path
            d="M0 0L46 26 M46 0L0 26"
            fill="none"
            stroke="#427ac1"
            strokeOpacity=".29"
            strokeWidth=".8"
          />
        </pattern>
        <radialGradient id="fade">
          <stop offset=".42" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </radialGradient>
        <mask id="lights">
          <ellipse cx="250" cy="188" rx="275" ry="135" fill="url(#fade)" />
        </mask>
        <linearGradient id="face" x2=".8" y2="1">
          <stop stopColor="#75daff" />
          <stop offset=".44" stopColor="#3d93ff" />
          <stop offset="1" stopColor="#185de8" />
        </linearGradient>
        <linearGradient id="side" x2=".2" y2="1">
          <stop stopColor="#3f88ff" />
          <stop offset="1" stopColor="#133fbe" />
        </linearGradient>
        <linearGradient id="wick" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#8adfff" />
          <stop offset=".72" stopColor="#327fff" />
          <stop offset="1" stopColor="#327fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="500" height="320" fill="url(#lattice)" mask="url(#lights)" />
      {[106, 206, 254].map((y) => (
        <path
          key={y}
          d={"M26 " + y + "H473"}
          stroke="#4984c2"
          strokeWidth="1"
          opacity=".34"
          strokeDasharray="2 5"
        />
      ))}
      {bars.map(([x, y, h], i) => (
        <g key={x} transform={"translate(" + x + " " + y + ")"} opacity={i === 3 || i === 6 ? 0.56 : 1}>
          <rect x="-1.5" y="-31" width="3" height={h + 84} rx="1.5" fill="url(#wick)" />
          <path d={"M-14 0L0 8V" + (h + 8) + "L-14 " + h + "Z"} fill="url(#face)" />
          <path d={"M14 0L0 8V" + (h + 8) + "L14 " + h + "Z"} fill="url(#side)" />
          <path d="M-14 0L0 -8L14 0L0 8Z" fill="#a4eaff" stroke="#cef4ff" strokeWidth=".7" />
        </g>
      ))}
      <path
        d="M18 249C74 233 104 185 156 185S224 218 279 163S343 146 386 110Q416 84 451 84"
        fill="none"
        stroke="#78cfff"
        strokeWidth="1.5"
        strokeOpacity=".9"
      />
      <circle cx="451" cy="84" r="10" fill="#4fbaff" opacity=".21" />
      <circle cx="451" cy="84" r="4" fill="#b2ebff" />
    </svg>
  );
}

export default function AuthPage({ mode }: { mode: "login" | "signup" }) {
  const { account } = useWatchlist();
  const router = useRouter();
  const authenticated = account.ready && !!account.userId;
  const signup = mode === "signup";
  useEffect(() => {
    if (authenticated) router.replace("/overview");
  }, [authenticated, router]);
  return (
    <main className={s.page}>
      <div className={s.shell}>
        <header className={s.header}>
          <Brand />
          <Link href="/" className={s.back}>
            <ArrowLeft size={15} aria-hidden="true" />
            Back to home
          </Link>
        </header>
        <div className={s.body}>
          <section className={s.form} aria-labelledby="account-heading">
            <h1 id="account-heading">{account.pendingAgreement ? "One last step" : signup ? "Create your account" : "Welcome back"}</h1>
            <p>{account.pendingAgreement ? "Review the disclosure to open your workspace." : signup ? "Join Coinframe for free." : "Log in to your Coinframe workspace."}</p>
            {authenticated ? (
              <p role="status">Opening your workspace…</p>
            ) : (
              <>
                <AccountPanel account={account} initialMode={mode} standalone />
                <Link className={s.privacy} href="/privacy">Privacy policy</Link>
                {!account.pendingAgreement && <div className={s.switchMode}>
                  {signup ? "Already have an account?" : "New to Coinframe?"}{" "}
                  <Link href={signup ? "/login" : "/signup"}>
                    {signup ? "Log in" : "Create an account"}
                  </Link>
                </div>}
              </>
            )}
          </section>
          <aside className={s.story}>
            <h2>
              Study the market.
              <br />
              <span>Test your ideas.</span>
            </h2>
            <p>
              Track 500 crypto markets, backtest your strategies and practise trading with virtual funds.
            </p>
            <MarketArt />
          </aside>
        </div>
      </div>
    </main>
  );
}
