/** Per-market outcomes are stored once per side. Rates are pooled by trade,
 * never averaged across markets with different sample sizes. */
export type Summary = {
  count: number;
  gross: number;
  worst: number | null;
  best: number | null;
  wins: number[];
};
export type Side = "both" | "long" | "short";
export type Breakdown = {
  symbol: string;
  minutes: number;
  period: string;
  rule: string;
  long: Summary;
  short: Summary;
};

export function signalStats(rows: Breakdown[], side: Side, costs: number[], cost: number) {
  const price = costs.indexOf(cost);
  const noCost = costs.indexOf(0);
  if (price < 0 || noCost < 0) throw Error("Unmeasured cost preset");
  let count = 0, hits = 0, wins = 0, gross = 0, best = -Infinity, worst = Infinity;
  const markets = new Set<string>();
  for (const row of rows) {
    const values = side === "both" ? [row.long, row.short] : [row[side]];
    for (const sample of values) {
      if (sample.count <= 0) continue;
      markets.add(row.symbol);
      count += sample.count;
      gross += sample.gross;
      wins += sample.wins[price];
      hits += sample.wins[noCost];
      if (sample.worst !== null) worst = Math.min(worst, sample.worst);
      if (sample.best !== null) best = Math.max(best, sample.best);
    }
  }
  return {
    count, hits, wins, markets: markets.size,
    direction: count ? 100 * hits / count : null,
    profitable: count ? 100 * wins / count : null,
    grossBps: count ? gross / count : null,
    netBps: count ? gross / count - cost : null,
    bestBps: Number.isFinite(best) ? best - cost : null,
    worstBps: Number.isFinite(worst) ? worst - cost : null,
  };
}

export function signalEvidence(rows: Breakdown[], side: Side, costs: number[], cost: number) {
  const earlier = signalStats(rows.filter((r) => r.period === "earlier"), side, costs, cost);
  const later = signalStats(rows.filter((r) => r.period === "later"), side, costs, cost);
  return { earlier, later };
}

export function evidenceCaution(earlier: number | null, later: number | null, smallest: number) {
  if (!smallest || earlier === null || later === null) return "No comparison";
  if (smallest < 100) return "Small sample";
  if (earlier <= 0 && later <= 0) return "No net gain";
  if (earlier <= 0 || later <= 0) return "Mixed results";
  return "Positive in both";
}

export function checkCaution(samples: {count:number;netBps:number|null}[]) {
  if (!samples.length || samples.some(r=>!r.count || r.netBps === null || !Number.isFinite(r.netBps)))
    return {title:"No comparison",reason:"At least one period had no qualifying cases."};
  const positive=samples.filter(r=>(r.netBps ?? 0)>0).length;
  const thin=samples.some(r=>r.count<100);
  const reason = positive === samples.length
    ? "The average was positive after costs in every period. Future results may differ."
    : positive
      ? "Average returns after costs were positive in "+positive+" of "+samples.length+" periods."
      : "Average returns after costs were zero or negative in every period.";
  return {
    title: thin?"Small sample":positive===samples.length?"Positive in all periods":positive?"Mixed results":"No net gain",
    reason: reason + (thin?" One period has fewer than 100 cases. A single move can skew the average.":""),
  };
}
