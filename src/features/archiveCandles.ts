import type { Candle } from "@/lib/market";

const step = 5 * 60;
const header = "time,open,high,low,close,volume";
const headerPattern = new RegExp("^" + header + "(?:\\r?\\n|$)");
const decimal = /(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/;
const rowPattern = "(\\d+)" + ("," + decimal.source).repeat(5) + "(?:\\r?\\n|$)";

function validate(bar: Candle, previous: Candle | undefined, row: number) {
  const { time, open, high, low, close, volume } = bar;
  if (
    !Number.isSafeInteger(time) ||
    time < 0 ||
    time > 253402300799 || // UTC year 9999. Reject accidental millisecond and microsecond timestamps.
    time % step !== 0 ||
    (previous && time !== previous.time + step)
  ) {
    throw Error("Expected consecutive five-minute timestamps in UTC seconds at row " + row);
  }
  if (
    !Number.isFinite(open) ||
    !Number.isFinite(high) ||
    !Number.isFinite(low) ||
    !Number.isFinite(close) ||
    !Number.isFinite(volume) ||
    low <= 0 ||
    low > Math.min(open, close) ||
    high < Math.max(open, close) ||
    volume < 0
  ) {
    throw Error("Invalid OHLCV values at row " + row);
  }
}

export function readCandles(csv: string): Candle[] {
  const start = headerPattern.exec(csv)?.[0].length;
  if (!start) throw Error("Expected archive CSV header " + header);
  if (start === csv.length) throw Error("No candles in archive");

  // Sticky matching avoids splitting the entire CSV into lines and never skips an invalid row.
  const record = new RegExp(rowPattern, "y");
  record.lastIndex = start;
  const bars: Candle[] = [];
  while (record.lastIndex < csv.length) {
    const row = bars.length + 2;
    const fields = record.exec(csv);
    if (!fields) throw Error("Expected six numeric CSV fields at row " + row);
    const bar = {
      time: Number(fields[1]),
      open: Number(fields[2]),
      high: Number(fields[3]),
      low: Number(fields[4]),
      close: Number(fields[5]),
      volume: Number(fields[6]),
    };
    validate(bar, bars[bars.length - 1], row);
    bars.push(bar);
  }
  return bars;
}

export function aggregateCandles(bars: Candle[], minutes: number): Candle[] {
  if (![5, 15, 60, 240, 1440].includes(minutes)) throw Error("Unsupported candle interval");
  const span = minutes * 60;
  const result: Candle[] = [];
  let bucket: Candle | undefined;
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    validate(bar, bars[i - 1], i + 1);
    // Start only at a UTC boundary, even if the requested slice starts mid-bucket.
    if (bar.time % span === 0) {
      bucket = { ...bar };
    } else if (bucket) {
      bucket.high = Math.max(bucket.high, bar.high);
      bucket.low = Math.min(bucket.low, bar.low);
      bucket.close = bar.close;
      bucket.volume += bar.volume;
      if (!Number.isFinite(bucket.volume)) throw Error("Aggregated volume exceeds numeric range");
    }
    if (bucket && bar.time + step === bucket.time + span) {
      result.push(bucket);
      bucket = undefined;
    }
  }
  return result;
}
