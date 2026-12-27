import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Coinframe",
    short_name: "Coinframe",
    description: "Track crypto markets, test strategies and practise trading.",
    start_url: "/overview",
    display: "standalone",
    background_color: "#050505",
    theme_color: "#151516",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
