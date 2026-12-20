import { isUpcoming, meetingEnd, type EventKind } from "./calendarScenarios";
import { headlineTone } from "./newsTone";
import { XMLParser } from "fast-xml-parser";

export type BriefingItem = {
  title: string;
  url: string;
  source: string;
  time: number;
  dateOnly?: boolean;
  backup?: boolean;
  eventKind?: EventKind;
  classification?: ReturnType<typeof headlineTone>;
};

const fed = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm";
const bea = "https://www.bea.gov/news/schedule";
const bls = "https://www.bls.gov/schedule/news_release/";
const releases = [
  {
    title: "US payrolls and unemployment",
    eventKind: "jobs",
    page: "empsit",
    backup: ["2027-01-08", "2027-02-05"],
  },
  {
    title: "US Consumer Price Index (CPI)",
    eventKind: "cpi",
    page: "cpi",
    backup: ["2027-01-13", "2027-02-11"],
  },
  {
    title: "US Producer Price Index (PPI)",
    eventKind: "ppi",
    page: "ppi",
    backup: ["2027-01-14", "2027-02-12"],
  },
] as const;
const beaTitles = {
  gdp: "US gross domestic product (GDP)",
  pce: "US personal income and PCE inflation",
} as const;

async function read(url: string, ttl: number) {
  try {
    const response = await fetch(url, {
      next: { revalidate: ttl },
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
    if (!response.ok) return "";
    const raw = await response.text();
    return raw.length <= 1_000_000 ? raw : "";
  } catch {
    return "";
  }
}

async function headlines(source: string, feed: string): Promise<BriefingItem[]> {
  const raw = await read(feed, 45);
  if (!raw || /<!DOCTYPE|<!ENTITY/i.test(raw)) return [];
  const origin = new URL(feed).origin;
  const articles: BriefingItem[] = [];
  try {
    const parser = new XMLParser({ parseTagValue: false, isArray: (name) => name === "item" });
    const items = parser.parse(raw)?.rss?.channel?.item;
    if (!Array.isArray(items)) return [];
    for (const item of items.slice(0, 35)) {
      if (
        typeof item?.title !== "string" ||
        typeof item.link !== "string" ||
        typeof item.pubDate !== "string"
      )
        continue;
      const time = Date.parse(item.pubDate);
      const title = item.title
        .replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!title || !Number.isFinite(time) || time > Date.now() || !URL.canParse(item.link)) continue;
      const url = new URL(item.link);
      if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password) continue;
      for (const key of [...url.searchParams.keys()]) {
        if (key.startsWith("utm_")) url.searchParams.delete(key);
      }
      articles.push({ title, url: url.href, source, time, classification: headlineTone(title) });
    }
  } catch {
    // A malformed feed must not prevent independent publishers from loading.
    return [];
  }
  return articles;
}

const eastern = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  timeZoneName: "longOffset",
});

async function laborCalendar({ title, eventKind, page, backup }: (typeof releases)[number]) {
  const url = bls + page + ".htm";
  const html = await read(url, 21600);
  const table = html.split('<table class="release-list">')[1]?.split("</table>")[0] ?? "";
  const times: number[] = [];
  for (const row of table.split("</tr>")) {
    const [, date, clock] = [...row.matchAll(/<td>([^<]+)<\/td>/gi)].map((cell) => cell[1].trim());
    if (!date || !clock) continue;
    // BLS times are Eastern. Use the release day's offset, including daylight saving.
    const noon = Date.parse(date + " 12:00 UTC");
    if (!Number.isFinite(noon)) continue;
    const zone = eastern.formatToParts(noon).find((part) => part.type === "timeZoneName")?.value;
    const time = Date.parse(date + " " + clock + " " + zone);
    if (Number.isFinite(time)) times.push(time);
  }
  // Source schedules checked December 19, 2026. Backups expire with the events.
  const saved = !times.length;
  if (saved) times.push(...backup.map((day) => Date.parse(day + "T13:30:00Z")));
  return times.map((time) => ({ title, eventKind, url, source: "BLS", time, backup: saved }));
}

async function economicCalendar() {
  const calendar = await read(bea + "/ics/online-calendar-subscription.ics", 21600);
  const events: BriefingItem[] = [];
  for (const entry of calendar
    .replace(/\r?\n[ \t]/g, "")
    .split("BEGIN:VEVENT")
    .slice(1)) {
    if (/STATUS:CANCELLED/.test(entry)) continue;
    const summary = entry.match(/^SUMMARY:(.+)/m)?.[1] ?? "";
    const date = entry.match(
      /^DTSTART(?:;VALUE=DATE-TIME)?:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/m,
    );
    if (!date) continue;
    const [, year, month, day, hour, minute, second] = date;
    const time = Date.UTC(+year, +month - 1, +day, +hour, +minute, +second);
    const eventKind = /^Personal Income and Outlays/.test(summary)
      ? "pce"
      : /^(GDP \(|Gross Domestic Product)/.test(summary)
        ? "gdp"
        : null;
    if (eventKind)
      events.push({ eventKind, title: beaTitles[eventKind], url: bea, source: "BEA", time });
  }
  if (!events.length) {
    for (const eventKind of ["gdp", "pce"] as const) {
      events.push({
        eventKind,
        title: beaTitles[eventKind],
        url: bea,
        source: "BEA",
        backup: true,
        time: Date.parse("2026-12-23T13:30:00Z"),
      });
    }
  }
  return events;
}

async function policyCalendar() {
  const html = await read(fed, 21600);
  const times: number[] = [];
  // The Fed publishes a meeting date range here, not an exact announcement time.
  const sections = html.split(/(\d{4}) FOMC Meetings/);
  for (let i = 1; i < sections.length; i += 2) {
    const year = sections[i];
    const rows = sections[i + 1].split("fomc-meeting__month").slice(1);
    for (const row of rows) {
      const month = row.match(/<strong>([A-Za-z /]+)<\/strong>/)?.[1];
      const end = row.match(/fomc-meeting__date[^>]*>\s*\d+-(\d+)/)?.[1];
      if (!month || !end) continue;
      const time = meetingEnd(year, month, end);
      if (time !== null) times.push(time);
    }
  }
  const saved = !times.length;
  if (saved) times.push(Date.UTC(2027, 0, 27), Date.UTC(2027, 2, 17));
  return times.map((time) => ({
    title: "FOMC meeting concludes",
    eventKind: "fomc" as const,
    source: "Federal Reserve",
    url: fed,
    time,
    dateOnly: true,
    backup: saved,
  }));
}

export async function getNews() {
  const [desk, telegraph] = await Promise.all([
    headlines("CoinDesk", "https://www.coindesk.com/arc/outboundfeeds/rss/"),
    headlines("Cointelegraph", "https://cointelegraph.com/rss"),
  ]);
  const news = [...desk, ...telegraph];
  if (!news.length)
    news.push(...(await headlines("Ethereum Foundation", "https://blog.ethereum.org/feed.xml")));
  return [...new Map(news.map((item) => [item.url, item])).values()].sort((a, b) => b.time - a.time);
}

export async function getBriefing() {
  const [news, ...calendars] = await Promise.all([
    getNews(),
    economicCalendar(),
    policyCalendar(),
    ...releases.map(laborCalendar),
  ]);
  const events = calendars.flat().filter((item: BriefingItem) => isUpcoming(item, Date.now()));
  return {
    news,
    events: [...new Map(events.map((item) => [item.eventKind + ":" + item.time, item])).values()].sort(
      (a, b) => a.time - b.time,
    ),
  };
}
