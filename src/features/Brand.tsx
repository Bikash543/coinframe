import Link from "./IntentLink";
export default function Brand() {
  return (
    <Link className="brand" href="/" aria-label="Coinframe home">
      <svg width="33" height="33" viewBox="0 0 36 36" fill="none" aria-hidden>
        <rect width="36" height="36" rx="10" fill="#ffc256" />
        <path d="M7 23v-6l7-4v6l-7 4Zm9 5V11l6-3v17l-6 3Zm8-6v-9l5-3v9l-5 3Z" fill="#171717" />
      </svg>
      Coinframe
    </Link>
  );
}
