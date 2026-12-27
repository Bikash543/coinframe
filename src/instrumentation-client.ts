import { adoptSpotConnection, warmSpotConnection } from "./lib/marketSocket";
import { marketPreloads, needsSpotFeed, warmPublicChart } from "./lib/marketWarmup";
import { readDisplay } from "./features/displaySettings";

const workspace =
  /^\/(overview|signal|scalp-radar|scalp-replay|heatmap|watchlist|market-rotation|compare|derivatives|paper-trading|risk-planner|journal|strategy-tester|leaderboard|news|calendar)\/?$/;

function prepare(destination: URL, preloaded = false) {
  if (
    destination.origin !== location.origin ||
    !needsSpotFeed(destination.pathname.split("/")[1]) ||
    !workspace.test(destination.pathname) ||
    document.hidden ||
    navigator.onLine === false
  )
    return;
  warmSpotConnection();
  // MarketChart owns its renderer. Only overview needs it at startup.
  if (/^\/overview\/?$/.test(destination.pathname)) void import("./features/MarketChart").catch(() => {});
  if (preloaded) return;
  try {
    const route = destination.pathname.replace(/\/$/, "");
    if (route !== "/overview" && route !== "/signal") return;
    const settings = readDisplay();
    const selected = destination.searchParams.get("market")?.toUpperCase() || settings.symbol;
    warmPublicChart(marketPreloads(route, selected, settings.interval));
  } catch {
    // Preloading is optional. Each consumer can still load its own data.
  }
}

prepare(new URL(location.href), adoptSpotConnection());

// The workspace layout already owns a socket during internal navigation.
// Only warm a new connection when entering it from a public static page.
export function onRouterTransitionStart(href: string) {
  if (!workspace.test(location.pathname)) prepare(new URL(href, location.href));
}
