// Typical weekday FX dealing windows, in each city's own time.
// https://www.babypips.com/tools/forex-market-hours
const centers = [
  { city: "Sydney", timeZone: "Australia/Sydney", start: 7, end: 16 },
  { city: "Tokyo", timeZone: "Asia/Tokyo", start: 9, end: 18 },
  { city: "London", timeZone: "Europe/London", start: 8, end: 17 },
  { city: "New York", timeZone: "America/New_York", start: 8, end: 17 },
].map(({ city, timeZone, start, end }) => ({
  city,
  timeZone,
  start,
  end,
  clock: new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    hourCycle: "h23",
    hour: "2-digit",
    timeZone,
  }),
}));

const hour = 3_600_000;
function localHour(clock: Intl.DateTimeFormat, timestamp: number) {
  const parts = clock.formatToParts(timestamp);
  const day = parts.find((p) => p.type === "weekday")?.value;
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  return { weekday: day !== "Sat" && day !== "Sun", hour };
}

export function marketSessions(now: number) {
  if (!Number.isFinite(now) || now <= 0) return null;
  const slot = Math.floor(now / hour) * hour;
  const sessions = centers.map(({ city, timeZone, start, end, clock }) => {
    const local = localHour(clock, slot);
    const active = local.weekday && local.hour >= start && local.hour < end;
    // These four time zones have whole-hour offsets. Evaluate future local
    // hours so a weekend clock change cannot shift Monday's opening time.
    for (let step = 1; step <= 72; step++) {
      const next = slot + step * hour;
      const at = localHour(clock, next);
      if (at.weekday && at.hour === (active ? end : start)) {
        // These daytime windows never span a local clock change. Anchor the
        // whole window to the boundary we found, including after a DST weekend.
        const duration = (end - start) * hour;
        const startsAt = active ? next - duration : next;
        return {
          city,
          timeZone,
          start,
          end,
          active,
          next,
          localHour: local.hour,
          startsAt,
          endsAt: startsAt + duration,
        };
      }
    }
    throw new Error("No weekday session boundary found for " + city);
  });
  const next = Math.min(...sessions.map((session) => session.next));
  return {
    sessions,
    next,
    changes: sessions.filter((s) => s.next === next),
    active: sessions.filter((s) => s.active),
  };
}

// Convert each instant independently. The viewer may be on a different
// weekday, use a fractional offset or change clocks during the window.
export function sessionHours(startsAt: number, endsAt: number, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  });
  function stamp(timestamp: number) {
    const parts = formatter.formatToParts(timestamp);
    const value = (type: string) => parts.find((part) => part.type === type)?.value;
    return { day: value("weekday"), time: value("hour") + ":" + value("minute") };
  }
  const start = stamp(startsAt);
  const end = stamp(endsAt);
  return start.day + " " + start.time + "–" + (end.day !== start.day ? end.day + " " : "") + end.time;
}

export function countdown(ms: number) {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}
