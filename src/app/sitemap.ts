import type { MetadataRoute } from "next";
import { origin } from "@/lib/site";
import { sections, isPersonal } from "@/lib/sections";
export default function sitemap(): MetadataRoute.Sitemap {
  if (!origin) return [];
  return [
    { url: origin + "/" },
    { url: origin + "/privacy" },
    ...sections.filter((s) => !isPersonal(s.slug)).map((s) => ({ url: origin + "/" + s.slug })),
  ];
}
