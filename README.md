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
| Overview | Check the active trading sessions, 4h and 24h market bias, trade meter, overall liquidity and the selected pair’s order book. |
| Signal | Compare 5m, 15m and 1h price trends with the stricter signal checks. Filter the 500-market scan for breakouts and breakdowns. |
| Scalp radar | Scan eligible top-50 markets for 5m setups. Choose 1:2 or 1:3 and review a simulated order. |
| Scalp replay | Compare historical results by market, activity, ratio and exit rule. Export eleven intervals from five minutes to one day. |
| Market rotation | Compare 24-hour moves against BTC and see which markets are gaining or losing ground. |
| Heatmap | View the top 30, top 100, all markets or your watchlist. Size tiles by volume or give each coin the same space. |
| Compare | Plot percentage changes for up to four coins over 24 hours, 7, 30 or 90 days. Export the data as CSV. |
| Watchlist | Star a coin to save it locally as a guest or sync it when signed in. |
| Risk planner | Set an entry, stop and target to estimate position size, potential loss and reward before a simulated trade. |
| Strategy tester | Save trading rules and test against verified archives. Compare two runs, inspect drawdown, and measure returns against holding the coin. |
| Paper trading | Choose a starting balance and place multiple market and limit orders. New simulations start at 20× leverage. Adjust the slider from 1× to 50×. |
| Trade journal | Open Summary to review patterns and costs. Inspect the last 100 closed paper trades, net ROI on margin, trading fees, funding, planned risk/reward and realized R. Add notes or tags and export a CSV. |
| Leaderboard | Opt into a ranked paper account when shared rankings are enabled. Rank is based on net realized profit in USDT. |
| Derivatives | Compare overall positioning, buy and sell volume and liquidations across 20 Gate perpetuals. Inspect individual contracts and funding history. |
| Market news | Filter by Bullish or Bearish, then search by coin or publisher. All news includes mixed and neutral stories. |
| Event calendar | Compare bullish and bearish scenarios for scheduled US releases in UTC alongside historical BTC moves. |

The dashboard remembers your market, chart interval, sidebar and news preferences in this browser. The bell opens price alerts. You can keep 50 active alerts and 100 recent triggers per profile in this browser. **In-app** alerts use fresh prices while the dashboard is open. Sign in and choose **Background** for up to ten separate alerts on one browser. Background checks sample prices every two minutes, so brief crossings can be missed. Queued deliveries can take longer.

## Derivatives

Switch markets to inspect the selected contract alongside the market-wide readings.

**Overall derivatives** covers Coinframe’s 20 core Gate USDT perpetuals. It uses a shared completed UTC minute at most five minutes old. The 15m, 1h and 4h windows exclude contracts with missing data. Long account shares and taker buy shares are averaged equally per market. Liquidation amounts and open interest are summed in USDT. Open interest uses the same contracts at both endpoints and is shown for context. The panel explains coverage and lists the individual markets in order of liquidation volume. See [Gate contract statistics](https://www.gate.com/docs/developers/apiv4/en/futures/#futures-statistics).

The descriptive bias requires 15 markets, at least 60% moving the same way, and at least two confirming indicators with more confirmations than disagreements. All accounts and top trader accounts each count at a 55% split. Taker flow counts at 52%. Liquidations need at least 10,000 USDT and 60% on one side, with short liquidations indicating buy pressure and long liquidations indicating sell pressure. Taker flow or liquidations must confirm. The label describes current conditions and has no verified predictive accuracy.

**Contract details** use the selected coin’s matching Gate USDT perpetual contract. If there is no match, the page marks the data unavailable. Funding is shown per settlement interval with up to 30 previous payments. Long/short ratios compare account counts. The live liquidation list shows individual reports received while connected. The 15-minute, 1-hour and 4-hour totals use completed exchange statistics, which can lag behind the stream. See [Gate futures streams](https://www.gate.com/docs/developers/futures/ws/en/) and [contract statistics](https://github.com/gateio/gateapi-python/blob/master/docs/ContractStat.md).

## Scalp radar and replay

[Scalp radar](src/features/ScalpRadar.tsx) checks completed candles after every five-minute close. It verifies the current top 50 by market cap. Stablecoins and unverified markets stay visible with an explanation. **Selective** is the default. It checks direction, volatility, turnover and recent price action. **Focused** keeps high-activity setups and **All setups** shows every original trigger. All three use the same prices and risk settings. The [validation report](reports/README.md) includes hit rates, costs, trade counts and uncertainty.

- The default risk/reward is **1:2**. Choose **1:3** to see the alternative take profit and matching history. The selected ratio and entry filter persist when you refresh or switch between Radar and Replay. Each target includes modeled fees and slippage. Funding, gaps and actual execution can change the outcome.
- **Accept trade** opens a paper order review. Change margin or choose 1–50× leverage before submitting. If the entry moves, the original stop stays fixed. The ticket recalculates the target at the selected ratio and requires a new confirmation. A signal can be accepted once per market per five-minute candle.
- An open position has **no timer**. It stays open until a manual close, TP, SL or liquidation. Coinframe must be running and receiving prices for automatic exits. Editing a new order cannot resize a filled position.
- [Scalp replay](src/features/ScalpReplay.tsx) defaults to TP or SL. The six-bar option only changes the historical comparison. Unresolved trades have no recorded exit and are excluded from rates. See [methods, limitations and reports](reports/README.md).

## Chart tools

- Choose **Indicators** on the overview, paper trading or strategy chart. Turn on SMA, EMA, Bollinger Bands, RSI or MACD. Change the SMA and EMA periods from 2 to 200 candles. An indicator needs enough candles before its first reading.
- Select a drawing tool. Click or tap a single price for a horizontal line, or choose two points for a trend line, rectangle, Fibonacci retracement or percentage measurement. Press Escape to cancel a draft. Use Undo, Redo, Hide or Clear to manage drawings.
- Select **Long position** or **Short position** and pick an entry, stop and target in that order. The colored areas show the price risk and reward before fees. These drawings never place an order.
- On the overview and paper charts, **Details** explains the selected timeframe. A bullish close is above EMA 9 with EMA 9 above EMA 21. Bearish reverses those comparisons. Other readings are sideways. A close outside the prior 20 candles marks a breakout above or breakdown below. The developing candle is excluded. Volume is relative to the prior 20 bars. The Signal page adds its own momentum, activity and open interest checks.
- Expand the chart to fill the screen and press Escape to return. Zoom, jump to the latest candle, reset the view or use the camera to save a PNG. Indicator settings and up to 100 drawings per coin are stored in this browser, separately for guest mode and each account.

## Trading tools

Log in or sign up with [Supabase](supabase/README.md) to use Paper trading, Strategy tester and Trade journal. These tools stay locked until the app verifies a user. Prices and the rest of the dashboard remain public.

- **Market** opens a long or short at the current fresh quote. **Limit** buys at your limit or lower and sells at your limit or higher. An eligible limit can fill immediately. Pending orders and open positions each reserve their own margin. Canceling an order releases its margin.
- A new long against a bearish chart or short against a bullish chart asks for confirmation at order placement. Cancel leaves the wallet unchanged. The warning uses the current interval and the last closed candle. Sideways or unavailable data produces no direction warning. A pending limit can fill later under different conditions.
- **Take profit and stop loss** are optional USDT prices. Select **New order** or an existing position or pending limit by ID. Use the TP or SL control and tap the chart, drag a handle or enter an exact price and choose **Set price**. Escape cancels the draft. Use × to clear the selected exit. P&L estimates include configured fees and recorded funding. Each order has independent exits, even on the same pair.
- **Trading fees** default to editable [Binance USDⓈ-M examples](https://www.binance.com/en/blog/futures/421499824684902239) of 0.02% maker and 0.05% taker. Resting limits use the maker rate. Market orders, immediately filled limits and exits use the taker rate. Fees apply to the leveraged value at each fill. Account tiers and discounts can differ.
- **Funding** on new trades uses verified Binance USDT perpetual settlements after entry, with up to 100 recent records per contract. Each charge or credit uses the position quantity, settlement mark and signed rate. A positive rate charges longs and credits shorts. A settlement that exhausts isolated margin closes the position. If the Binance feed is missing, a Gate estimate may appear for reference only. Incomplete coverage is flagged in the journal. Closed trades are never repriced.
- **Journal** net ROI divides net P&L by posted margin. The initial stop and target determine planned risk and reward at entry. Realized R divides net P&L by the original risk. Moving a stop later leaves the plan unchanged. Missing values on older trades stay unavailable.
- The simulator checks spot quotes while the app is running and you are signed in. Switching coins keeps other positions active. Closing the app or signing out pauses quote checks. Fills and exits use the first qualifying quote the simulator observes. Losses are capped at the position margin. Slippage and exchange maintenance margin are excluded. No orders are sent to an exchange.
- **Ranked paper trading** starts each participant at 500 virtual USDT. To adjust the starting balance, first confirm leaving the leaderboard. This clears open positions, pending orders and the rank, restores the previous demo balance and keeps journal history. Shared rankings are enabled in production. For a separate installation, follow the [database setup](supabase/README.md#paper-trading-leaderboard) and set `NEXT_PUBLIC_PAPER_LEADERBOARD=1` before building.
- **Adjust funds** changes the starting balance from 1 to 10,000,000 virtual USDT, with up to two decimals. Realized profit or loss still applies. The preview checks that the new balance covers losses and reserved margin. Open positions, pending orders and trade reviews stay in place. **Reset account** is separate and clears the trading history, restoring 10,000 USDT.
- Paper balances, open positions, pending orders, the last 100 closed trades and journal reviews sync to the signed-in account. A local copy supports retries after disconnection. If two devices changed the same version, download the backups before choosing which copy to keep. Review [what syncs](supabase/README.md#what-syncs) before clearing site data or resetting the account.

## Historical strategy tester

Sign in and open **Strategy tester**. Choose a market, interval and dates. The two dates are inclusive in UTC. Free accounts can test any supported strategy over up to three calendar months per run. For example, September 1 through November 30 is allowed. The upper bound is the three-month anniversary of the start date, exclusive, clamped to the end of shorter months. Premium is coming soon. Billing is off. A server-approved Premium account can use the full available archive.

The **Validation** tab runs the first 70% and last 30% separately with fresh capital, then tests the full range with fees increased by 0.02 percentage points and slippage increased by 2 basis points, up to the input limits. **Maximum candles per trade** defaults to zero and only affects strategy simulations.

Type the rules directly, choose an example or click **Copy prompt** and append your idea in the AI assistant of your choice. Paste the response into **Strategy rules**. Review **Rules to test** and the first position estimate before running.

```text
Go long when EMA(9) crosses above EMA(21) and RSI(14) is above 55.
Exit when EMA(9) crosses below EMA(21).
```

- The [parser](src/features/strategyText.ts) accepts English sentences, numbered lists, bullets and common Markdown formatting. Use one direction per run. For example, `If RSI drops below 30, go long. Sell when RSI is overbought or price < EMA(50).` An opposite order closes the position. The app sends no prompt to an AI service and never executes pasted code.
- Compare open, high, low, close, volume, a number, EMA, SMA, RSI, ATR, volumeSMA, highest or lowest using `>`, `<`, `>=`, `<=`, `crosses above` or `crosses below`. “Is below” tests a level, while “drops below” requires a crossing. Periods range from 2 to 500 candles. RSI defaults to 14. Oversold means below 30 and overbought means above 70. Highest and lowest use completed prior candles. Join up to eight comparisons each for entry and exit. AND takes priority over OR. Use parentheses to group alternatives. Separate comparison bullets imply AND.
- Volume is in base units. Compare it to a number or a volume moving average. For example, `Go long when close > highest(20) and volume > volumeSMA(20). Exit when close < EMA(10).` The volume average includes the latest complete candle. ATR uses Wilder smoothing in price units. The tester checks that indicators have enough time to generate a signal before the last fill.
- Try **With settings** or add a line like `ETH/USDT, 1h, Balance 5000 USDT, Risk 1%, SL 2%, TP 4%, Leverage 3x, Fee 0.1%`. Use **Apply settings** to move the values to the form. The app converts a percentage target into a reward multiple using the new or current stop. You can also use `R:R 1:2` instead of a target. Choose dates in the form. Unsupported instructions and conflicting settings block the run.
- Enter the starting balance in USDT. Risk per trade is a percentage of current equity before fees and gaps. Position value is equity × risk percentage ÷ stop percentage, limited by margin and fees. Changing leverage changes the position cap and simulated liquidation level. With a 2% stop and 1 to 3 risk/reward ratio the price target is 6% from entry. A 0.10% fee applies on entry and again on exit, each calculated on its own traded value.
- The [simulator](src/features/backtestEngine.ts) runs on the server, using closed candles and the next open for rule fills. Only the selected dates can create trades. Earlier candles can warm up indicators. It holds one position at a time. Stops take priority when both levels are crossed within one bar. Short positions and leverage are simulations on spot prices. Market fills use optional adverse slippage (0 to 100 whole basis points, default 0). Profit targets use the limit price. Entry and exit prices already include modeled slippage, so the report does not subtract it again. Funding and maintenance margin are excluded. Intrabar exit timestamps use the closing time of the bar. The closing equity curve and all totals cover the full test. The review chart and table show up to the latest 1,200 candles and 1,200 trades respectively.
- Save up to 24 named strategies per account in the current browser. These contain rules and settings. Two completed runs remain available for comparison while the tester is open. Use **Previous period** or **Next period** to test a new window without overlapping the old one. Full calendar months stay aligned to month boundaries. Custom windows keep their day count. Every run has its own account and date checks.
- The buy-and-hold benchmark invests the starting balance at the first open with no leverage and sells at the last close. Both market fills include the selected fees and slippage. Use the equity or drawdown chart to inspect sampled times. Monthly results assign each completed trade to its UTC exit candle. The summary and JSON cover the entire run. The CSV contains the filtered portion of the most recent 1,200 trades.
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
- **Signal** shows alignment when the selected interval and at least one other agree and no interval has an opposing price trend. Momentum checks the last completed candle. Both directions require rising open interest, the number of outstanding perpetual contracts, and volume at least 1.2 times the previous 20 candles’ average. A bullish match needs a rising close above the 9-period exponential moving average, that average above the 21-period average, and a 14-period relative strength index of at least 55. A bearish match reverses the price and average tests and requires an index of 45 or below.

- **Failed breaks** are a separate price and volume filter. A single side of the previous 20-bar range must be breached, with a close back inside, a candle body pointing inward, a finish in the corresponding outer third of the candle and at least 1.2 times average volume. Open interest is optional here. EMA distance measures the gap to EMA 9 in units of the previous 14 bars’ mean true range.
- **Breakouts** add two checks. The close must exceed the previous 20 highs or fall below the previous 20 lows, in the signal direction. Wilder's 14-period ADX must exceed 25 with the directional indicators aligned. The scanner and coin details use the same closed candles. The count shows core rules met and never estimates a probability of success.
- The **trade meter** compares 4h and 24h changes across at least 400 fresh pairs. A directional reading needs 60% agreement across both periods and confirmation from at least 60% of a minimum of 18 core pairs, including BTC and ETH. Core moves must reach 0.25% over 4h and 0.50% over 24h. Overall liquidity must be Moderate or High. The gauge shows the percentage rising across both periods minus the percentage falling across both.
- Run `node scripts/meter-replay.mjs` to replay the core rule. From December 2025 through November 2026 it matched the next 4h direction of the equal-weight basket in 200 of 463 calls (43.2%). The archive lacks complete breadth and order books. The full meter has no verified predictive accuracy.
- **Overall liquidity** combines depth and uses the median spread of at least 15 fresh Binance books from the 20 core USDT pairs. A majority of High or Low ratings determines the overall grade, otherwise it is Moderate.
- **Liquidity** uses the selected spot market and up to the best 20 levels per side within ±0.10% of the midpoint. High means at least 50,000 USDT on each side with a spread of at most 2 basis points. Moderate requires 5,000 USDT on each side with a spread of at most 10 basis points. Other valid books show Low. These are display thresholds for visible orders only. Hidden or deeper liquidity is unknown, and quotes can disappear.

Run `node scripts/signal-replay.mjs 10 both` to compare nine price and volume rules across 21 spot markets. Append `--write` to refresh the local report. The replay enters at the next open, exits after three candles, skips overlapping trades for the same rule, market and interval, and assumes 0.10% round-trip costs. The two samples span December 2025 through August 2026 and September through November 2026.

The [follow-up replay](scripts/check-signal-replay.mjs) covers December 1–24, 2026. For example, the hourly Deep sweep rule matched 24 of 53 directions in that period and averaged −1.40% after costs. Results can change across periods. The archives lack historical open interest, so this replay cannot measure the full live signal.

Missing or stale data can leave either list empty. BTC and USDT dominance show each asset’s share of total crypto market value as context. These readings describe observed conditions and cannot predict returns. See the [signal rules](src/features/signals.ts) and [sentiment calculations](src/features/sentiment.ts).

## Data and maintenance

The [spot feed](src/lib/useMarket.ts) prefers Binance, then Bybit, then Gate for supported pairs with fresh quotes. The overview labels the displayed venue. A backup display quote cannot trigger an order, a price alert or a signal for a different venue. The [signal sources](src/lib/signalSources.ts) match open interest to a compatible contract. Some markets have no suitable contract. Check the [news and calendar sources](src/lib/briefing.ts) for release schedules.

### Live updates and latency

- Price alerts, open paper positions and interactive market views activate the spot feed. Historical comparisons can run from bundled data. The selected chart updates independently from the market table. The order engine receives individual eligible price updates even when the screen batches them into one frame.

- The server reuses [public exchange connections](src/lib/exchangeHttp.mjs) across refreshes when possible. Idle connections expire, and a cold server needs a new connection. The pool sends no background requests. Environments that specify a proxy keep their own HTTP routing.
- Recent trades, quotes and the selected Binance candle share one connection. The latest price updates independently of the full market table. A periodic HTTP request checks the candle history, with more frequent repairs if streaming stops. The chart keeps confirmed closes when an earlier request finishes late.
- The chart cache is local to a browser tab and keyed by exchange, coin and timeframe. A quick switch back can reuse an in-flight request or a recent snapshot. Signal only reuses history that covers all required closed candles. Its market scan retries missing data and recalculates at each new candle.
- For consecutive intervals, [Signal](src/lib/signalWindow.ts) can request four bars and compare overlapping prices and volumes before rebuilding the 119-bar analysis window. Skipped intervals or mismatches trigger a complete download. Every twelfth interval starts with a full history. This saves bandwidth on a warm server or an open tab. A cold server still requests the complete history.
- The connection button shows the selected pair's median event-to-browser delay. Open **Spot connections** for each exchange's median and p95. The [timing window](src/lib/feedTiming.ts) includes at most 31 events from the last 30 seconds. The median needs three recent events, and p95 needs 20. It excludes snapshots, heartbeats and rendering time. If clock calibration fails, timing stays blank. The 80 ms goal depends on the exchange and network.
- Signal checks one [verified Bybit perpetual](src/lib/interest.ts) for the selected market when the main open interest response is slow or incomplete. ASTR has a verified linear contract even though its spot chart uses Binance. Keep contract and spot eligibility separate. When reviewing the map, check [instrument identity, trading status and quantity step](https://bybit-exchange.github.io/docs/v5/market/instrument) and [open interest units](https://bybit-exchange.github.io/docs/v5/market/open-interest). Exclude unverified identities and scaled denominations.
- The [Bybit client](src/lib/bybitPublic.ts) uses public V5 data without API keys. In supported regions, a [Netlify Edge Function](netlify/edge-functions/bybit.js) handles explicit Bybit snapshot URLs. The main server skips Bybit in US and mainland China function regions. Keep the edge function in the deployment. Check [Bybit's API guidance](https://bybit-exchange.github.io/docs/v5/guide) and [rate limits](https://bybit-exchange.github.io/docs/v5/rate-limit) when reviewing availability. A denial or throttle pauses further Bybit HTTP requests in the same runtime.
- Run `node --test tests/bybitMarket.test.mjs tests/exchangeHttp.test.mjs tests/marketLive.test.mjs tests/marketLatency.test.mjs tests/signalLatency.test.mjs tests/signalScan.test.mjs` to check stream handling, fallback selection and scan freshness locally.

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
