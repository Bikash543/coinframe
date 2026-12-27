import { getBriefing, getCalendar, getNews } from "@/lib/briefing";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  if (params.get("news") === "1") {
    return Response.json(
      { news: await getNews() },
      {
        headers: { "Cache-Control": "public, max-age=15, s-maxage=15" },
      },
    );
  }
  const briefing = params.get("calendar") === "1"
    ? { news: [], events: await getCalendar() }
    : await getBriefing();
  return Response.json(briefing, {
    headers: { "Cache-Control": "public, max-age=30, s-maxage=60, stale-while-revalidate=60" },
  });
}
