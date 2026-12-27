import Link from "@/features/IntentLink";
import {
  ArrowRight,
  ArrowUpRight,
  ChartCandlestick,
  ChartColumnIncreasing,
  FlaskConical,
  Trophy,
  Radar,
} from "lucide-react";
import ScalpPreview from "@/features/ScalpPreview";
import RollingCoin from "@/features/RollingCoin";
import Brand from "@/features/Brand";
import ThemeSwitch from "@/features/ThemeSwitch";
import { HeaderMenu, MarketStrip } from "@/features/Landing";
import { rankedCash } from "@/features/engine";
import { leaderboardEnabled } from "@/features/rankings";
import { meta } from "@/lib/site";
import s from "./landing.module.css";

export const metadata = meta("");

const toolGroups = [
  {
    title: "Signal analysis",
    icon: ChartColumnIncreasing,
    links: [
      ["/signal", "Signal", "Check momentum and breakouts across three timeframes."],
      ["/scalp-radar", "Scalp radar", "Inspect five-minute setups in the top 50 by market cap."],
      ["/scalp-replay", "Scalp replay", "See how often similar setups reached the target before the stop."],
    ],
  },
  {
    title: "Market research",
    icon: ChartCandlestick,
    links: [
      ["/heatmap", "Market heatmap", "See which coins gained or lost ground over the last 24 hours."],
      ["/market-rotation", "Market rotation", "Check which markets are gaining ground on Bitcoin."],
      ["/watchlist", "Watchlist", "Track daily price changes for the coins you star."],
    ],
  },
  {
    title: "Trading practice",
    icon: FlaskConical,
    links: [
      [
        "/strategy-tester",
        "Strategy tester",
        "Test your rules on historical prices using plain English.",
      ],
      ["/paper-trading", "Paper trading", "Place simulated orders with stop losses and profit targets."],
      ["/risk-planner", "Risk planner", "See how entry, stops and fees change a simulated trade."],
    ],
  },
];

function TradingTools() {
  return (
    <section id="features" className={s.features} aria-labelledby="features-heading">
      <div className={s.wrap}>
        <div className={s.toolsHead}>
          <div>
            <h2 id="features-heading">Trading tools</h2>
            <p>
              Explore signals and markets as a guest. Sign in for strategy tests, paper trading and your
              journal.
            </p>
          </div>
          <Link className={s.action} href="/signup">
            Create account <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </div>
        <div className={s.tools}>
          {toolGroups.map(({ title, icon: Icon, links }) => (
            <div key={title}>
              <h3>
                <Icon size={18} aria-hidden="true" />
                {title}
              </h3>
              {links.map(([href, label, description]) => (
                <Link key={href} href={href}>
                  <div>
                    <strong>{label}</strong>
                    <p>{description}</p>
                  </div>
                  <ArrowUpRight size={17} aria-hidden="true" />
                </Link>
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const exampleStandings = [
  ["Atlas", 12, "+184.20"],
  ["Orbit", 18, "+96.50"],
  ["Nova", 9, "+42.75"],
] as const;

function RankingPreview() {
  return (
    <section id="leaderboard" className={s.ranking} aria-labelledby="ranking-heading">
      <div className={s.wrap}>
        <div>
          <div className={s.announcement}>
            <Trophy size={18} aria-hidden="true" />
            {leaderboardEnabled ? "Opt-in competition" : "Coming soon"}
          </div>
          <h2 id="ranking-heading">Paper trading leaderboard</h2>
          <p>
            Join with a nickname and start with {rankedCash} virtual USDT. Your rank reflects net profit
            or loss on synced, closed trades after fees and funding. Changing your starting balance ends
            your run and resets your rank.
          </p>
          <Link className={s.action} href={leaderboardEnabled ? "/leaderboard" : "/paper-trading"}>
            {leaderboardEnabled ? "View leaderboard" : "Practice paper trading"}
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </div>
        <table className={s.standings}>
          <caption>Example rankings</caption>
          <thead>
            <tr>
              <th scope="col">Rank</th>
              <th scope="col">Trader</th>
              <th scope="col">Trades</th>
              <th scope="col">Net P&amp;L (USDT)</th>
            </tr>
          </thead>
          <tbody>
            {exampleStandings.map(([name, trades, pnl], index) => (
              <tr key={name}>
                <td>
                  <span>{index + 1}</span>
                </td>
                <th scope="row">{name}</th>
                <td>{trades}</td>
                <td>{pnl}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default function Home() {
  return (
    <div className={s.landing}>
      <a className={s.skip} href="#main-content">
        Skip to content
      </a>
      <header className={s.top}>
        <div className={s.wrap}>
          <Brand />
          <nav aria-label="Main navigation">
            <Link href="/overview">Markets</Link>
            <Link href="/signal">Signal</Link>
            <Link href="/scalp-radar">Scalp radar</Link>
            <a href="#features">Trading tools</a>
            <a href="#leaderboard">Leaderboard</a>
            <Link href="/news">News</Link>
          </nav>
          <div className={s.sign}>
            <ThemeSwitch />
            <Link className={s.login} href="/login">
              Log in
            </Link>
            <Link className={s.action} href="/signup">
              Get started
            </Link>
            <HeaderMenu />
          </div>
        </div>
      </header>
      <main id="main-content">
        <section className={s.hero} aria-labelledby="intro-heading">
          <div className={s.wrap}>
            <div className={s.copy}>
              <Link href="/scalp-radar" className={s.radarLink}>
                <Radar size={16} aria-hidden /> Scalp radar <span>Top 50 by market cap</span> <ArrowRight size={14} aria-hidden />
              </Link>
              <h1 id="intro-heading">
                Trade crypto with
                <br />
                <span>virtual funds.</span>
              </h1>
              <p>
                Follow 500 spot markets, test a strategy on historical data and practice with live prices. Choose your own virtual balance.
              </p>
              <div className={s.ctas}>
                <Link className={s.action} href="/signup">
                  Get started <ArrowRight size={18} aria-hidden="true" />
                </Link>
                <Link className={s.secondary} href="/overview">
                  Explore markets <ArrowUpRight size={17} aria-hidden="true" />
                </Link>
              </div>
            </div>
            <RollingCoin />
          </div>
        </section>
        <MarketStrip />
        <ScalpPreview />
        <TradingTools />
        <RankingPreview />
      </main>
      <footer className={s.bottom}>
        <div className={s.wrap}>
          <Brand />
          <span>
            For education and simulation only. Crypto is high risk. Coinframe does not provide financial
            advice.
          </span>
          <Link href="/privacy">Privacy policy</Link>
        </div>
      </footer>
    </div>
  );
}
