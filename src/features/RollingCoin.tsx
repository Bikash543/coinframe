import Image from "next/image";
import s from "@/app/landing.module.css";

// The coin is photographed at an angle. Undo that projection on the texture,
// then roll its face in the tilted plane, keeping the milled edge in view.
export default function RollingCoin() {
  return (
    <div className={s.visual} aria-hidden="true">
      <Image src="/coinframe-waves.webp" alt="" width={1536} height={1024} unoptimized preload />
      <div className={s.rolling}>
        <svg viewBox="0 0 1536 1024" className={s.rim}>
          <defs>
            <clipPath id="coin-silhouette">
              <path d="M375 376 C375 245 437 134 548 85 C601 61 634 48 691 48 C872 48 1047 212 1090 413 C1127 590 1065 738 934 786 L887 808 C842 827 804 835 758 832 C560 826 375 608 375 376Z" />
            </clipPath>
          </defs>
          <image
            href="/coinframe-hero.webp"
            width="1536"
            height="1024"
            clipPath="url(#coin-silhouette)"
          />
        </svg>
        <div className={s.face}>
          <div className={s.spin}>
            <div className={s.texture} />
          </div>
          <div className={s.glint} />
        </div>
      </div>
    </div>
  );
}
