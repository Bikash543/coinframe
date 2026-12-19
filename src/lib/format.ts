const formatters = new Map<number, Intl.NumberFormat>();
export function priceDigits(n: number) {
  return !n || n >= 100
    ? 2
    : n >= 1
      ? 4
      : Math.max(4, Math.min(12, 3 - Math.floor(Math.log10(Math.abs(n)))));
}
export function price(n: number) {
  const digits = priceDigits(n);
  if (!formatters.has(digits))
    formatters.set(
      digits,
      new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }),
    );
  return formatters.get(digits)!.format(n);
}
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
export function short(n: number) {
  return compact.format(n);
}
export function clock(t: number) {
  return new Date(t).toISOString().slice(11, 19);
}
export function since(t: number, now: number) {
  const m = Math.max(0, Math.floor((now - t) / 60000));
  if (m < 1) return "Just now";
  if (m < 60) return m + "m ago";
  if (m < 1440) return Math.floor(m / 60) + "h ago";
  return Math.floor(m / 1440) + "d ago";
}
