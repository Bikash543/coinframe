# Scalp Radar results

[Open the local comparison](http://localhost:3000/scalp-replay?view=timeframes) or download the [full results](radar-timeframes.csv). The live scanner runs on 5-minute candles. All longer intervals on this page are historical simulations.

**What counts as a hit?** The price reached take profit (TP) before stop loss (SL). The denominator includes only setups with a recorded exit. The mean is the arithmetic average return per resolved setup at 1× after modeled execution costs. These are separate simulated entries that can overlap, so the mean does not describe a portfolio return or a prediction.

## Selective 5-minute entries

Radar now starts in **Selective**. Switch to **All setups** to see the original triggers, or **Focused** for the older activity filter. The filters share each original setup’s direction, time, entry, stop and target. Both ratios apply the same entry filter. The 1:2 and 1:3 targets include modeled costs.

Between September 1 and November 30, 2026, Selective kept **535 of 52,938** original setups (1.01%). The filtered entries spanned 22 of the 36 eligible markets and 86 of 91 calendar days. All 535 reached a stop or target within the archive. The target hit rate improved in this sample, but the average trade still lost money after costs.

| 5m sample | TP first at 1:2 | Mean net | Median exit | TP first at 1:3 | Mean net | Median exit |
|---|---:|---:|---:|---:|---:|---:|
| All | 13,468/52,902 (25.46%) | −0.130% | 45m | 10,285/52,877 (19.45%) | −0.123% | 55m |
| Focused | 378/1,418 (26.66%) | −0.133% | 20m | 272/1,418 (19.18%) | −0.162% | 25m |
| Selective | 158/535 (29.53%) | −0.089% | 4h 55m | 131/535 (24.49%) | −0.043% | 5h 40m |

**How reliable was the change?** The gains of 4.07 and 5.04 percentage points have approximate 95% ranges of −2.42 to +10.56 points and −1.21 to +11.33 points, respectively. Both ranges include zero. We resampled 91 whole UTC entry days with replacement 5,000 times, using the same dates for the two samples in each draw, including dates without entries. This accounts for clustering within days. Dependence across days, selection of the universe, rule exploration and changing conditions remain sources of uncertainty.

**Where did signals come from?** The screen retained 380 longs and 155 shorts. TRX contributed 190 entries. Removing TRX leaves 345 setups, with 32.75% and 26.09% hitting target and mean returns of −0.063% and −0.031%. No filtered 5m entries or exits had zero recorded volume in this test. The long and short samples had very different holding periods. A five-minute decision interval can produce trades lasting several hours.

### Entry conditions

The [same implementation](../src/lib/scalp.ts) runs in the live scanner and in the archive replay. It checks every original trigger and retains the original repeat suppression, even when a previous trigger failed the new filter. The latest close must be at least the open 48 bars ago for longs and at most that open for shorts. Average turnover is estimated by multiplying the mean base volume of 48 completed bars by the reference entry price. ATR is the average true range of the last 14 completed bars, divided by the most recent close for the percentage checks.

| Side | ATR | Mean turnover per bar | Additional conditions |
|---|---|---|---|
| Long | Below 0.08% | At least 50,000 USDT | Three-bar mean range and volume each meet or exceed their 48-bar means. |
| Short | 0.50% through 1.00% | At least 250,000 USDT | The decline over 24 bars is at most 2 ATR. The last lower wick is at most 0.3 ATR. |

The entry rules were explored on December 2024 through November 2025 and refined using December 2025 through August 2026. We fixed them before scoring the filtered results on the other dates. The earlier app’s unfiltered aggregate results for some later periods were already known. Treat this as a retrospective comparison. The filter was designed for 5-minute entries. Applying it to longer bars uses the same bar counts and turnover per bar and is exploratory.

### Separate checks at 5 minutes

| Period | Markets | Filtered setups | 1:2 hit rate, all → selective | 1:2 mean net | 1:3 hit rate, all → selective | 1:3 mean net |
|---|---:|---:|---:|---:|---:|---:|
| Dec 2023 – Nov 2024 | 20 | 1,666 | 26.36% → 30.07% | −0.078% | 19.86% → 22.63% | −0.092% |
| Sep – Nov 2026 | 36 | 535 | 25.46% → 29.53% | −0.089% | 19.45% → 24.49% | −0.043% |
| Dec 1–26, 2026 | 20 | 30 | 27.94% → 33.33% | −0.092% | 21.30% → 23.33% | −0.136% |

The later check is small. Only 10 of 30 and 7 of 30 trades won, and the filter produced worse mean returns than the full sample. The December 1–24 check in the app overlaps the December 1–26 check. Both have the same 30 filtered signals. The app’s one-year comparison covers December 2025 through November 2026 and includes months used during development. Avoid adding overlapping periods together.

[Selective timeframes](radar-selective.csv) · [Selective markets](radar-selective-markets.csv) · [Selective groups](radar-selective-groups.csv) · [5-minute checks and uncertainty](radar-validation.csv) · [Validation by market](radar-validation-markets.csv)

## All setups, September 1 through November 30, 2026

The table uses the full eligible group and follows price until TP or SL. Each cell with counts shows targets divided by resolved setups. See the CSV for unresolved counts and uncertainty intervals.

| Interval | 1:2 hits | 1:2 mean | 1:3 hits | 1:3 mean |
|---|---:|---:|---:|---:|
| 5m | 13,468/52,902 (25.46%) | -0.130% | 10,285/52,877 (19.45%) | -0.123% |
| 15m | 5,075/17,560 (28.90%) | -0.088% | 4,004/17,545 (22.82%) | -0.053% |
| 30m | 2,460/8,182 (30.07%) | -0.078% | 1,952/8,178 (23.87%) | -0.029% |
| 1h | 1,148/3,533 (32.49%) | +0.007% | 875/3,530 (24.79%) | +0.037% |
| 2h | 417/1,203 (34.66%) | +0.083% | 304/1,202 (25.29%) | +0.059% |
| 3h | 145/516 (28.10%) | -0.267% | 104/516 (20.16%) | -0.291% |
| 4h | 84/312 (26.92%) | -0.249% | 62/311 (19.94%) | -0.231% |
| 6h | 44/137 (32.12%) | -0.012% | 33/136 (24.26%) | +0.029% |
| 8h | 21/74 (28.38%) | -0.256% | 13/73 (17.81%) | -0.433% |
| 12h | 9/25 (36.00%) | +0.066% | 7/24 (29.17%) | +0.148% |
| 1d | 1/4 (25.00%) | -0.431% | 0/4 (0.00%) | -1.597% |

The 5-minute test left 36 setups unresolved at 1:2 and 61 at 1:3. Its average return was negative at both ratios. The 2-hour results were positive in this sample. The December 2025 through November 2026 comparison on 20 markets averaged **−0.048%** at 1:2 and **−0.114%** at 1:3 for the same interval. The periods overlap and cover different markets. There is no consistent edge established here. In particular, the 12-hour and daily samples are too small to draw a conclusion.

## How the replay works

- **Selection.** The [frozen ranking](../scripts/radar-universe.json) uses the [CoinLore](https://www.coinlore.com/cryptocurrency-data-api) top 50 as of December 26, 2026 at 12:21 UTC. 36 markets qualified after exclusions. There are no replacements from below rank 50. Using a later market cap ranking can favor survivors. The live list changes over time.
- **Data.** The source is five-minute spot history from [Binance](https://github.com/binance/binance-public-data) and [Gate](https://www.gate.com/developer/historical_quotes). HYPE starts in October. The year and December 1–24 checks use a 20-market subset with matching archives. Only continuous, fully closed UTC candles count. The December check uses older prices only to warm up the indicators.
- **Signal.** Each entry uses 48 closed bars for the EMA trend, 12-bar breakout or EMA reclaim, volume filter and 14-bar average true range (ATR). The previous five potential entries are checked for a repeat in the same direction and pattern. Entry is at the next open. A gap above 0.3% cancels the signal. See the [exact rules](../src/lib/scalp.ts).
- **Risk.** The stop distance is the larger of 1.2 × ATR and 0.35% of entry. The target solves for a modeled net gain of two or three times the modeled stop loss. Each side includes a 0.05% fee and 0.01% adverse slippage. A live paper order with a changed quote keeps the original stop, recalculates the target and requires confirmation. The replay excludes funding, liquidation, capital limits and manual exits. Gaps can change realized risk.
- **Exits.** Both ratios use the same eligible entries. Every entry must have six consecutive future bars available so the six-bar comparison and unrestricted replay use the same sample. No price from those bars other than the entry open is used to select a setup. Exits follow the underlying five-minute bars. A gap through a stop fills at the open. A gap through the target fills at the target. If both levels are touched in a bar and the open does not establish which came first, the stop takes priority.
- **Missing exits.** The default `levels` run follows the position until TP, SL, a data gap or the sample end. The latter two cases are unresolved when neither level has been hit. The optional `window` comparison values remaining positions at the sixth bar's close. That time limit only applies to this historical comparison. Open paper positions have no time limit.
- **Focused filter.** This exploratory subset requires ATR of at least 0.2% of price, average range over the last three bars at least twice the 48-bar average and average volume at least 1.5 times the 48-bar average. The filter was developed on earlier data under a different reward setting. Compare with [all setups](radar-timeframes.csv) before interpreting [Focused results](radar-focused.csv).
- **Uncertainty.** The [Wilson intervals](https://www.itl.nist.gov/div898/handbook/prc/section2/prc241.htm) are descriptive. Trades cluster by time and market, which can make these intervals too narrow. The CSV includes the busiest entry time and a check excluding its entire UTC date. The app shows counts for small samples and suppresses probability estimates below 30 resolved setups.

## Files and reproduction

[By market](radar-markets.csv) · [By signal group](radar-groups.csv) · [Focused markets](radar-focused-markets.csv) · [Focused groups](radar-focused-groups.csv) · [5-minute results by month](radar-5m-months.csv)

Run from the project root using Node.js 24 and the installed project dependencies. The first, third and fifth commands may download public archives into the ignored `.qa` directory. The other commands work offline. Regeneration overwrites the local replay files and report tables.

```sh
node scripts/prepare-scalp.mjs
node scripts/build-scalp.mjs
node scripts/check-signal-replay.mjs --download
node scripts/radar-timeframes.mjs
node scripts/radar-validation.mjs --download
node --test tests/scalp.test.mjs tests/scalpTrade.test.mjs tests/scalpRoute.test.mjs tests/radarTimeframes.test.mjs
```

The validation script reads 520 additional Binance month and day archives for the earlier periods and the last two days of the December check. It verifies [pinned hashes](../scripts/radar-validation-hashes.json) and can be rerun offline without `--download` once the cache is populated. Its `long` and `short` rows split the Selective sample, and `liquidPrints` excludes trades with a zero-volume entry or exit. The `target_change` and `net_change` columns compare Selective with All setups in percentage points.

The report builder validates archive hashes and checks the recent five-minute rows against the shipped per-market replays. The app loads the [generated summary](../src/features/radarTimeframes.json) when you open the comparison.
