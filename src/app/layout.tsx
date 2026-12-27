import "@fontsource-variable/inter";
import "./globals.css";
import "./dark.css";
import "./overview.css";
import "./loading.css";

import { marketBoot } from "@/lib/marketBoot";
import { origin } from "@/lib/site";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <body>
        <script
          dangerouslySetInnerHTML={{
            __html: `try {
        if (localStorage.getItem("coinframe.theme")==="light") document.documentElement.dataset.theme="light";
      } catch {}`,
          }}
        />
        <script id="market-start" dangerouslySetInnerHTML={{ __html: marketBoot }} />
        {origin && (
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{
              __html: JSON.stringify({
                "@context": "https://schema.org",
                "@type": "WebSite",
                name: "Coinframe",
                url: origin,
              }).replace(/</g, "\\u003c"),
            }}
          />
        )}
        {children}
      </body>
    </html>
  );
}
