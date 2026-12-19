// Shared between the Edge Function and the local node:test suite.
export function trustedEndpoint(endpoint) {
  return (
    typeof endpoint === "string" &&
    endpoint.length >= 32 &&
    endpoint.length <= 1500 &&
    /^https:\/\/(?:fcm\.googleapis\.com\/(?:fcm\/send|wp)|updates\.push\.services\.mozilla\.com\/wpush\/v[12]|web\.push\.apple\.com)\/[A-Za-z0-9_:-]+$/.test(
      endpoint,
    )
  );
}

export function parseSnapshot(venue, rows, timestamp, now) {
  const map = new Map();
  if (!Array.isArray(rows)) return map;
  const gate = venue === "Gate";
  const suffix = gate ? "_USDT" : "USDT";
  for (const row of rows) {
    const pair = gate ? row?.currency_pair : row?.symbol;
    if (typeof pair !== "string" || !pair.endsWith(suffix)) continue;
    const symbol = pair.slice(0, -suffix.length);
    const price = Number(gate ? row.last : row.price);
    const time = timestamp;
    if (
      !/^[A-Z0-9]{1,16}$/.test(symbol) ||
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isSafeInteger(time) ||
      time < now - 30000 ||
      time > now + 5000
    )
      continue;
    map.set(symbol, { time, price });
  }
  return map;
}

export function transition(rule, quote) {
  if (rule.price != null) return "send";
  if (!quote || quote.time <= new Date(rule.observed).getTime()) return "hold";
  const crossed = rule.above ? quote.price >= rule.target : quote.price <= rule.target;
  if (rule.waiting) return crossed ? "hold" : "reset";
  return crossed ? "trigger" : "hold";
}

export function outcome(status, attempts) {
  if (status === 404 || status === 410) return "remove";
  if (status >= 200 && status < 300) return "delivered";
  if (attempts >= 3 || (status >= 400 && status < 500 && ![408, 429].includes(status))) return "failed";
  return "retry";
}
