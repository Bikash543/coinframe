# Coinframe

[Live site](https://coinframe.netlify.app/) · [Market dashboard](https://coinframe.netlify.app/overview) · [Deployment guide](DEPLOY.md)

Coinframe is a Next.js crypto dashboard for 500 spot markets priced in USDT. You can follow prices, check trading conditions and practise with virtual funds. Guest mode uses free public feeds and needs no API keys or paid services.

See [the production guide](DEPLOY.md) for the free VM build, HTTPS, launch checks, traffic limits and rollback. The [Supabase setup](supabase/README.md) covers sign-in, watchlists and paper account sync. [Background alerts](supabase/push.md) are optional.

## Run locally

Use Node.js 24 and npm. Open the folder containing `package.json` in VS Code. On a fresh checkout, run `npm ci` once in the terminal. Then start the app.

```sh
npm run dev
```

Open [Coinframe](http://localhost:3000) or the address printed in the terminal. **Get started** opens signup. **Sign up** uses Google. **Log in** accepts Google or a previously configured password. First-time users review the crypto risk disclosure before account tools open. **Explore markets** opens the [dashboard](http://localhost:3000/overview) as a guest.

Press **Ctrl+K** or **Cmd+K** to find a coin. Select the moon or sun in the top bar to change themes. Your browser remembers the choice. Press **Ctrl+C** in the terminal to stop the server.

## Explore the dashboard

| Section | What to try |
| --- | --- |
| Overview | Compare 24h and 4h market bias, switch chart intervals and expand the list of markets. |
| Signal | Choose 5m, 15m or 1h. The app scans 500 markets in batches and lists coins that pass every bullish or bearish check for that interval. |
| Heatmap | View the top 30, top 100, all markets or your watchlist. Size tiles by volume or give each coin the same space. |
| Compare | Plot percentage changes for up to four coins over 24 hours, 7, 30 or 90 days. Export the data as CSV. |
| Watchlist | Star a coin to save it locally as a guest or sync it when signed in. |
| Strategy tester | Paste entry and exit rules and test them against verified monthly candle archives. Compare returns, fees and drawdown. |
| Paper trading | Place multiple market and limit orders with 10,000 virtual USDT. Drag the leverage slider between 1× and 20×. |
| Trade journal | Review closed paper trades, add notes and tags, and export a CSV. The journal uses the last 100 paper trades closed on your account. |
| Derivatives | Check funding history, long/short account ratios and recent liquidations for the selected perpetual contract. |
| Order flow | See the live spot order book, liquidity heatmap and cumulative volume delta. Estimate a fill before fees. |
| Whale tracker | See average buying and selling across core markets and expand the large-trade table. |
| Unusual activity | Track overall pressure, its change from earlier trades and the number of unusual moves. |
| Market news | Filter by Bullish or Bearish, then search by coin or publisher. All news includes mixed and neutral stories. |
| Event calendar | Compare bullish and bearish scenarios for scheduled US releases in UTC alongside historical BTC moves. |

The dashboard remembers your market, chart interval, sidebar and news preferences in this browser. The bell opens price alerts. You can keep 50 active alerts and 100 recent triggers per profile in this browser. **In-app** alerts use fresh prices while the dashboard is open. Sign in and choose **Background** for up to ten separate alerts on one browser. Background checks sample prices every two minutes, so brief crossings can be missed. Queued deliveries can take longer.

## Derivatives and order flow

These pages use free public market data. Switch coins from either page to follow the same market across both views.

**Derivatives** uses the selected coin’s matching Gate USDT perpetual contract. If there is no match, the page marks the data unavailable. Funding is shown per settlement interval with up to 30 previous payments. Long/short ratios compare account counts. The live liquidation list shows individual reports received while connected. The 15-minute, 1-hour and 4-hour totals use completed exchange statistics, which can lag behind the stream. See [Gate futures streams](https://www.gate.com/docs/developers/futures/ws/en/) and [contract statistics](https://github.com/gateio/gateapi-python/blob/master/docs/ContractStat.md).

**Order flow** uses the nearest 5, 10 or 20 bids and asks from [Binance](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-streams.md#partial-book-depth-streams) or [Gate](https://www.gate.com/docs/developers/apiv4/ws/en/#limited-level-full-order-book-snapshot). The heatmap collects up to five minutes of snapshots while the market is open. Missing seconds stay blank. A delayed label identifies fallback snapshots. Fill estimates use only the visible levels and exclude fees. Cumulative volume delta (CVD) starts at zero for the selected sample of 50, 100 or 300 trades and adds buyer-initiated value minus seller-initiated value in USDT.

## Chart tools

- Choose **Indicators** on the overview, paper trading or strategy chart. Turn on SMA, EMA, Bollinger Bands, RSI or MACD. Change the SMA and EMA periods from 2 to 200 candles. An indicator needs enough candles before its first reading.
- Select a drawing tool. Click or tap a single price for a horizontal line, or choose two points for a trend line, rectangle, Fibonacci retracement or percentage measurement. Press Escape to cancel a draft. Use Undo, Redo, Hide or Clear to manage drawings.
- Expand the chart to fill the screen and press Escape to return. Zoom, jump to the latest candle, reset the view or use the camera to save a PNG. Indicator settings and up to 100 drawings per coin are stored in this browser, separately for guest mode and each account.

## Trading tools

Log in or sign up with [Supabase](supabase/README.md) to use Paper trading, Strategy tester and Trade journal. These tools stay locked until the app verifies a user. Prices and the rest of the dashboard remain public.

- **Market** opens a long or short at the current fresh quote. **Limit** buys at your limit or lower and sells at your limit or higher. An eligible limit can fill immediately. Pending orders and open positions each reserve their own margin. Canceling an order releases its margin.
- **Take profit and stop loss** are optional USDT prices. Above the chart, choose **New order** or select an existing position or pending limit by its number. Choose **Take profit** or **Stop loss** and click or tap a price on the main chart. The new-order selection fills the form. Hover over a valid price or enter it in the form to preview the estimated profit or loss in USDT and as a percentage of margin. Check the direction shown in the preview before choosing Long or Short. A waiting limit uses its limit price until filled. For an existing order, a valid click updates the selected level immediately. Use × to remove that level. You can adjust or clear them on each position. Orders are independent, even on the same coin. The chart marks executed buys and sells for the selected market. History records the exit reason.
- The simulator checks quotes while the app is running and you are signed in. Switching coins keeps other positions active. Closing the app or signing out pauses checks. Quotes can skip a level, so fills and exits use the first qualifying price the simulator observes. Losses are capped at the position margin. Fees, funding and slippage are excluded. No orders are sent to an exchange.
- Paper balances, open positions, pending orders, the last 100 closed trades and journal reviews sync to the signed-in account. A local copy supports retries after disconnection. If two devices changed the same version, download the backups before choosing which copy to keep. Review [what syncs](supabase/README.md#what-syncs) before clearing site data or resetting the account.

## Historical strategy tester

Sign in and open **Strategy tester**. Choose a market, interval and dates. The two dates are inclusive in UTC. Free accounts can test any supported strategy over up to three calendar months per run. For example, September 1 through November 30 is allowed. The upper bound is the three-month anniversary of the start date, exclusive, clamped to the end of shorter months. Premium is coming soon. Billing is off. A server-approved Premium account can use the full available archive.

Type the rules directly, choose an example or click **Copy prompt** and append your idea in the AI assistant of your choice. Paste the response into **Strategy rules**. Review **Rules to test** and the first position estimate before running.

```text
Go long when EMA(9) crosses above EMA(21) and RSI(14) is above 55.
Exit when EMA(9) crosses below EMA(21).
```

- The [parser](src/features/strategyText.ts) accepts English sentences, numbered lists, bullets and common Markdown formatting. Use one direction per run. For example, `If RSI drops below 30, go long. Sell when RSI is overbought or price < EMA(50).` An opposite order closes the position. The app sends no prompt to an AI service and never executes pasted code.
- Compare close, a number, EMA, SMA, RSI, highest or lowest using `>`, `<`, `>=`, `<=`, `crosses above` or `crosses below`. “Is below” tests a level, while “drops below” requires a crossing. Periods range from 2 to 500 candles. RSI defaults to 14. Oversold means below 30 and overbought means above 70. Highest and lowest use completed prior candles. Join up to eight comparisons each for entry and exit. AND takes priority over OR. Use parentheses to group alternatives. Separate comparison bullets imply AND.
- Try **With settings** or add a line like `ETH/USDT, 1h, Balance 5000 USDT, Risk 1%, SL 2%, TP 4%, Leverage 3x, Fee 0.1%`. Use **Apply settings** to move the values to the form. The app converts a percentage target into a reward multiple using the new or current stop. You can also use `R:R 1:2` instead of a target. Choose dates in the form. Unsupported instructions and conflicting settings block the run.
- Enter the starting balance in USDT. Risk per trade is a percentage of current equity before fees and gaps. Position value is equity × risk percentage ÷ stop percentage, limited by margin and fees. Changing leverage changes the position cap and simulated liquidation level. With a 2% stop and 1 to 3 risk/reward ratio the price target is 6% from entry. A 0.10% fee applies on entry and again on exit, each calculated on its own traded value.
- The [simulator](src/features/backtestEngine.ts) runs on the server, using closed candles and the next open for rule fills. Only the selected dates can create trades. Earlier candles can warm up indicators. It holds one position at a time. Stops take priority when both levels are crossed within one bar. Short positions and leverage are simulations on spot prices. Funding, maintenance margin and slippage are excluded. Intrabar exit timestamps use the closing time of the bar. The closing equity curve and all totals cover the full test. The review chart and table show up to the latest 1,200 candles and 1,200 trades respectively.
- [The server](src/features/runHistoricalTest.ts) checks the current user with Supabase Auth on every run, so sign-in requires connectivity. Premium is granted only when the administrator sets `app_metadata.plan` to `premium` for that user in a trusted admin environment. Other values default to Free. Never put admin credentials in the client. Users can sign out and back in to refresh the badge after a plan change. The server allows one active run per user, up to ten starts in a minute and six concurrent backtests per Node.js process.

### Maintaining local history

The [downloader](scripts/download-candles.mjs) reads [Binance's public monthly spot files](https://github.com/binance/binance-public-data) and verifies each published checksum. It checks every timestamp and price before writing the private [history directory](history/) and updating [the archive list](src/lib/archives.json). The 21 bundled markets cover December 2025 through November 2026. The tester also supports 388 more pairs via [indexed monthly archives](src/lib/historyIndex.json). The server downloads those ZIP files on demand, verifies their checksums, and keeps a bounded cache. A missing or corrupt file stops the test. The remaining 91 dashboard markets currently have no supported archive.

To add a market or replace its history, request the entire desired range of complete months. For example, run the following in the project root.

```sh
node scripts/download-candles.mjs SOLUSDT 2025-12 2026-11
```

To refresh all core pairs, run `node scripts/download-candles.mjs core 2025-12 2026-11`. Update the index with `node scripts/index-history.mjs 2026-11`. Replace the example dates with complete published months. Rebuild after reviewing the manifests and running tests. Keep data under `history/` outside `public`. Only the checked .csv.gz files ship.

## Read the indicators

- **Calendar scenarios** are [conditional examples](src/lib/calendarScenarios.ts). The public calendars supply scheduled dates. They do not supply market forecasts or outcomes. A single event can appear in both views because its effect depends on the result and how markets react. See the [Fed’s discussion of economic indicators](https://www.federalreserve.gov/newsevents/speech/bowman20260529a.htm) and [IMF research on crypto and US monetary policy](https://www.imf.org/en/publications/wp/issues/2023/08/04/the-crypto-cycle-and-us-monetary-policy-534834).
- **Historical probabilities** count how often BTC/USDT rose or fell in the hour after each type of release. Compare the last close before publication with the close one hour later using [Binance spot candles](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints). The [sample](src/lib/eventHistory.json) covers 2024 through December 19, 2026. Each release counts once in its category, including unchanged prices. Some releases [share a time](https://www.bea.gov/news/blog/2026-02-09/faster-release-personal-income-outlays-same-time-gdp). Other news may have affected prices. These frequencies cannot isolate an event’s effect or predict the next move.
- **News alerts** check for headlines about once a minute while the tab is visible and online. The first fetch stays quiet. A new bullish or bearish story can appear for 10 seconds. Click the headline to open the article, hover or focus to pause, or dismiss it with ×. The tab remembers recent links across refreshes. Publication and feed delays can affect delivery.
- **News labels** use [local headline rules](src/lib/newsTone.ts). They estimate the wording of the title and can miss context. Open the original article for details. A label does not predict a price move.

- **Market bias** gives each coin one vote. At least 400 markets need quotes no older than 90 seconds. If 55% or more rose, the reading is bullish. If 55% or more fell, it is bearish. Other splits are neutral.
- **Whale tracker and Unusual activity** use the 20 core Binance markets. The app calculates each eligible coin’s share of buyer-initiated USDT value and averages those percentages with equal weight. The remaining share is selling. Both pages show coverage, require at least three eligible coins and keep the reading independent of table filters. A smaller sample shows insufficient data. Expand the breakdown to see individual trades or markets.
- **Whale sentiment** covers the last 15 minutes of the available sample, with up to 100 large trades per market. The default minimum is 10,000 USDT. A reading needs five qualifying trades overall. At least 60% average buying is bullish and at least 60% selling is bearish. Other splits are neutral. Total USDT figures sum all fills and can differ in direction from the equal-weighted average. The public feed cannot identify individual traders.
- **Unusual activity** compares the last 20 trades with the 80 before them. Each coin needs 100 trades in 15 minutes with the latest within 90 seconds. At least 55% average buying is bullish and at least 55% average selling is bearish. Other splits are neutral. Individual flags require the selected share threshold and a rise of at least 15 percentage points in that side’s share of value. All eligible markets contribute to the average, including unflagged ones.
- **Signal** checks the last completed candle. Both directions require rising open interest, the number of outstanding perpetual contracts, and volume at least 1.2 times the previous 20 candles’ average. A bullish match needs a rising close above the 9-period exponential moving average, that average above the 21-period average, and a 14-period relative strength index of at least 55. A bearish match reverses the price and average tests and requires an index of 45 or below.

Missing or stale data can leave either list empty. BTC and USDT dominance show each asset’s share of total crypto market value as context. These readings describe observed conditions and cannot predict returns. See the [signal rules](src/features/signals.ts) and [sentiment calculations](src/features/sentiment.ts).

## Data and maintenance

[Binance and Gate](src/lib/useMarket.ts) provide public spot prices. [Gate and CoinLore](src/lib/signalSources.ts) provide perpetual open interest and global market context. Some coins lack a matching contract. Feed availability and latency depend on connectivity, region and provider limits. Check the [news and calendar sources](src/lib/briefing.ts) for release schedules.

To update event history, add verified publication dates and any time exceptions to the [history script](scripts/update-event-history.mjs) and run `node scripts/update-event-history.mjs`. Use the [Federal Reserve calendar](https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm), BLS calendars for [2024](https://www.bls.gov/schedule/2024/home.htm), [2025](https://www.bls.gov/schedule/2025/home.htm) and [2026](https://www.bls.gov/schedule/2026/home.htm), and BEA schedules for [2024](https://www.bea.gov/sites/default/files/2024-06/2024-News-Release-Schedule.pdf), [2025](https://www.bea.gov/news/schedule/full-2025) and [2026](https://www.bea.gov/news/schedule/full). The script accounts for US daylight saving time, requires complete candles and only writes the snapshot after all requests succeed. The UI requires at least 12 observations per type. When extending the period, update the dates shown in the calendar and this guide.

The [catalog](src/lib/assets.json) covers selected USDT pairs. To refresh it, run `node scripts/update-assets.mjs`. The [script](scripts/update-assets.mjs) checks exchange listings and CoinPaprika metadata. Review the catalog changes and run `npm test` before publishing.

| Command | Purpose |
| --- | --- |
| `npm test` | Check calculations, simulations and catalog consistency. |
| `npm run lint` | Check code quality. |
| `npm run build` | Create a production build and check TypeScript. |
| `npm start` | Serve the production build locally. |

## Optional configuration

- To enable **login, signup and watchlist sync**, follow the [Supabase setup guide](supabase/README.md) and apply [watchlists](supabase/watchlist.sql), [paper sync](supabase/trading-sync.sql), optional push, then [signup agreements](supabase/signup-agreement.sql). New users must accept the crypto risk disclosure. Watchlists sync between devices. Use the public project URL and publishable key in `.env.local` and restart the server.
- For **search visibility**, set `SITE_URL` to the full public HTTPS origin before building. The app can also use `VERCEL_PROJECT_PRODUCTION_URL`. Without an origin, canonical links are omitted and the sitemap stays empty. Personal workspace pages, login and signup remain excluded from indexing. See [page metadata](src/lib/site.ts) and [sitemap](src/app/sitemap.ts).
