import { fourHourOpen, unavailable } from "../feed";

export async function GET(request:Request) {
  const source = new URL(request.url).searchParams.get("source");
  if (source !== null && source !== "Binance" && source !== "Gate") {
    return Response.json({error:"Unsupported breadth source"},{status:400});
  }
  // Preserve the combined response for existing clients. The overview can
  // now render the two disjoint market groups as each finishes.
  const references = source ? await fourHourOpen(source)
    : (await Promise.all([fourHourOpen("Binance"),fourHourOpen("Gate")])).flat();
  return references.length
    ? Response.json({ references }, { headers: { "Cache-Control": "public, max-age=30, s-maxage=30, must-revalidate" } })
    : unavailable();
}
