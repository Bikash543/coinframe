import { SYMBOLS } from "@/lib/market";
import { dominance, preferredInterest } from "@/lib/signalSources";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const symbol = (params.get("symbol") ?? "BTC").toUpperCase();
  const part = params.get("part");
  if (!SYMBOLS.includes(symbol) || (part !== null && part !== "oi" && part !== "dominance")) {
    return Response.json({ error: "Unknown market or signal data" }, { status: 400 });
  }
  // Keep the combined endpoint for existing callers. The workspace can render
  // open interest independently of the slower, global dominance snapshot.
  const [marketShare, oi] = await Promise.all([
    part === "oi" ? null : dominance(),
    part === "dominance" ? null : preferredInterest(symbol),
  ]);
  return Response.json(
    { symbol, dominance: marketShare, oi },
    {
      headers: { "Cache-Control": "no-store" },
    },
  );
}
