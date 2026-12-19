// Public snapshots only. Browsers revalidate, but a shared cache can absorb
// simultaneous requests for the same query. Allow a second for clock rounding.
export function publicFeedCache(ttl: number, deadline = Infinity, now = Date.now()) {
  const seconds = Math.min(ttl, Math.floor((deadline - now) / 1000) - 1);
  return {
    "Cache-Control":
      seconds > 0 ? "public, max-age=0, s-maxage=" + seconds + ", must-revalidate" : "no-store",
  };
}
