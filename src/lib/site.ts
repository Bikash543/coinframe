import type { Metadata } from "next";
import { isPersonal, sections } from "./sections";

const configured =
  process.env.SITE_URL ||
  (process.env.NETLIFY === "true" && process.env.URL) ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? "https://" + process.env.VERCEL_PROJECT_PRODUCTION_URL
    : "");
const base = URL.canParse(configured) ? new URL(configured) : null;
export const origin =
  base && base.protocol === "https:" && !base.username && !base.password ? base.origin : undefined;
export function meta(slug: string): Metadata {
  const section = slug
    ? sections.find((page) => page.slug === slug)!
    : {
        title: "Crypto market analytics & paper trading",
        description:
          "Follow 500 crypto markets, compare prices, backtest trading strategies and practise with virtual funds in Coinframe.",
      };
  const title =
    (slug === "signal"
      ? "Crypto signals for 5m, 15m and 1h"
      : slug === "overview"
        ? "Live crypto market overview & charts"
        : section.title) + " | Coinframe";
  const url = origin ? origin + "/" + slug : undefined;
  const images = origin ? [origin + "/coinframe-hero.webp"] : undefined;
  return {
    title,
    description: section.description,
    alternates: url ? { canonical: url } : undefined,
    robots: isPersonal(slug) ? { index: false, follow: true } : undefined,
    openGraph: {
      type: "website",
      siteName: "Coinframe",
      title,
      description: section.description,
      url,
      images,
    },
    twitter: { card: "summary_large_image", title, description: section.description, images },
  };
}
