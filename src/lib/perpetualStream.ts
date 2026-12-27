export type PerpetualTicker = {
  time: number;
  rate: number;
  mark: number | null;
  index: number | null;
};

export type LiquidationOrder = { time: number; price: number; size: number };

export type PerpetualFeed = {
  status: "connecting" | "live" | "offline";
  ticker: PerpetualTicker | null;
  events: LiquidationOrder[];
  subscribed: boolean;
};

export const tickerChannel = "futures.tickers";
export const liquidationChannel = "futures.public_liquidates";
export const staleAfter = 20_000;

// Arrival order does not establish freshness across REST and the socket.
// A recent print from the previous settlement cannot price a new cycle.
export function perpetualQuote(
  feed: PerpetualFeed,
  funding: { asOf: number; next: number; intervalHours: number } | null,
  now: number,
) {
  const tick=feed.ticker;
  if (feed.status!=="live" || !tick || !Number.isFinite(now) || now<=0 ||
      tick.time>now+5000 || now-tick.time>=staleAfter) return null;
  if(funding){
    if(funding.next<=now){
      if(tick.time < funding.next)return null;
    } else if(tick.time<Math.max(funding.asOf,funding.next - funding.intervalHours * 3600000) || tick.time>=funding.next)return null;
  }
  return tick;
}

function row(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function number(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)) return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

function price(value: unknown) {
  const parsed = number(value);
  return parsed && parsed > 0 ? parsed : null;
}

function timestamp(input: unknown, now: number) {
  const time = number(input);
  return time && Number.isSafeInteger(time) && time > 0 && time <= now + 5000 && now - time < staleAfter
    ? time
    : null;
}

// Gate's ticker t and each individual liquidation's time are already in milliseconds.
// Use the envelope only when the ticker does not include its own timestamp.
export function updatePerpetual(
  feed: PerpetualFeed,
  message: unknown,
  contract: string,
  now: number,
): PerpetualFeed {
  if (!row(message)) return feed;
  const { channel, result, event, payload } = message;
  if (channel === liquidationChannel && (event === "subscribe" || event === "unsubscribe")) {
    if (payload !== undefined && (!Array.isArray(payload) || !payload.includes(contract))) return feed;
    const subscribed =
      event === "subscribe" && !message.error && row(result) && result.status === "success";
    return { ...feed, subscribed };
  }
  if (message.error || event !== "update" || !Array.isArray(result)) return feed;
  if (channel === tickerChannel) {
    let ticker = feed.ticker;
    for (const item of result) {
      if (!row(item) || item.contract !== contract) continue;
      const time = timestamp(item.t ?? message.time_ms, now);
      const rate = number(item.funding_rate);
      if (!time || rate === null || (ticker && time < ticker.time)) continue;
      ticker = {
        time,
        rate,
        mark: price(item.mark_price),
        index: price(item.index_price),
      };
    }
    if (ticker !== feed.ticker) return { ...feed, ticker, status: "live" };
  }
  if (channel !== liquidationChannel || !feed.subscribed) return feed;
  const incoming: LiquidationOrder[] = [];
  for (const item of result) {
    if (!row(item) || item.contract !== contract) continue;
    const time = timestamp(item.time, now);
    const amount = number(item.size);
    const quote = price(item.price);
    if (time && amount && quote) incoming.push({ time, price: quote, size: amount });
  }
  if (!incoming.length) return feed;
  // There is no order ID. Multiple legitimate fills can share a timestamp and size.
  const events = incoming
    .concat(feed.events)
    .sort((a, b) => b.time - a.time)
    .slice(0, 50);
  return { ...feed, events };
}
