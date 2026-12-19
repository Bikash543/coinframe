import { getBriefing, getNews } from "@/lib/briefing";

export async function GET(request: Request) {
  if (new URL(request.url).searchParams.get("news") === "1") {
    return Response.json(
      { news: await getNews() },
      {
        headers: { "Cache-Control": "public, max-age=15, s-maxage=15" },
      },
    );
  }
  const briefing = await getBriefing();
  return Response.json(briefing, {
    headers: { "Cache-Control": "public, max-age=30, s-maxage=60, stale-while-revalidate=60" },
  });
}
