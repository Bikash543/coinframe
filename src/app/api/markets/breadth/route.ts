import { fourHourOpen, unavailable } from "../feed";
export async function GET() {
  const references = await fourHourOpen();
  return references.length
    ? Response.json({ references }, { headers: { "Cache-Control": "public, max-age=30, s-maxage=30, must-revalidate" } })
    : unavailable();
}
