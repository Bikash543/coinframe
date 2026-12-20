import assets from "./assets.json";
export const navigation = [
  {
    label: "Workspace",
    items: [
      {
        slug: "overview",
        name: "Overview",
        title: "Market overview",
        description:
          "Follow live crypto prices, 24-hour market movers, candlestick charts and recent large trades across 500 USDT spot markets.",
      },
      {
        slug: "signal",
        name: "Signal",
        title: "Signal",
        description:
          "Scan 500 markets for bullish and bearish conditions. Select a coin to compare open interest, momentum and market dominance across three timeframes.",
      },
      {
        slug: "heatmap",
        name: "Heatmap",
        title: "Market heatmap",
        description:
          "Explore 24-hour changes across USDT pairs by trading volume or equal area. Select a market to open its live chart.",
      },
      {
        slug: "compare",
        name: "Compare",
        title: "Compare markets",
        description:
          "Compare percentage changes across up to four USDT spot markets using the same completed candles.",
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
    label: "Trading tools",
    items: [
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
    ],
  },
  {
    label: "Intelligence",
    items: [
      {
        slug: "derivatives",
        name: "Derivatives",
        title: "Derivatives",
        description:
          "Compare long and short positioning, taker activity and liquidations across core Gate perpetuals, then inspect a single contract.",
      },
      {
        slug: "order-flow",
        name: "Order flow",
        title: "Order flow",
        description:
          "Explore the live spot order book, liquidity heatmap and cumulative volume delta for the selected market.",
      },
      {
        slug: "whale-tracker",
        name: "Whale tracker",
        title: "Whale tracker",
        description:
          "See whether large buyers or sellers lead across 20 core markets. Each qualifying coin carries equal weight.",
      },
      {
        slug: "unusual-activity",
        name: "Unusual activity",
        title: "Unusual activity",
        description:
          "Compare average buy and sell pressure across 20 core markets and see how it changed from earlier trades.",
      },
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
  slug === "paper-trading" || slug === "strategy-tester" || slug === "journal";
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
