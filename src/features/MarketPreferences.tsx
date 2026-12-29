"use client";
import { RefreshCw } from "lucide-react";
import Link from "./IntentLink";
import s from "./account.module.css";

type Props = {
  newsOn: boolean;
  setNewsOn: (value: boolean) => void;
  clockOn: boolean;
  setClockOn: (value: boolean) => void;
  visibleLag: boolean;
  setVisibleLag: (value: boolean) => void;
  reconnect?: () => void;
  providers?: string[];
};

export default function MarketPreferences({
  newsOn,
  setNewsOn,
  clockOn,
  setClockOn,
  visibleLag,
  setVisibleLag,
  reconnect,
  providers,
}: Props) {
  const settings = [
    [
      "Market news popups",
      "Show new bullish and bearish headlines while Coinframe is open.",
      newsOn,
      setNewsOn,
    ],
    ["UTC clock", "Show UTC in the page header.", clockOn, setClockOn],
    [
      "Feed delay",
      "Estimated time from the exchange to your browser for the selected pair. The median is the middle delay. 95% of recent updates arrived within the p95 time.",
      visibleLag,
      setVisibleLag,
    ],
  ] as const;
  return (
    <section className={s.preferences} aria-labelledby="market-preferences">
      <div>
        <h3 id="market-preferences">Market display</h3>
        <button
          className="link"
          type="button"
          disabled={newsOn && clockOn && visibleLag}
          onClick={() => {
            setNewsOn(true);
            setClockOn(true);
            setVisibleLag(true);
          }}
        >
          Restore defaults
        </button>
      </div>
      {providers && (
        <section aria-label="Spot connections">
          <strong>Spot connections</strong>
          {providers.map((item) => <small key={item}>{item}</small>)}
        </section>
      )}
      {settings.map(([label, hint, checked, change], i) => (
        <label key={label}>
          <span>
            {label}
            <small id={"preference-hint-" + i}>{hint}</small>
          </span>
          <input
            type="checkbox"
            checked={checked}
            aria-label={label}
            aria-describedby={"preference-hint-" + i}
            onChange={(event) => change(event.target.checked)}
          />
        </label>
      ))}
      <div>
        {reconnect && <button className="control" type="button" onClick={reconnect}>
          <RefreshCw size={14} aria-hidden />
          Reconnect feed
        </button>}
        <Link className="link" href="/privacy">
          Privacy policy
        </Link>
      </div>
    </section>
  );
}
