"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Activity,
  ArrowLeftRight,
  Bell,
  BookOpen,
  Grid2x2,
  ChartSpline,
  PanelLeftClose,
  PanelLeftOpen,
  Ellipsis,
  Home,
  CalendarDays,
  ChevronDown,
  CircleUserRound,
  Clock3,
  FlaskConical,
  ChartCandlestick,
  Layers3,
  LayoutDashboard,
  ChartNoAxesCombined,
  Menu,
  LockKeyhole,
  Newspaper,
  Radio,
  Search,
  Settings2,
  Star,
  Waves,
  X,
} from "lucide-react";
import { motion, MotionConfig } from "motion/react";
import { navigation, sections, requiresLogin } from "@/lib/sections";
import type { Period as DerivativePeriod } from "@/lib/derivativeBias";
import { useMarket } from "@/lib/useMarket";
import { SYMBOLS, TRACKED, venue, type Ticker } from "@/lib/market";
import { clock } from "@/lib/format";
import { AccountPanel, useWatchlist } from "./WatchAccount";
import OverviewConditions from "./OverviewConditions";
import ThemeSwitch from "./ThemeSwitch";
import { Cards, MarketTable, Movers } from "./Markets";
import MarketSearch from "./MarketSearch";
import MarketPreferences from "./MarketPreferences";
import { freshQuotes, isFreshQuote } from "./marketTiles";
import Brand from "./Brand";
import PriceAlerts from "./PriceAlerts";
import { readDisplay, saveDisplay, marketFromLocation } from "./displaySettings";
import { NewsPreview, Unusual, Whales } from "./Intelligence";
import NewsAlerts from "./NewsAlerts";
import Signal, { MarketHeader } from "./Signal";
import MarketChart from "./MarketChart";
import gate from "./access.module.css";

const MarketHeatmap = dynamic(() => import("./MarketHeatmap"));
const Compare = dynamic(() => import("./Compare"));
const DerivativeOverview = dynamic(() => import("./DerivativeOverview"));
const Derivatives = dynamic(() => import("./Derivatives"));
const OrderFlow = dynamic(() => import("./OrderFlow"));

// Mount account tools only after Supabase verifies the current user.
const StrategyTester = dynamic(() => import("./StrategyTester"), { ssr: false });
const TradingWorkspace = dynamic(() => import("./Trading"), { ssr: false });

const icons = [
  LayoutDashboard,
  ChartNoAxesCombined,
  Grid2x2,
  ChartSpline,
  Star,
  FlaskConical,
  ArrowLeftRight,
  BookOpen,
  ChartCandlestick,
  Layers3,
  Waves,
  Activity,
  Newspaper,
  CalendarDays,
];
type Modal = "watch" | "compare" | "search" | "settings" | "menu" | "login" | "signup" | null;
function ModalBox({
  close,
  title,
  children,
}: {
  close: () => void;
  title: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      el.close();
      document.body.style.overflow = old;
    };
  }, []);
  return (
    <dialog
      className="popup"
      ref={dialog}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <motion.div
        initial={{ opacity: 0, y: 5 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.14 }}
        className="popup-content"
      >
        <div className="popup-heading">
          <h2>{title}</h2>
          <button aria-label="Close dialog" className="icon-button" onClick={close}>
            <X size={19} />
          </button>
        </div>
        {children}
      </motion.div>
    </dialog>
  );
}
export default function Dashboard({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const route = pathname.split("/")[1];
  const overview = route === "overview";
  const research = route === "derivatives" || route === "order-flow";
  // These views live in this shared layout, outside the page element that Next.js scrolls.
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [route]);
  const [symbol, setSymbol] = useState("BTC");
  const activity = route === "whale-tracker" || route === "unusual-activity";
  const [interval, setIntervalMinutes] = useState(60);
  const [derivativePeriod, setDerivativePeriod] = useState<DerivativePeriod>(60);
  const [signalMinutes, setSignalMinutes] = useState<5 | 15 | 60>(5);
  const [modal, setModal] = useState<Modal>(null);
  const [compared, setCompared] = useState(["BTC", "ETH", "SOL"]);
  const [alertCount, setAlertCount] = useState(0);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [compact, setCompact] = useState(false);
  const [newsOn, setNewsOn] = useState(true);
  const [hydrated, setHydrated] = useState(false);
  const closeAlerts = useCallback(() => setAlertsOpen(false), [setAlertsOpen]);
  const removeCompare = useCallback(
    (s: string) => setCompared((old) => old.filter((item) => item !== s)),
    [setCompared],
  );
  const openCompare = useCallback(() => setModal("compare"), [setModal]);
  const [now, setNow] = useState(0);
  const [clockOn, setClockOn] = useState(true);
  const [visibleLag, setVisibleLag] = useState(true);
  const router = useRouter();
  useEffect(() => {
    function restore() {
      const fromURL = marketFromLocation(window.location.search, SYMBOLS);
      if (fromURL) setSymbol(fromURL);
    }
    const timer = window.setTimeout(() => {
      const settings = readDisplay();
      setCompact(settings.compact);
      setClockOn(settings.clockOn);
      setVisibleLag(settings.visibleLag);
      setNewsOn(settings.newsOn);
      setIntervalMinutes(settings.interval);
      const linked = marketFromLocation(window.location.search, SYMBOLS);
      const selected = linked ?? (SYMBOLS.includes(settings.symbol) ? settings.symbol : "BTC");
      setSymbol(selected);
      if (settings.compared.length && settings.compared.every((s) => SYMBOLS.includes(s)))
        setCompared(settings.compared);
      else setCompared([...new Set([selected, "BTC", "ETH", "SOL"])].slice(0, 3));
      setHydrated(true);
    }, 0);
    window.addEventListener("popstate", restore);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("popstate", restore);
    };
  }, []);
  useEffect(() => {
    if (hydrated) saveDisplay({ compact, clockOn, visibleLag, newsOn, interval, symbol, compared });
  }, [hydrated, compact, clockOn, visibleLag, newsOn, interval, symbol, compared]);
  const { watchlist, toggle, account } = useWatchlist();
  const owner = account.ready ? account.userId : null;
  const protectedPage = requiresLogin(route);
  const authModal = modal === "login" || modal === "signup";
  useEffect(() => {
    if (!authModal || !owner) return;
    const close = window.setTimeout(() => setModal(null), 0);
    return () => window.clearTimeout(close);
  }, [authModal, owner]);
  const { tickers, trades, largeTrades, loading, status, marketLive, candles, lagMs, retry } = useMarket(
    activity ? TRACKED[0] : symbol,
    interval,
    overview || (route === "paper-trading" && !!owner),
    activity ? "core" : route === "order-flow" ? "selected" : false,
  );

  const select = useCallback(
    (s: string) => {
      setSymbol(s);
      setModal(null);

      if (!["overview", "signal", "paper-trading", "derivatives", "order-flow"].includes(route))
        router.push("/overview");
      else {
        if (overview && new URLSearchParams(window.location.search).has("market")) {
          const url = new URL(window.location.href);
          url.searchParams.set("market", s);
          window.history.replaceState(null, "", url);
        }
        window.scrollTo({ top: 0, behavior: "instant" });
      }
    },
    [route, router, overview, setSymbol, setModal],
  );
  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (document.querySelector("dialog[open]")) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setModal("search");
      }
    }
    const first = setTimeout(() => setNow(Date.now()), 0);
    const handle = setInterval(() => setNow(Date.now()), 1000);
    window.addEventListener("keydown", shortcuts);
    return () => {
      clearTimeout(first);
      clearInterval(handle);
      window.removeEventListener("keydown", shortcuts);
    };
  }, []);
  const openSearch = useCallback(() => {
    setModal("search");
  }, [setModal]);
  const inspectMarket = useCallback(
    (coin: string) => {
      setSymbol(coin);
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(".signal-asset")?.scrollIntoView({ block: "start" }),
      );
    },
    [setSymbol],
  );
  const viewChart = useCallback(
    (n: number) => {
      setIntervalMinutes(n);
      router.push("/overview");
    },
    [router, setIntervalMinutes],
  );
  const currentQuote = tickers.find((t) => t.symbol === symbol);
  const quote = isFreshQuote(currentQuote, now) ? currentQuote : undefined;
  // Refresh 500-coin rankings independently of the active chart and demo quotes.
  const [rows, setRows] = useState<Ticker[]>([]);
  const fresh = useMemo(() => (overview ? freshQuotes(rows, now) : []), [overview, rows, now]);
  const refreshRows = useEffectEvent(() => setRows(tickers));
  useEffect(() => {
    if (!overview && !["watchlist", "compare", "heatmap"].includes(route)) return;
    const first = setTimeout(refreshRows, 0);
    const timer = setInterval(refreshRows, 250);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [overview, route]);
  const quotes = status === "offline" ? undefined : tickers;
  const props = {
    symbol,
    price: quote?.price ?? null,
    asOf: status === "offline" ? 0 : (quote?.asOf ?? 0),
    onSymbol: select,
    quotes,
  };
  function followSignal(destination: string) {
    if (route === "signal" && ["paper-trading", "overview", "strategy-tester"].includes(destination))
      setIntervalMinutes(signalMinutes);
  }
  const nav = (
    <nav aria-label="Dashboard sections">
      {navigation.map((group) => (
        <div className="navigation-group" key={group.label}>
          <div className="nav-label">{group.label}</div>
          {group.items.map((page) => {
            const Icon = icons[sections.indexOf(page)];
            return (
              <Link
                key={page.slug}
                className="nav-item"
                aria-label={page.name}
                title={compact ? page.name : undefined}
                href={"/" + page.slug}
                aria-current={route === page.slug ? "page" : undefined}
                scroll={page.slug !== "signal"}
                onNavigate={() => {
                  followSignal(page.slug);
                  setModal(null);
                  if (route === page.slug) window.scrollTo({ top: 0, left: 0, behavior: "instant" });
                }}
              >
                <Icon size={18} strokeWidth={1.85} />
                <span className="nav-text">{page.name}</span>
                {requiresLogin(page.slug) && !owner && (
                  <LockKeyhole size={13} className="ml-auto" aria-label="Login required" />
                )}
                {page.slug === "watchlist" && <span className="count">{watchlist.length}</span>}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
  const statusLabels = {
    live: "Live",
    delayed: "Delayed",
    connecting: "Connecting",
    offline: "Offline",
  };
  const chartProps = {
    now,
    owner,
    symbol,
    interval,
    openSearch,
    setIntervalMinutes,
    quote,
    candles,
    loading,
    retry,
    toggle,
    starred: watchlist.includes(symbol),
  };
  const table = (
    <MarketTable
      now={now}
      key={route}
      mode={overview ? "" : route}
      tickers={rows}
      select={select}
      stars={watchlist}
      addMarket={() => setModal("watch")}
      toggle={toggle}
    />
  );
  const detail = sections.find((s) => s.slug === route);
  return (
    <MotionConfig reducedMotion="user">
      <a className="skip-main" href="#main">
        Skip to content
      </a>
      <div className="shell" data-compact={compact} data-page={route}>
        <nav className="mobile-dock" aria-label="Quick access">
          {(
            [
              ["overview", "Overview", LayoutDashboard],
              ["heatmap", "Heatmap", Grid2x2],
              ["watchlist", "Watchlist", Star],
              ["paper-trading", "Trade", ArrowLeftRight],
            ] as const
          ).map(([slug, label, Icon]) => (
            <Link
              key={String(slug)}
              href={"/" + slug}
              onNavigate={() => followSignal(slug)}
              aria-current={route === slug ? "page" : undefined}
            >
              <Icon size={19} />
              {String(label)}
            </Link>
          ))}
          <button onClick={() => setModal("menu")}>
            <Ellipsis size={20} />
            More
          </button>
        </nav>
        <aside className="rail">
          <Brand />
          {nav}
          <div className="rail-base">
            <button
              className="nav-item"
              title="Settings"
              aria-label="Settings"
              onClick={() => setModal("settings")}
            >
              <Settings2 size={18} />
              <span className="nav-text">Settings</span>
            </button>
            <div className="source-block">
              <Radio size={17} />
              <div>
                <strong>
                  {route === "derivatives"
                    ? "Gate Perpetual"
                    : (activity ? "Binance" : venue(symbol)) + " Spot"}
                </strong>
                <span>
                  {activity
                    ? TRACKED.length + " core markets"
                    : route === "derivatives"
                      ? symbol + "/USDT"
                      : symbol + "/USDT · 500 markets"}
                </span>
              </div>
            </div>
          </div>
        </aside>
        <div className="stage">
          <header className="topbar">
            <button
              className="icon-button rail-toggle"
              title={compact ? "Expand sidebar" : "Collapse sidebar"}
              aria-label={compact ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!compact}
              onClick={() => setCompact((v) => !v)}
            >
              {compact ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />}
            </button>
            <button
              className="icon-button mobile-menu"
              aria-label="Open navigation"
              onClick={() => setModal("menu")}
            >
              <Menu size={22} />
            </button>
            <div className="mobile-logo">
              <Brand />
            </div>
            <button className="command" aria-label="Search markets" onClick={openSearch}>
              <Search size={17} />
              <span>Search 500 markets</span>
              <kbd>Ctrl K</kbd>
            </button>
            <div className="toolbar-end">
              <button
                className={"connection " + status}
                title="Market connection and settings"
                onClick={() => setModal("settings")}
              >
                <i />
                {statusLabels[status]}
                {visibleLag && lagMs !== null && status === "live" && (
                  <span>{Math.round(lagMs)} ms</span>
                )}
              </button>
              <button
                className="icon-button alert-toggle"
                aria-label="Price alerts"
                title={alertCount + " active price alerts"}
                onClick={() => setAlertsOpen(true)}
              >
                <Bell size={18} />
                {alertCount > 0 && <span>{alertCount}</span>}
              </button>
              <ThemeSwitch />
              <div className="top-divider" />
              {!owner && (
                <div className={gate.accessButtons}>
                  <button className="link" onClick={() => setModal("login")}>
                    Log in
                  </button>
                  <button className="primary" onClick={() => setModal("signup")}>
                    Sign up
                  </button>
                </div>
              )}
              <button
                className={"profile" + (!owner ? " " + gate.guest : "")}
                aria-label={owner ? "Account and settings" : "Log in or sign up"}
                onClick={() => setModal(owner ? "settings" : "login")}
              >
                <span className="avatar">
                  <CircleUserRound size={21} />
                </span>
                <span>{account.email?.split("@")[0] || "Log in"}</span>
                <ChevronDown size={14} />
              </button>
            </div>
          </header>
          <main className="content" id="main">
            <div className="page-title">
              <h1>{detail?.title ?? "Coinframe"}</h1>
              <div className="title-actions">
                {clockOn && (
                  <span className="time">
                    <Clock3 size={14} />
                    {now ? clock(now) : "--:--:--"} UTC
                  </span>
                )}
                {(overview || research || ["signal", "watchlist", "journal"].includes(route)) && (
                  <Link
                    href="/paper-trading"
                    className="primary"
                    onNavigate={() => followSignal("paper-trading")}
                  >
                    <ArrowLeftRight size={15} />
                    Paper trade
                  </Link>
                )}
              </div>
            </div>

            {status === "offline" && route !== "strategy-tester" && (
              <div className="offline-note">
                Live quotes unavailable. Any visible prices may be out of date.
                <button className="link" onClick={retry}>
                  Reconnect
                </button>
              </div>
            )}
            {status === "delayed" && route !== "strategy-tester" && (
              <div className="offline-note">
                Using periodic snapshots while the live stream reconnects.
              </div>
            )}
            {overview && (
              <>
                <Cards tickers={fresh} select={select} symbol={symbol} />
                <OverviewConditions symbol={symbol} tickers={fresh} now={now} live={marketLive} />
                <div className="market-grid">
                  <MarketChart {...chartProps} />
                  <Movers tickers={fresh} select={select} />
                </div>
                <div className="market-grid lower">
                  {table}
                  <NewsPreview />
                </div>
              </>
            )}
            {route === "watchlist" && table}
            {route === "heatmap" && (
              <MarketHeatmap
                tickers={rows}
                stars={watchlist}
                select={select}
                now={now}
                status={status}
              />
            )}
            {route === "compare" && (
              <Compare
                now={now}
                markets={compared}
                tickers={rows}
                select={select}
                openSearch={openCompare}
                remove={removeCompare}
              />
            )}

            {route === "signal" && (
              <Signal
                onTest={() => followSignal("strategy-tester")}
                minutes={signalMinutes}
                onInterval={setSignalMinutes}
                watchlist={watchlist}
                onChoose={inspectMarket}
                {...{ symbol, quote, openSearch, toggle }}
                starred={watchlist.includes(symbol)}
                view={viewChart}
              />
            )}
            {route === "derivatives" && (
              <DerivativeOverview
                now={now}
                onChoose={inspectMarket}
                period={derivativePeriod}
                setPeriod={setDerivativePeriod}
              />
            )}
            {research && (
              <MarketHeader
                {...{ symbol, quote, openSearch, toggle }}
                starred={watchlist.includes(symbol)}
                page={route}
              />
            )}
            {route === "derivatives" && (
              <Derivatives
                key={symbol}
                symbol={symbol}
                now={now}
                period={derivativePeriod}
                setPeriod={setDerivativePeriod}
              />
            )}
            {route === "order-flow" && (
              <OrderFlow key={symbol} symbol={symbol} trades={trades} now={now} />
            )}
            {protectedPage && !owner && (
              <section className={"panel " + gate.prompt} aria-labelledby="access-title">
                <span className={gate.lock}>
                  <LockKeyhole size={24} />
                </span>
                <h2 id="access-title">
                  {account.ready
                    ? "Log in to use " + detail?.title.toLowerCase()
                    : "Checking your session…"}
                </h2>
                {account.ready && (
                  <>
                    <p>
                      {route === "paper-trading"
                        ? "Sign in to manage your virtual balance, orders and trade history."
                        : route === "journal"
                          ? "Sign in to review your closed paper trades and private notes."
                          : "Use your Coinframe account to test strategies with historical prices."}
                    </p>
                    {account.authFailed && (
                      <p role="alert">
                        We couldn’t verify your session.{" "}
                        <button className="link" onClick={account.retryAuth}>
                          Retry
                        </button>
                      </p>
                    )}
                    <div className={gate.choices}>
                      <button className="primary" onClick={() => setModal("login")}>
                        Log in
                      </button>
                      <button className="control" onClick={() => setModal("signup")}>
                        Sign up
                      </button>
                    </div>
                  </>
                )}
              </section>
            )}
            {owner && route === "strategy-tester" && (
              <StrategyTester
                key={"strategy:" + owner}
                owner={owner}
                premium={account.premium}
                initialMinutes={interval}
                initialSymbol={symbol}
              />
            )}
            {owner && (
              <TradingWorkspace key={owner} owner={owner} route={route} chart={chartProps} {...props} />
            )}
            {route === "whale-tracker" && <Whales now={now} trades={largeTrades} select={select} />}
            {route === "unusual-activity" && <Unusual now={now} trades={trades} select={select} />}
            {children}
            <footer>
              <span>Binance & Gate · USDT pairs · Times in UTC</span>
              <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">
                TradingView Lightweight Charts™ © 2025 TradingView, Inc.
              </a>
            </footer>
          </main>
        </div>
      </div>
      {newsOn && <NewsAlerts />}
      {account.ready && (
        <PriceAlerts
          key={owner ?? "guest"}
          owner={owner}
          symbol={symbol}
          tickers={tickers}
          status={status}
          now={now}
          open={alertsOpen}
          onClose={closeAlerts}
          select={select}
          onCount={setAlertCount}
        />
      )}

      {modal && (
        <ModalBox
          key={modal}
          title={
            modal === "watch"
              ? "Add to watchlist"
              : modal === "compare"
                ? "Add a comparison"
                : modal === "search"
                  ? "Search markets"
                  : modal === "settings"
                    ? "Account & settings"
                    : authModal
                      ? "Coinframe account"
                      : "Navigation"
          }
          close={() => setModal(null)}
        >
          {modal === "menu" && (
            <>
              {nav}
              <div className="menu-actions">
                <Link href="/" className="nav-item">
                  <Home size={18} />
                  Coinframe home
                </Link>
                <button className="nav-item" onClick={() => setModal("settings")}>
                  <Settings2 size={18} />
                  Settings
                </button>
              </div>
            </>
          )}
          {authModal && <AccountPanel account={account} initialMode={modal} />}
          {modal === "settings" && (
            <>
              <AccountPanel account={account} />
              <MarketPreferences
                {...{ newsOn, setNewsOn, clockOn, setClockOn, visibleLag, setVisibleLag }}
                reconnect={() => {
                  retry();
                  setModal(null);
                }}
              />
            </>
          )}
          {(modal === "search" || modal === "compare" || modal === "watch") && (
            <MarketSearch
              now={now}
              tickers={tickers}
              stars={watchlist}
              excluded={modal === "compare" ? compared : modal === "watch" ? watchlist : undefined}
              select={(s) => {
                if (modal === "watch") {
                  if (!watchlist.includes(s)) toggle(s);
                  setModal(null);
                } else if (modal === "compare") {
                  setCompared((old) => (old.length < 4 && !old.includes(s) ? [...old, s] : old));
                  setModal(null);
                } else select(s);
              }}
            />
          )}
        </ModalBox>
      )}
    </MotionConfig>
  );
}
