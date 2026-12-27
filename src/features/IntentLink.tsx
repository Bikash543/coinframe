"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";

// Prefetch just the destination
// the visitor approaches, leaving bandwidth available for live market data.
export default function IntentLink({
  href,
  onMouseEnter,
  onFocus,
  onTouchStart,
  ...rest
}: Omit<ComponentProps<typeof Link>, "href" | "prefetch"> & { href: string }) {
  const [intent, setIntent] = useState("");
  const warm = () => {
    if (
      href !== intent &&
      navigator.onLine !== false &&
      !(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
    )
      setIntent(href);
  };
  return (
    <Link
      {...rest}
      href={href}
      prefetch={intent === href ? null : false}
      onFocus={(event) => {
        warm();
        onFocus?.(event);
      }}
      onMouseEnter={(event) => {
        warm();
        onMouseEnter?.(event);
      }}
      onTouchStart={(event) => {
        warm();
        onTouchStart?.(event);
      }}
    />
  );
}
