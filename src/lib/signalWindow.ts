import type { Candle } from "./market";

// Request a full correction periodically, even if the newest overlap agrees.
export const reconciliationIntervals = 12;

// A full chart and a shorter signal request have the same closed tail.
// Never include the live bar or a bar without explicit confirmation.
export function verifiedTail(rows: Candle[], end: number, length: number) {
  const tail = rows.at(-1)?.time === end / 1000 ? rows.length - 1 : rows.length;
  if (tail < 119) return;
  const closed = rows.slice(tail - 119, tail);
  if (
    closed.every(
      (row, i) =>
        row?.closed === true &&
        row.time * 1000 === end - (119 - i) * length &&
        [row.open, row.high, row.low, row.close, row.volume].every(Number.isFinite) &&
        row.low > 0 &&
        row.volume >= 0 &&
        row.low <= Math.min(row.open, row.close) &&
        row.high >= Math.max(row.open, row.close),
    )
  )
    return closed;
}

// Exactly one new interval may follow the previous window. Check the
// overlapping closes before carrying the older part of that window forward.
export function advanceWindow(previous: Candle[], tail: Candle[], end: number, length: number) {
  if (previous.length !== 119 || tail.length !== 4) return;
  const closed = tail.at(-1)?.time === end / 1000 ? tail.slice(0, -1) : tail;
  const overlap = closed.length - 1;
  if (closed[overlap]?.time * 1000 !== end - length || closed[overlap]?.closed !== true) return;
  for (let i = 0; i < overlap; i++) {
    const a = previous[previous.length - overlap + i];
    const b = closed[i];
    if (
      !a ||
      !b ||
      a.closed !== true ||
      b.closed !== true ||
      a.time !== b.time ||
      a.open !== b.open ||
      a.high !== b.high ||
      a.low !== b.low ||
      a.close !== b.close ||
      a.volume !== b.volume
    )
      return;
  }
  return verifiedTail([...previous.slice(1), closed[overlap]], end, length);
}
