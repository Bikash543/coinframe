import { notFound } from "next/navigation";
import { sections } from "@/lib/sections";
import { meta } from "@/lib/site";

import { getBriefing } from "@/lib/briefing";
import { ReadingRoom } from "@/features/Intelligence";

export const revalidate = 180;
export const dynamicParams = false;
export function generateStaticParams() {
  return sections.map((item) => ({ section: item.slug }));
}
type Props = { params: Promise<{ section: string }> };
async function resolveSection({ params }: Props) {
  const { section } = await params;
  const match = sections.find((item) => item.slug === section);
  if (!match) notFound();
  return match;
}
export async function generateMetadata(props: Props) {
  return meta((await resolveSection(props)).slug);
}
export default async function Section(props: Props) {
  const item = await resolveSection(props);
  if (item.slug === "news" || item.slug === "calendar") {
    const { news, events } = await getBriefing();
    const calendar = item.slug === "calendar";
    return (
      <ReadingRoom
        key={item.slug}
        calendar={calendar}
        initial={calendar ? { news: [], events } : { news, events: [] }}
      />
    );
  }
  return null;
}
