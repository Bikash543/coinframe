import type { Candle } from "@/lib/market";

const step = 5 * 60;
const header = "time,open,high,low,close,volume";
const decimal = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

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
  const rows = csv.split(/\r?\n/);
  if (rows.at(-1) === "") rows.pop();
  if (rows[0] !== header) throw Error("Expected archive CSV header " + header);
  if (rows.length === 1) throw Error("No candles in archive");

  const bars: Candle[] = [];
  for (let i = 1; i < rows.length; i++) {
    const fields = rows[i].split(",");
    if (fields.length !== 6 || !/^\d+$/.test(fields[0]) || !fields.every((s) => decimal.test(s))) {
      throw Error("Expected six numeric CSV fields at row " + (i + 1));
    }
    const [time, open, high, low, close, volume] = fields.map(Number);
    const bar = { time, open, high, low, close, volume };
    validate(bar, bars.at(-1), i + 1);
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
