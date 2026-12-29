"use client";

import ModalBox from "./ModalBox";

import dynamic from "next/dynamic";
import Link from "./IntentLink";
import { preload } from "react-dom";
import { LoadingPanel, LoadingPulse } from "./Loading";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { scalpDestination } from "./scalpNavigation";
import { scalpEndpoint } from "@/lib/scalp";
import {
  type ComponentProps,
  Suspense,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Calculator,
  Orbit,
  ArrowLeftRight,
  Bell,
  BookOpen,
  Trophy,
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
  LayoutDashboard,
  ChartNoAxesCombined,
  Menu,
  LockKeyhole,
  Newspaper,
  Radio,
  Radar,
  History,
  Search,
  Settings2,
  Star,
} from "lucide-react";

import { leaderboardEnabled } from "./rankings";
import { needsSpotFeed } from "@/lib/marketWarmup";
import { navigation, sections, requiresLogin } from "@/lib/sections";
import type { Period as DerivativePeriod } from "@/lib/derivativeBias";
import { useMarket } from "@/lib/useMarket";
import { SPOT_SOURCES, SYMBOLS, venue } from "@/lib/market";
import { clock } from "@/lib/format";
import { AccountPanel, useWatchlist } from "./WatchAccount";
import ThemeSwitch from "./ThemeSwitch";
import MarketSearch from "./MarketSearch";
import MarketPreferences from "./MarketPreferences";
import { freshQuotes, isFreshQuote } from "./marketTiles";
import Brand from "./Brand";
import PriceAlerts from "./PriceAlerts";
import { readDisplay, saveDisplay, marketFromLocation } from "./displaySettings";
import NewsAlerts from "./NewsAlerts";
import { MarketHeader } from "./MarketHeader";
import type { PaperPlan } from "./RiskPlanner";
import gate from "./access.module.css";

// Keep the heavy chart toolbar and liquidity modules off unrelated routes.
// The server still renders these panels for a direct Overview visit.
const MarketChart = dynamic(() => import("./MarketChart"), { loading: LoadingPanel });
const OverviewConditions = dynamic(() => import("./OverviewConditions"), { loading: LoadingPanel });
const Cards = dynamic(() => import("./Markets").then((m) => m.Cards), { loading: LoadingPanel });
const Movers = dynamic(() => import("./Markets").then((m) => m.Movers), { loading: LoadingPanel });
const MarketTable = dynamic(() => import("./Markets").then((m) => m.MarketTable), {
  loading: LoadingPanel,
});
const Signal = dynamic(() => import("./Signal"), { loading: LoadingPanel });
const NewsPreview = dynamic(() => import("./Intelligence").then((m) => m.NewsPreview), {
  loading: LoadingPanel,
});
const ScalpRadar = dynamic(() => import("./ScalpRadar"), { loading: LoadingPanel });
const ScalpReplay = dynamic(() => import("./ScalpReplay"), { loading: LoadingPanel });
const RiskPlanner = dynamic(() => import("./RiskPlanner"), { loading: LoadingPanel });
const MarketRotation = dynamic(() => import("./MarketRotation"), { loading: LoadingPanel });
const MarketHeatmap = dynamic(() => import("./MarketHeatmap"), { loading: LoadingPanel });
const Compare = dynamic(() => import("./Compare"), { loading: LoadingPanel });
const DerivativeOverview = dynamic(() => import("./DerivativeOverview"), { loading: LoadingPanel });
const Derivatives = dynamic(() => import("./Derivatives"), { loading: LoadingPanel });


// Mount account tools only after Supabase verifies the current user.
const StrategyTester = dynamic(() => import("./StrategyTester"), { ssr: false, loading: LoadingPanel });
const TradingWorkspace = dynamic(() => import("./Trading"), { ssr: false, loading: LoadingPanel });

const icons: Record<string, typeof LayoutDashboard> = {
  overview: LayoutDashboard,
  watchlist: Star,
  heatmap: Grid2x2,
  "market-rotation": Orbit,
  compare: ChartSpline,
  derivatives: ChartCandlestick,
  signal: ChartNoAxesCombined,
  "scalp-radar": Radar,
  "scalp-replay": History,
  "risk-planner": Calculator,
  "strategy-tester": FlaskConical,
  "paper-trading": ArrowLeftRight,
  journal: BookOpen,
  leaderboard: Trophy,
  news: Newspaper,
  calendar: CalendarDays,
};

const navKey = "coinframe.sidebar.v1";
function readCollapsed() {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(navKey) ?? "[]");
    if (Array.isArray(list)) return navigation.map((g) => g.label).filter((name) => list.includes(name));
  } catch {
    // Navigation still works with restricted storage.
  }
  return [];
}
function useSidebar() {
  const [collapsed, setCollapsed] = useState<string[]>([]);
  useEffect(() => {
    const timer = window.setTimeout(() => setCollapsed(readCollapsed()), 0);
    const sync = (e: StorageEvent) => {
      if (!e.key || e.key === navKey) setCollapsed(readCollapsed());
    };
    window.addEventListener("storage", sync);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const toggleGroup = useCallback(
    (label: string) => {
      const next = collapsed.includes(label)
        ? collapsed.filter((name) => name !== label)
        : [...collapsed, label];
      setCollapsed(next);
      try {
        localStorage.setItem(navKey, JSON.stringify(next));
      } catch {}
    },
    [collapsed],
  );
  return { collapsed, toggleGroup };
}
function RatioLink(props: ComponentProps<typeof Link>) {
  const params = useSearchParams();
  return <Link {...props} href={scalpDestination(props.href, params)} />;
}

function ScalpLink(props: ComponentProps<typeof Link>) {
  return (
    <Suspense fallback={<Link {...props} />}>
      <RatioLink {...props} />
    </Suspense>
  );
}

const WorkspaceNav = memo(function WorkspaceNav({
  route,
  compact,
  signedIn,
  stars,
  go,
  collapsed,
  toggleGroup,
}: {
  collapsed: string[];
  toggleGroup: (label: string) => void;
  route: string;
  compact: boolean;
  signedIn: boolean;
  stars: number;
  go: (slug: string) => void;
}) {
  const nav = useRef<HTMLElement>(null);
  const prefix = useId();
  useEffect(() => {
    const active = nav.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!active) return;
    const scroller = active.closest<HTMLElement>(".rail, dialog");
    if (!scroller) return;
    const a = active.getBoundingClientRect(),
      b = scroller.getBoundingClientRect();
    if (a.bottom > b.bottom || a.top < b.top) scroller.scrollTop += a.top - b.top - b.height * 0.35;
  }, [route, compact]);
  return (
    <nav aria-label="Dashboard sections" className="workspace-nav" ref={nav}>
      {navigation.map(({ label, items }, index) => {
        const expanded = !index || compact || !collapsed.includes(label);
        const id = prefix + index;
        const links = items.filter((page) => page.slug !== "leaderboard" || leaderboardEnabled);
        return (
          <div className="nav-section" key={label}>
            {index > 0 && !compact && (
              <button
                type="button"
                className="nav-fold"
                onClick={() => toggleGroup(label)}
                aria-expanded={expanded}
                aria-controls={id}
              >
                {label}
                <ChevronDown size={14} aria-hidden />
              </button>
            )}
            <div id={id} className="nav-pages">
              {links.map(({ slug, name }) => {
                if (!expanded && slug !== route) return null;
                const Icon = icons[slug];
                const NavLink =
                  (route === "scalp-radar" || route === "scalp-replay") &&
                  (slug === "scalp-radar" || slug === "scalp-replay") ? ScalpLink : Link;
                return (
                  <NavLink
                    key={slug}
                    className="nav-item"
                    aria-label={name}
                    title={compact ? name : undefined}
                    href={"/" + slug}
                    aria-current={route === slug ? "page" : undefined}
                    scroll={slug !== "signal"}
                    onNavigate={() => {
                      go(slug);
                      if (route === slug) window.scrollTo({ top: 0, left: 0, behavior: "instant" });
                    }}
                  >
                    <Icon size={17} strokeWidth={1.85} aria-hidden />
                    <span className="nav-text">{name}</span>
                    {requiresLogin(slug) && !signedIn && (
                      <LockKeyhole size={12} className="ml-auto" aria-label="Login required" />
                    )}
                    {slug === "watchlist" && <span className="count">{stars}</span>}
                  </NavLink>
                );
              })}
            </div>
          </div>
        );
      })}
    </nav>
  );
});
type Modal = "watch" | "compare" | "search" | "settings" | "menu" | "login" | "signup" | null;
export default function Dashboard({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const route = pathname.split("/")[1];
  const publicFeed=needsSpotFeed(route);
  // The server-rendered resource hint starts one public request while
  // JavaScript boots. The market feed consumes that exact same URL.
  if(publicFeed) preload("/api/markets?kind=tickers&source=Binance", {
    as: "fetch",
    crossOrigin: "anonymous",
    fetchPriority: "high",
  });
  const overview = route === "overview";
  if (route === "scalp-radar") {
    preload(scalpEndpoint("page=0"), {
      as: "fetch", crossOrigin: "anonymous", fetchPriority: "high",
    });
  }
  const research = route === "derivatives";
  // These views live in this shared layout, outside the page element that Next.js scrolls.
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [route]);
  const [symbol, setSymbol] = useState("BTC");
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
  const openWatch = useCallback(() => setModal("watch"), [setModal]);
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
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      const settings = readDisplay();
      setNow(Date.now());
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
    });
    window.addEventListener("popstate", restore);
    return () => {
      active = false;
      window.removeEventListener("popstate", restore);
    };
  }, []);
  useEffect(() => {
    if (hydrated) saveDisplay({ compact, clockOn, visibleLag, newsOn, interval, symbol, compared });
  }, [hydrated, compact, clockOn, visibleLag, newsOn, interval, symbol, compared]);
  const { watchlist, toggle, account } = useWatchlist(true);
  const owner = account.ready ? account.userId : null;
  const protectedPage = requiresLogin(route);
  // A planner draft lives only through a deliberate handoff by this user.
  const [handoff, setHandoff] = useState<{ user: string; draft: PaperPlan }>();
  const dismissHandoff = useCallback(() => setHandoff(undefined), []);
  useEffect(() => {
    if (
      !handoff ||
      (handoff.user === owner &&
        handoff.draft.symbol === symbol &&
        (route === "paper-trading" || route === "risk-planner"))
    )
      return;
    const timer = window.setTimeout(dismissHandoff, 0);
    return () => clearTimeout(timer);
  }, [route, owner, symbol, handoff, dismissHandoff]);
  const authModal = modal === "login" || modal === "signup";
  useEffect(() => {
    if (!authModal || !owner) return;
    const close = window.setTimeout(() => setModal(null), 0);
    return () => window.clearTimeout(close);
  }, [authModal, owner]);
  const {
    active:feedActive,
    priceFeed,
    tickers,
    primaryRows,
    online,
    venues,
    boardStatus: marketStatus,
    display: rows,
    displayed,
    chartSource,
    loading,
    status,
    marketLive,
    candles,
    lagMs,
    delays,
    retry,
  } = useMarket(
    symbol,
    interval,
    hydrated && (overview || (route === "paper-trading" && !!owner)),
    overview,
    publicFeed || alertsOpen || modal==="search" || (route==="paper-trading" && !!owner),
  );

  const select = useCallback(
    (s: string) => {
      setSymbol(s);
      setModal(null);

      if (
        !["overview", "signal", "paper-trading", "derivatives", "risk-planner"].includes(
          route,
        )
      )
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
    const handle = setInterval(() => setNow(Date.now()), 1000);
    window.addEventListener("keydown", shortcuts);
    return () => {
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
  const openOverviewChart = useCallback(
    (coin: string) => {
      setSymbol(coin);
      if (new URLSearchParams(window.location.search).has("market")) {
        const url = new URL(window.location.href);
        url.searchParams.set("market", coin);
        window.history.replaceState(null, "", url);
      }
      requestAnimationFrame(() => {
        const chart = document.querySelector<HTMLElement>(".market-grid .chart-panel");
        if (!chart) return;
        chart.scrollIntoView({ block: "start" });
        chart.querySelector<HTMLElement>(".pair-picker")?.focus({ preventScroll: true });
      });
    },
    [setSymbol],
  );
  const currentQuote = tickers.find((t) => t.symbol === symbol);
  const quote = isFreshQuote(currentQuote, now) ? currentQuote : undefined;
  const displayQuote = online && isFreshQuote(displayed, now) ? displayed : undefined;
  // Never mix backup quotes into historical references, paper fills or alerts.
  const fresh = useMemo(() => (overview ? freshQuotes(rows, now) : []), [overview, rows, now]);
  const references = useMemo(
    () => (overview && online ? freshQuotes(primaryRows, now) : []),
    [overview, primaryRows, now, online],
  );
  const execution = route === "paper-trading" || route === "risk-planner";
  const boardStatus = execution ? status : marketStatus;
  const backup = !execution && displayQuote?.source && displayQuote.source !== venue(symbol)
    ? displayQuote.source
    : null;
  const healthLabels = { live: "Live", delayed: "Snapshot", connecting: "Connecting", offline: "Offline" };
  const providers = SPOT_SOURCES.map((s) => {
    const reading = visibleLag && venues[s] === "live" && delays[s];
    const label = s + " · " + healthLabels[venues[s]];
    if (!reading) return label;
    const detail = reading.samples >= 20 ? " · p95 " + reading.p95 + " ms" : "";
    return label + " · " + symbol + " " + reading.median + " ms median" + detail;
  });
  const visibleDelay = backup ? delays[backup]?.median : status === "live" ? lagMs : null;
  const streaming = SPOT_SOURCES.filter((s) => venues[s] === "live");
  const providerLabel = streaming.join(" · ");
  const quotes = useMemo(
    () => (online ? tickers.filter((t) => now - t.asOf < 30000) : undefined),
    [online, tickers, now],
  );
  const props = {
    symbol,
    // Order execution checks the price timestamp itself. A fresh trade may
    // still be valid even after the rolling high/low and volume expire.
    price: currentQuote?.price ?? null,
    asOf: !online || !currentQuote || now - currentQuote.asOf >= 30000 ? 0 : currentQuote.asOf,
    onSymbol: select,
    quotes,
  };
  const followSignal = useCallback(
    (destination: string) => {
      if (route === "signal" && ["paper-trading", "overview", "strategy-tester"].includes(destination))
        setIntervalMinutes(signalMinutes);
    },
    [route, signalMinutes, setIntervalMinutes],
  );
  const go = useCallback(
    (slug: string) => {
      followSignal(slug);
      setModal(null);
    },
    [followSignal, setModal],
  );
  const sidebar = useSidebar();
  const nav = (compactView: boolean) => (
    <WorkspaceNav
      {...sidebar}
      route={route}
      compact={compactView}
      signedIn={!!owner}
      stars={watchlist.length}
      go={go}
    />
  );
  const statusLabels = {
    live: "Live",
    delayed: "Delayed",
    connecting: "Connecting",
    offline: "Offline",
  };
  const chartProps = {
    now,
    priceFeed,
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
      tickers={overview ? fresh : rows}
      select={select}
      stars={watchlist}
      addMarket={openWatch}
      toggle={toggle}
    />
  );
  const detail = sections.find((s) => s.slug === route);
  return (
    <>
      <a className="skip-main" href="#main">
        Skip to content
      </a>
      <div className="shell" data-compact={compact} data-page={route}>
        <nav className="mobile-dock" aria-label="Quick access">
          {(
            [
              ["overview", "Overview", LayoutDashboard],
              ["signal", "Signal", ChartNoAxesCombined],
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
          {nav(compact)}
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
            {feedActive&&<div className="source-block">
              <Radio size={17} />
              <div>
                <strong>
                  {route === "derivatives"
                    ? "Gate Perpetual"
                    : (backup ?? venue(symbol)) + " Spot"}
                </strong>
                <span>
                  {route === "derivatives"
                      ? symbol + "/USDT"
                      : symbol + "/USDT · 500 markets"}
                </span>
              </div>
            </div>}
          </div>
        </aside>
        <div className="stage">
          <header
            className="topbar"
            data-loading={
              (feedActive && boardStatus === "connecting") ||
              (loading && (overview || (route === "paper-trading" && !!owner))) ||
              undefined
            }
          >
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
              <span>Search markets or tools</span>
              <kbd>Ctrl K</kbd>
            </button>
            <div className="toolbar-end">
              {feedActive&&<button
                className={"connection " + boardStatus}
                title={providers.join("\n") + "\nView connection settings"}
                aria-label={statusLabels[boardStatus] + " market data. " + providers.join(", ") + ". View connection settings"}
                onClick={() => setModal("settings")}
              >
                <i />
                {statusLabels[boardStatus]}
                {boardStatus === "live" && !execution && streaming.length > 0 && (
                  <span>{providerLabel}</span>
                )}
                {visibleLag && visibleDelay != null && boardStatus === "live" && (
                  <span>{visibleDelay} ms</span>
                )}
              </button>}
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
              <h1 key={route}>{detail?.title ?? "Coinframe"}</h1>
              <div className="title-actions">
                {clockOn && (
                  <span className="time">
                    <Clock3 size={14} />
                    {now ? clock(now) : "--:--:--"} UTC
                  </span>
                )}
                {route === "signal" && (
                  <Link href="/scalp-radar" className="control"><Radar size={15} /> Scalp radar</Link>
                )}
                {route === "scalp-replay" && (
                  <ScalpLink href="/scalp-radar" className="control"><Radar size={15} /> Scalp radar</ScalpLink>
                )}
                {route === "scalp-radar" && (
                  <ScalpLink href="/scalp-replay" className="primary"><History size={15} /> Replay setups</ScalpLink>
                )}
                {(overview ||
                  research ||
                  ["signal", "watchlist", "journal", "leaderboard"].includes(route)) && (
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

            {backup && overview && boardStatus !== "offline" && (
              <div className="offline-note" role="status">
                {symbol}/USDT is using {backup} while {venue(symbol)} is quiet. Paper orders and alerts still require {venue(symbol)}.
              </div>
            )}
            {feedActive&&boardStatus === "offline" && route !== "strategy-tester" && (
              <div className="offline-note">
                {execution
                  ? "Waiting for a fresh " + symbol + "/USDT quote on " + venue(symbol) + "."
                  : "Live quotes unavailable. Any visible prices may be out of date."}
                <button className="link" onClick={retry}>
                  Reconnect
                </button>
              </div>
            )}
            {feedActive&&boardStatus === "delayed" &&
              route !== "strategy-tester" && (
                <div className="offline-note">
                  {execution
                    ? "Waiting for the next live " + symbol + "/USDT update."
                    : "Showing recent snapshots while live quotes reconnect."}
                </div>
              )}
            {overview && (
              <>
                <Cards
                  tickers={fresh}
                  select={openOverviewChart}
                  symbol={symbol}
                  loading={boardStatus === "connecting"}
                />
                <OverviewConditions symbol={symbol} tickers={references} now={now} live={marketLive} />
                <div className="market-grid">
                  <MarketChart
                    {...chartProps}
                    source={chartSource}
                    quote={displayQuote}
                  />
                  <Movers tickers={fresh} select={openOverviewChart} symbol={symbol} />
                </div>
                <div className="market-grid lower">
                  {table}
                  <NewsPreview />
                </div>
              </>
            )}
            {route === "watchlist" && table}
            {route === "risk-planner" && (
              <RiskPlanner
                key={symbol + (owner ?? "")}
                {...{ symbol, openSearch }}
                quote={status === "offline" ? undefined : quote}
                signedIn={!!owner}
                login={() => setModal("login")}
                review={(draft) => {
                  if (owner) {
                    setHandoff({ user: owner, draft });
                    router.push("/paper-trading");
                  }
                }}
              />
            )}
            {route === "market-rotation" && (
              <MarketRotation
                {...{ now, select, toggle, retry }}
                status={boardStatus}
                tickers={rows}
                stars={watchlist}
              />
            )}
            {route === "heatmap" && (
              <MarketHeatmap
                tickers={rows}
                stars={watchlist}
                select={select}
                now={now}
                status={boardStatus}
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

            {route === "scalp-radar" && !account.ready && <LoadingPanel />}
            {route === "scalp-radar" && account.ready && !owner && (
              <ScalpRadar now={now} tickers={rows} onChart={(coin) => {setSymbol(coin);viewChart(5);}}
                ticket={()=> <button type="button" className="primary w-full mt-3" onClick={()=>setModal("login")}>Log in to accept trade</button>}/>
            )}
            {route === "scalp-replay" && <ScalpReplay now={now} />}
            {route === "signal" && (
              <Signal
                priceFeed={priceFeed}
                now={now}
                onTest={() => followSignal("strategy-tester")}
                minutes={signalMinutes}
                onInterval={setSignalMinutes}
                watchlist={watchlist}
                onChoose={inspectMarket}
                {...{ symbol, openSearch, toggle }}
                quote={displayQuote}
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
                {...{ priceFeed, now, symbol, quote, openSearch, toggle }}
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
            {route === "leaderboard" && !leaderboardEnabled ? (
              <section className="panel empty">Paper trading rankings are coming soon.</section>
            ) : (
              protectedPage &&
              !owner && (
                <section className={"panel " + gate.prompt} aria-labelledby="access-title">
                  <span className={gate.lock}>
                    <LockKeyhole size={24} />
                  </span>
                  <h2 id="access-title">
                    {account.ready ? (
                      "Log in to use " + detail?.title.toLowerCase()
                    ) : (
                      <LoadingPulse label="Checking your session" />
                    )}
                  </h2>
                  {account.ready && (
                    <>
                      <p>
                        {route === "paper-trading"
                          ? "Sign in to manage your virtual balance, orders and trade history."
                          : route === "journal"
                            ? "Sign in to review your closed paper trades and private notes."
                            : route === "leaderboard"
                              ? "Sign in to view paper trading results. Joining the rankings is optional."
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
              )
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
              <TradingWorkspace
                key={owner}
                owner={owner}
                route={route}
                chart={chartProps}
                radar={route==="scalp-radar"?{
                  tickers:rows,now,onChart:(coin:string)=>{setSymbol(coin);viewChart(5);},
                  onTrade:(coin:string)=>{setSymbol(coin);setIntervalMinutes(5);router.push("/paper-trading");}
                }:undefined}
                {...props}
                planned={
                  handoff?.user === owner && handoff.draft.symbol === symbol && route === "paper-trading"
                    ? handoff.draft
                    : undefined
                }
                dismissPlan={dismissHandoff}
              />
            )}
            {children}
            <footer>
              <span>Binance, Bybit & Gate · USDT pairs · Times in UTC</span>
              <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">
                TradingView Lightweight Charts™ © 2025 TradingView, Inc.
              </a>
            </footer>
          </main>
        </div>
      </div>
      {hydrated && newsOn && <NewsAlerts />}
      {account.ready && (
        <PriceAlerts
          key={owner ?? "guest"}
          owner={owner}
          symbol={symbol}
          tickers={tickers}
          status={online && quotes?.length && status !== "live" ? "delayed" : status}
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
              {nav(false)}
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
          {authModal && (
            <>
              <AccountPanel account={account} initialMode={modal} />
              <Link href="/privacy" className="link inline-flex min-h-10 items-center text-sm">
                Privacy policy
              </Link>
            </>
          )}
          {modal === "settings" && (
            <>
              <AccountPanel account={account} />
              <MarketPreferences
                {...{ newsOn, setNewsOn, clockOn, setClockOn, visibleLag, setVisibleLag }}
                providers={feedActive ? providers : undefined}
                reconnect={feedActive ? () => {
                  retry();
                  setModal(null);
                } : undefined}
              />
            </>
          )}
          {(modal === "search" || modal === "compare" || modal === "watch") && (
            <MarketSearch
              now={now}
              tickers={rows}
              stars={watchlist}
              openTool={modal==="search"?(slug)=>{setModal(null);router.push("/"+slug)}:undefined}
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
    </>
  );
}
