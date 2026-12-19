import "@fontsource-variable/inter";
import "./globals.css";
import "./dark.css";
import "./overview.css";

import { origin } from "@/lib/site";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <script
          dangerouslySetInnerHTML={{
            __html: `try {
        if (localStorage.getItem("coinframe.theme")==="dark") document.documentElement.dataset.theme="dark";
      } catch {}`,
          }}
        />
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
