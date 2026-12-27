import type { RadarRatio, RadarMode } from "@/lib/scalp";

type Query = Pick<URLSearchParams, "get">;

export function radarRatio(params: Query): RadarRatio {
  return params.get("rr") === "3" ? 3 : 2;
}

export function radarMode(params: Query): RadarMode {
  const mode = params.get("mode");
  return mode === "all" || mode === "focused" ? mode : "selective";
}

// Replay-only filters such as volatility never change the live scanner.
export function scalpDestination(href: string, params: Query) {
  const query = new URLSearchParams();
  if (radarRatio(params) === 3) query.set("rr", "3");
  const mode = radarMode(params);
  if (mode !== "selective") query.set("mode", mode);
  return query.size ? href + "?" + query.toString() : href;
}

export function updateScalpQuery(changes: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(changes)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}
