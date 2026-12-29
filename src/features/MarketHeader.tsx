"use client";
import Link from "./IntentLink";
import { ChevronDown, Star } from "lucide-react";
import { Coin, Delta } from "./Prices";
import LiveSpotPrice from "./LiveSpotPrice";
import { venue, type Ticker } from "@/lib/market";
import { coinNames } from "@/lib/sections";
import { price, short } from "@/lib/format";
import type { CurrentPrice } from "@/lib/currentPrice";

export function MarketHeader({
  priceFeed,
  now,
  onTest,
  symbol,
  quote,
  openSearch,
  toggle,
  starred,
  page,
}: {
  now: number;
  priceFeed: CurrentPrice;
  symbol: string;
  quote?: Ticker;
  openSearch: () => void;
  toggle: (s: string) => void;
  starred: boolean;
  onTest?: () => void;
  page: "derivatives" | "signal";
}) {
  return (
    <section className={page === "signal" ? "signal-asset" : "panel signal-asset"}>
      <div className="signal-name">
        <button
          className="pair-picker"
          aria-label={page === "signal" ? "Choose signal coin" : "Choose market"}
          onClick={openSearch}
        >
          <Coin symbol={symbol} size={34} />
          <span>
            <strong>{symbol}/USDT</strong>
            <small>
              {coinNames[symbol]} · {quote?.source ?? venue(symbol)} spot
            </small>
          </span>
          <ChevronDown size={17} />
        </button>
        <button
          className={"fav icon-button" + (starred ? " starred" : "")}
          aria-label={"Watch " + symbol}
          aria-pressed={starred}
          onClick={() => toggle(symbol)}
        >
          <Star size={17} />
        </button>
      </div>
      <div className="signal-stats">
        <div>
          <small>
            {quote && now - quote.asOf > 15000
              ? "Last price · " + Math.floor((now - quote.asOf) / 1000) + "s ago"
              : quote?.snapshotOnly ? "Last price · snapshot" : "Spot price"}
          </small>
          <b>
            <LiveSpotPrice
              symbol={symbol}
              quote={quote}
              source={quote?.source ?? venue(symbol)}
              feed={priceFeed}
              now={now}
            />
          </b>
        </div>
        <div>
          <small>24h change</small>
          {quote ? <Delta value={quote.change} /> : "—"}
        </div>
        <div>
          <small>24h high</small>
          <b>{quote ? price(quote.high) : "—"}</b>
        </div>
        <div>
          <small>24h low</small>
          <b>{quote ? price(quote.low) : "—"}</b>
        </div>
        <div>
          <small>Volume · USDT</small>
          <b>{quote ? short(quote.volume) : "—"}</b>
        </div>
      </div>
      <Link
        className="control"
        onNavigate={onTest}
        href={
          page === "signal" ? "/strategy-tester" : "/scalp-radar"
        }
      >
        {page === "signal" ? "Test strategy" : "Scalp radar"}
      </Link>
    </section>
  );
}
