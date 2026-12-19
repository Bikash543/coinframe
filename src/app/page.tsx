import Link from "next/link";
import RollingCoin from "@/features/RollingCoin";
import {
  ArrowRight,
  ChartCandlestick,
  ArrowUpRight,
  Radio,
  FlaskConical,
  BookOpenText,
} from "lucide-react";
import Brand from "@/features/Brand";
import { HeaderMenu, MarketStrip } from "@/features/Landing";
import { meta } from "@/lib/site";
import s from "./landing.module.css";

export const metadata = meta("");
const tools = [
  {
    title: "Market intelligence",
    icon: Radio,
    body: "Compare coins side by side, see momentum across the heatmap and set alerts for prices you care about.",
    link: "/heatmap",
    action: "View heatmap",
  },
  {
    title: "Strategy tester",
    icon: FlaskConical,
    body: "Describe your entry and exit rules in plain English. Check how they performed on historical Bitcoin or Ethereum prices.",
    link: "/strategy-tester",
    action: "Test a strategy",
  },
  {
    title: "Paper trading",
    icon: BookOpenText,
    body: "Practise with 10,000 virtual USDT, set stop losses and profit targets, then review closed trades in your journal.",
    link: "/paper-trading",
    action: "Open simulator",
  },
];
export default function Home() {
  return (
    <div className={s.landing}>
      <header className={s.top}>
        <div className={s.wrap}>
          <Brand />
          <nav aria-label="Main navigation">
            <Link href="/overview">Markets</Link>
            <a href="#features">Features</a>
            <Link href="/news">News</Link>
          </nav>
          <div className={s.sign}>
            <Link href="/login">Log in</Link>
            <Link className={s.action} href="/signup">
              Get started <ArrowRight size={16} />
            </Link>
            <HeaderMenu />
          </div>
        </div>
      </header>
      <main>
        <section className={s.hero} aria-labelledby="intro-heading">
          <div className={s.wrap}>
            <div className={s.copy}>
              <div className={s.eyebrow}>
                <i /> Crypto market intelligence
              </div>
              <h1 id="intro-heading">
                Read the market.
                <br />
                <span>Test your ideas.</span>
              </h1>
              <p>
                Coinframe brings live charts, strategy testing and paper trading together. Follow 500
                crypto markets and practise with virtual funds.
              </p>
              <div className={s.ctas}>
                <Link className={s.action} href="/signup">
                  Get started <ArrowRight size={19} />
                </Link>
                <Link className={s.secondary} href="/overview">
                  <ChartCandlestick size={19} />
                  Explore markets
                </Link>
              </div>
            </div>
            <RollingCoin />
          </div>
        </section>
        <MarketStrip />
        <section id="features" className={s.features} aria-labelledby="features-heading">
          <div className={s.wrap}>
            <div className={s.eyebrow}>The Coinframe toolkit</div>
            <h2 id="features-heading">From first chart to first practice trade.</h2>
            <div className={s.tools}>
              {tools.map(({ title, icon: Icon, body, link, action }) => (
                <article key={link}>
                  <Icon size={27} strokeWidth={1.7} />
                  <h3>{title}</h3>
                  <p>{body}</p>
                  <Link href={link}>
                    {action}
                    <ArrowUpRight size={16} />
                  </Link>
                </article>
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
          <Link href="/signup">
            Get started <ArrowRight size={15} />
          </Link>
        </div>
      </footer>
    </div>
  );
}
