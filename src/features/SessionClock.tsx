import { memo, useMemo, useState } from "react";
import { ChevronDown, Globe2 } from "lucide-react";
import { countdown, marketSessions, sessionHours } from "./marketSessions";
import s from "./marketSessions.module.css";

const two = (n: number) => String(n).padStart(2, "0");
const zones = ["Your time", "UTC", "City time"] as const;

export default memo(function SessionClock({ now }: { now: number }) {
  // Reuse the dashboard clock. All four centers change sessions on full UTC hours.
  const slot = Math.floor(now / 3_600_000) * 3_600_000;
  const market = useMemo(() => marketSessions(slot), [slot]);
  const [zone, setZone] = useState<(typeof zones)[number]>("Your time");
  const schedule = useMemo(() => {
    if (!market) return null;
    const timeZone =
      zone === "Your time"
        ? new Intl.DateTimeFormat().resolvedOptions().timeZone
        : zone === "UTC"
          ? "UTC"
          : null;
    return {
      zoneLabel: timeZone?.replaceAll("_", " ") ?? "each city’s local time",
      sessions: market.sessions.map((session) => ({
        ...session,
        hours: sessionHours(session.startsAt, session.endsAt, timeZone ?? session.timeZone),
      })),
    };
  }, [market, zone]);
  const minute = two(Math.floor(now / 60_000) % 60);
  const active = market?.active.map((session) => session.city) ?? [];
  const nextEvent = market?.changes
    .map(({ city, active }) => city + (active ? " ends" : " starts"))
    .join(" · ");
  return (
    <section className={"panel " + s.panel} aria-label="Market sessions">
      <details>
        <summary className={s.line}>
          <span className={s.heading}>
            <Globe2 size={17} aria-hidden />
            Market sessions
          </span>
          <span className={s.status} data-open={active.length > 0}>
            {market ? active.join(" + ") || "Weekend break" : "Checking time…"}
            {active.length > 0 && <small>{active.length > 1 ? "Overlap" : "Active"}</small>}
          </span>
          <span className={s.event}>
            {market && (
              <>
                {nextEvent}{" "}
                <span>
                  in <b>{countdown(market.next - now)}</b>
                </span>
              </>
            )}
          </span>
          <span className={s.caption}>Typical FX hours · Crypto trades 24/7</span>
          <ChevronDown size={15} aria-hidden />
        </summary>
        {schedule && (
          <div className={s.schedule}>
            <div className={s.toolbar}>
              <div className={s.zones} role="group" aria-label="Session hours time zone">
                {zones.map((option) => (
                  <button
                    type="button"
                    key={option}
                    aria-pressed={zone === option}
                    onClick={() => setZone(option)}
                  >
                    {option}
                  </button>
                ))}
              </div>
              <span>Session hours in {schedule.zoneLabel}</span>
            </div>
            {schedule.sessions.map(({ city, localHour, hours, active, next }) => (
              <div className={s.session} key={city} data-open={active}>
                <h3>
                  {city}{" "}
                  <span>
                    {two(localHour)}:{minute} local
                  </span>
                </h3>
                <p className={s.hours}>{hours}</p>
                <p>
                  {active ? "Ends" : "Starts"} in <b>{countdown(next - now)}</b>
                </p>
              </div>
            ))}
            <p>Weekday estimates include daylight saving. Holidays and broker hours may differ.</p>
          </div>
        )}
      </details>
    </section>
  );
});
