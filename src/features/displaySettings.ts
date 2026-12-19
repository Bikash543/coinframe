const key = "coinframe.workspace.v1";
const defaults = {
  compact: false,
  clockOn: true,
  newsOn: true,
  visibleLag: true,
  interval: 60,
  symbol: "BTC",
  compared: [] as string[],
};
export function marketFromLocation(query: string, markets: string[]) {
  const value = new URLSearchParams(query).get("market")?.toUpperCase();
  return value && markets.includes(value) ? value : null;
}
export function parseDisplay(raw: string | null) {
  try {
    const v = JSON.parse(raw ?? "null");
    if (!v || typeof v !== "object") return defaults;
    return {
      compact: v.compact === true,
      clockOn: v.clockOn !== false,
      newsOn: v.newsOn !== false,
      visibleLag: v.visibleLag !== false,
      interval: [5, 15, 60, 240, 1440].includes(v.interval) ? v.interval : 60,
      symbol: typeof v.symbol === "string" ? v.symbol : "BTC",
      compared:
        Array.isArray(v.compared) && v.compared.every((s: unknown) => typeof s === "string")
          ? Array.from(new Set<string>(v.compared)).slice(0, 4)
          : [],
    };
  } catch {
    return defaults;
  }
}
export function readDisplay() {
  try {
    return parseDisplay(localStorage.getItem(key));
  } catch {
    return defaults;
  }
}
export function saveDisplay(settings: typeof defaults) {
  try {
    localStorage.setItem(key, JSON.stringify(settings));
  } catch {
    /* Preferences are optional in private sessions. */
  }
}
