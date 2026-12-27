// Public pages that consume spot prices immediately. Private paper tools
// wait for the session. Active orders and alerts can wake any other page.
export function needsSpotFeed(route: string) {
  return /^(overview|signal|scalp-radar|heatmap|watchlist|market-rotation|compare|derivatives|risk-planner)$/.test(route);
}

// Match the public GETs made by the charts. The browser reuses these
// preloads just once, so there is no second cache of trading data.
export function marketPreloads(route: string, symbol: string, interval: number) {
  if (!/^[A-Z0-9]{1,20}$/.test(symbol) || ![5, 15, 60, 240, 1440].includes(interval)) return [];
  const candles = "/api/markets?kind=candles&";
  if (route === "/overview") return [candles + "symbol=" + symbol + "&interval=" + interval];
  if (route === "/signal")
    return [
      ...[5, 15, 60].map((minutes) => candles + "limit=120&symbol=" + symbol + "&interval=" + minutes),
      "/api/signals?symbol=" + symbol + "&part=oi",
    ];
  return [];
}

export function warmPublicChart(paths: string[]) {
  for (const href of paths) {
    const el = document.createElement("link");
    el.rel = "preload";
    el.as = "fetch";
    el.crossOrigin = "anonymous";
    el.href = href;
    document.head.appendChild(el);
  }
}
