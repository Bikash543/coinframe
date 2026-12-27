const dayOf = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const round = (n) => Number(n.toFixed(6));
// Resample complete UTC entry dates as paired clusters, including dates
// without a setup. The two ratios reuse the same deterministic draws.
// The intervals allow same-day dependence but cannot address regime shifts.
export function differences(rows, start, end) {
  const calendar = Array.from({ length: (end - start) / 86400 }, (_, i) => dayOf(start + i * 86400));
  const byDay = new Map(calendar.map((day) => [day, [0, 0, 0, 0, 0, 0]]));
  for (const row of rows) {
    if (row[7] === "Unresolved") continue;
    const day = byDay.get(dayOf(row[0]));
    day[0]++;
    day[1] += Number(row[7] === "Target");
    day[2] += row[10];
    if (row[13]) {
      day[3]++;
      day[4] += Number(row[7] === "Target");
      day[5] += row[10];
    }
  }
  const table = Array.from(byDay.values()),
    deltas = [],
    means = [];
  let seed = 20261227;
  for (let i = 0; i < 5000; i++) {
    let an = 0,
      ah = 0,
      ap = 0,
      sn = 0,
      sh = 0,
      sp = 0;
    for (let j = 0; j < table.length; j++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const d = table[Math.floor((table.length * seed) / 4294967296)];
      an += d[0];
      ah += d[1];
      ap += d[2];
      sn += d[3];
      sh += d[4];
      sp += d[5];
    }
    if (sn && an) {
      deltas.push(100 * (sh / sn - ah / an));
      means.push(sp / sn - ap / an);
    }
  }
  function bounds(list) {
    list.sort((a, b) => a - b);
    return [0.025, 0.975].map((p) =>
      list.length ? round(list[Math.floor(p * (list.length - 1))]) : null,
    );
  }
  return { draws: deltas.length, hit: bounds(deltas), net: bounds(means) };
}
