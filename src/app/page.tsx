import Link from "next/link";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import RollingCoin from "@/features/RollingCoin";
import Brand from "@/features/Brand";
import ThemeSwitch from "@/features/ThemeSwitch";
import { HeaderMenu, MarketStrip } from "@/features/Landing";
import { meta } from "@/lib/site";
import s from "./landing.module.css";

export const metadata = meta("");

const tools = [
  ["/heatmap", "Market heatmap", "See which coins gained or lost ground over the last 24 hours."],
  [
    "/compare",
    "Compare markets",
    "Compare returns and peak-to-trough losses for up to four coins over 24 hours to 90 days.",
  ],
  ["/watchlist", "Watchlist", "Follow your saved coins and see their 24-hour moves side by side."],
  ["/signal", "Signal", "Check whether price trends and open interest agree across three timeframes."],
  [
    "/strategy-tester",
    "Strategy tester",
    "Write your rules in plain English and test them against historical prices.",
  ],
  ["/paper-trading", "Paper trading", "Place simulated orders with stop losses and profit targets."],
  ["/journal", "Trade journal", "Review closed positions and see how fees affected your results."],
];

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
            <a href="#features">Trading tools</a>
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
              <h1 id="intro-heading">
                Trade crypto with
                <br />
                <span>virtual funds.</span>
              </h1>
              <p>
                Follow 500 live markets and practice trading with a virtual balance you choose. No deposit required.
              </p>
              <div className={s.ctas}>
                <Link className={s.action} href="/signup">
                  Get started <ArrowRight size={18} />
                </Link>
                <Link className={s.secondary} href="/overview">
                  Explore markets <ArrowUpRight size={17} />
                </Link>
              </div>
            </div>
            <RollingCoin />
          </div>
        </section>
        <MarketStrip />
        <section id="features" className={s.features} aria-labelledby="features-heading">
          <div className={s.wrap}>
            <div>
              <h2 id="features-heading">Trading tools</h2>
              <p>
                Explore market data without an account. Sign in free to test a strategy, practise trading
                and keep a journal.
              </p>
              <Link className={s.action} href="/signup">
                Create account <ArrowRight size={16} />
              </Link>
            </div>
            <div className={s.tools}>
              {tools.map(([link, title, body]) => (
                <Link key={link} href={link}>
                  <div>
                    <h3>{title}</h3>
                    <p>{body}</p>
                  </div>
                  <ArrowUpRight size={19} />
                </Link>
              ))}
            </div>
          </div>
        </section>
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
