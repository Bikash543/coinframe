// Cheap liveness check. Upstream providers have independent freshness checks.
export function GET() {
  return Response.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
}
