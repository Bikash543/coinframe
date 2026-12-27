"use client";

import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import Image from "next/image";
import s from "@/app/landing.module.css";
import controls from "./rollingControls.module.css";

export default function RollingCoin() {
  const artwork = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState<boolean | null>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const coin = artwork.current;
    if (!coin || typeof IntersectionObserver === "undefined") return;

    // Viewport and tab changes must never undo a manual pause.
    let inView = false;
    const sync = () => setVisible(inView && !document.hidden);
    const observer = new IntersectionObserver((entries) => {
      inView = entries[entries.length - 1].isIntersecting;
      sync();
    });
    observer.observe(coin);
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  const label = paused ? "Resume coin animation" : "Pause coin animation";
  const Icon = paused ? Play : Pause;
  return (
    <>
      <div
        ref={artwork}
        className={[s.visual, controls.artwork].join(" ")}
        data-paused={paused || !visible}
        aria-hidden="true"
      >
        <Image src="/coinframe-waves.avif" alt="" width={1536} height={1024} unoptimized preload />
        <div className={s.rolling}>
          <svg viewBox="0 0 1536 1024" className={s.rim}>
            <defs>
              <clipPath id="coin-silhouette">
                <path d="M375 376 C375 245 437 134 548 85 C601 61 634 48 691 48 C872 48 1047 212 1090 413 C1127 590 1065 738 934 786 L887 808 C842 827 804 835 758 832 C560 826 375 608 375 376Z" />
              </clipPath>
            </defs>
            <image
              href="/coinframe-hero.avif"
              width="1536"
              height="1024"
              clipPath="url(#coin-silhouette)"
            />
          </svg>
          {/* Undo the photo's projection so the face spins in the plane of the rim. */}
          <div className={s.face}>
            <div className={s.spin}>
              <div className={s.texture} />
            </div>
            <div className={s.glint} />
          </div>
        </div>
      </div>
      {visible !== null && (
        <button
          type="button"
          className={controls.toggle}
          aria-label={label}
          title={label}
          onClick={() => setPaused((value) => !value)}
        >
          <Icon aria-hidden="true" size={16} />
        </button>
      )}
    </>
  );
}
