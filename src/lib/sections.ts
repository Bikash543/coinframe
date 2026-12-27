import assets from "./assets.json";
export const navigation = [
  {
    label: "Quick access",
    items: [
      {
        slug: "overview",
        name: "Overview",
        title: "Market overview",
        description:
          "Follow live crypto prices, 24-hour market movers, candlestick charts and spot liquidity across 500 USDT spot markets.",
      },
      {
        slug: "watchlist",
        name: "Watchlist",
        title: "Watchlist",
        description:
          "Follow the crypto markets you have starred. Your watchlist is saved in this browser by default.",
      },
    ],
  },
  {
    label: "Markets",
    items: [
      {
        slug: "heatmap",
        name: "Heatmap",
        title: "Market heatmap",
        description:
          "Explore 24-hour changes across USDT pairs by trading volume or equal area. Select a market to open its live chart.",
      },
      {
        slug: "market-rotation",
        name: "Market rotation",
        title: "Market rotation",
        description: "See which groups of USDT markets are outperforming Bitcoin over 24 hours. Compare relative returns, participation and turnover using current spot quotes.",
      },
      {
        slug: "compare",
        name: "Compare",
        title: "Compare markets",
        description:
          "Compare percentage changes across up to four USDT spot markets using the same completed candles.",
      },
      {
        slug: "derivatives",
        name: "Derivatives",
        title: "Derivatives",
        description:
          "Compare long and short positioning, taker activity and liquidations across core Gate perpetuals, then inspect a single contract.",
      },
    ],
  },
  {
    label: "Signals",
    items: [
      {
        slug: "signal",
        name: "Signal",
        title: "Signal",
        description:
          "Scan 500 markets for momentum, breakouts and pullback risk. Compare three timeframes and check how past signals performed.",
      },
      {
        slug: "scalp-radar",
        name: "Scalp radar",
        title: "Scalp radar",
        description: "Find five-minute breakout and pullback setups among the top 50 cryptocurrencies by market cap, with simulated entries, stops, targets and historical results.",
      },
      {
        slug: "scalp-replay",
        name: "Scalp replay",
        title: "Scalp replay",
        description: "Compare 1:2 and 1:3 risk/reward for eligible top-50 markets. See target hits, stop losses and historical net returns from five minutes to one day.",
      },
    ],
  },
  {
    label: "Trading",
    items: [
      {
        slug: "risk-planner",
        name: "Risk planner",
        title: "Risk planner",
        description: "Plan a simulated trade with entry, stop, target, leverage and fees. Compare position size, potential loss, reward and estimated liquidation.",
      },
      {
        slug: "strategy-tester",
        name: "Strategy tester",
        title: "Strategy tester",
        description:
          "Write or paste trading rules. Test them against downloaded market history with virtual funds.",
      },
      {
        slug: "paper-trading",
        name: "Paper trading",
        title: "Paper trading",
        description:
          "Choose your virtual USDT balance and practice market and limit orders. Set a take profit or stop loss for each position.",
      },
      {
        slug: "journal",
        name: "Trade journal",
        title: "Trade journal",
        description:
          "Review closed paper trades, track performance and record what you learned about each setup.",
      },
      {
        slug: "leaderboard",
        name: "Leaderboard",
        title: "Paper trading leaderboard",
        description: "Opt in with a nickname to compare net realized paper trading P&L in USDT.",
      },
    ],
  },
  {
    label: "News & events",
    items: [
      {
        slug: "news",
        name: "Market news",
        title: "Market news",
        description:
          "Browse bullish and bearish crypto headlines, search by coin and filter by publisher. Open a story to read the original reporting.",
      },
      {
        slug: "calendar",
        name: "Event calendar",
        title: "Event calendar",
        description:
          "Compare possible bullish and bearish outcomes for crypto around US economic releases and Federal Reserve meetings.",
      },
    ],
  },
];
export const sections = navigation.flatMap((group) => group.items);
export const requiresLogin = (slug: string) =>
  slug === "paper-trading" || slug === "strategy-tester" || slug === "journal" || slug === "leaderboard";
export const isPersonal = (slug: string) => slug === "watchlist" || requiresLogin(slug);
export const coinNames: Record<string, string> = {
  ...Object.fromEntries(assets.map(({ symbol, name }) => [symbol, name])),
  BTC: "Bitcoin",
  ETH: "Ethereum",
  SOL: "Solana",
  XRP: "XRP",
  DOGE: "Dogecoin",
  ADA: "Cardano",
  LINK: "Chainlink",
  AVAX: "Avalanche",
  SUI: "Sui",
  DOT: "Polkadot",
  LTC: "Litecoin",
  BCH: "Bitcoin Cash",
  XLM: "Stellar",
  UNI: "Uniswap",
  AAVE: "Aave",
  NEAR: "NEAR Protocol",
  TRX: "TRON",
  ATOM: "Cosmos",
  PEPE: "Pepe",
  SHIB: "Shiba Inu",
};
