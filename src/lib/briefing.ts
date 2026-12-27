import { isUpcoming, meetingEnd, type EventKind } from "./calendarScenarios";
import { headlineTone } from "./newsTone";
import { priorityFeed } from "./priorityFeed.mjs";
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

async function read(url: string, ttl: number, signal?: AbortSignal) {
  try {
    const response = await fetch(url, {
      next: { revalidate: ttl },
      signal: signal ?? AbortSignal.timeout(5000),
      redirect: "error",
    });
    if (!response.ok) return "";
    const raw = await response.text();
    return raw.length <= 1_000_000 ? raw : "";
  } catch {
    return "";
  }
}

// Titles inside CDATA can still contain HTML entities after XML parsing.
const headlineEntities: Record<string, string> = {
  amp: "&",
  apos: "'",
  quot: '"',
  lt: "<",
  gt: ">",
  nbsp: " ",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
};

function cleanHeadline(value: string) {
  return value
    .replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (match, key: string) => {
      if (!key.startsWith("#")) {
        const name = key.toLowerCase();
        return Object.hasOwn(headlineEntities, name) ? headlineEntities[name] : match;
      }
      const code = Number(key.slice(1).replace(/^x/i, "0x"));
      return code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : " ";
    })
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?[a-z][^<>]*>/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function headlines(source: string, feed: string): Promise<BriefingItem[]> {
  const raw = await read(feed, 45);
  if (!raw || /<!DOCTYPE|<!ENTITY/i.test(raw)) return [];
  const origin = new URL(feed).origin;
  const articles: BriefingItem[] = [];
  try {
    const parser = new XMLParser({
      parseTagValue: false,
      ignoreAttributes: (name) => name !== "href" && name !== "rel",
      isArray: (name) => name === "item" || name === "entry",
    });
    const xml = parser.parse(raw);
    const items = xml?.rss?.channel?.item ?? xml?.feed?.entry;
    if (!Array.isArray(items)) return [];
    const now = Date.now();
    for (const item of items.slice(0, 35)) {
      if (typeof item?.title !== "string" || item.title.length > 2000) continue;
      const date = item.pubDate ?? item.published;
      if (typeof date !== "string") continue;
      const time = Date.parse(date);
      if (!Number.isFinite(time) || time > now) continue;
      // Atom can supply a separate self link for the XML version of an entry.
      const links = [item.link].flat();
      const article = links.find((entry) => !entry?.["@_rel"] || entry["@_rel"] === "alternate");
      const link = typeof article === "string" ? article : article?.["@_href"];
      if (typeof link !== "string" || link.length > 4096) continue;
      const href = link.replace(/&amp;/gi, "&");
      if (!URL.canParse(href)) continue;
      const url = new URL(href);
      if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password) continue;
      url.hash = "";
      for (const key of [...url.searchParams.keys()]) {
        if (/^(?:utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
      }
      url.searchParams.sort();
      const title = cleanHeadline(item.title);
      if (!title) continue;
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

type ReadSchedule = (url: string) => Promise<string>;

async function laborCalendar(
  { title, eventKind, page, backup }: (typeof releases)[number],
  schedule: ReadSchedule,
) {
  const url = bls + page + ".htm";
  const html = await schedule(url);
  const table =
    html.split(/<table\b[^>]*\bclass\s*=\s*["'][^"']*\brelease-list\b[^"']*["'][^>]*>/i)[1]
      ?.split(/<\/table>/i)[0] ?? "";
  const times: number[] = [];
  const withdrawn = new Set<number>();
  for (const row of table.split(/<\/tr>/i)) {
    const [, date, clock] = [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((cell) =>
      cell[1]
        .replace(/<[^>]*>/g, "")
        .replace(/&nbsp;|&#160;/gi, " ")
        .replace(/\s+/g, " ")
        .trim(),
    );
    if (date && /\b(?:cancell?ed|postponed)\b/i.test(row)) {
      withdrawn.add(Date.parse(date + " 00:00 UTC"));
      continue;
    }
    // Date.parse can turn missing or malformed clocks into midnight or a different hour.
    if (!date || !clock) continue;
    const start = clock.replace(/([AP])\.M\.$/i, "$1M");
    if (!/^(?:(?:0?[1-9]|1[0-2]):[0-5]\d [ap]m|(?:[01]?\d|2[0-3]):[0-5]\d)$/i.test(start)) continue;
    // BLS times are Eastern. Use the release day's offset, including daylight saving.
    const day = date.match(/\b(\d{1,2}),?\s+\d{4}$/)?.[1];
    const noon = Date.parse(date + " 12:00 UTC");
    if (!day || new Date(noon).getUTCDate() !== +day) continue;
    const zone = eastern.formatToParts(noon).find((part) => part.type === "timeZoneName")?.value;
    if (!zone) continue;
    const time = Date.parse(date + " " + start + " " + zone);
    if (Number.isFinite(time)) times.push(time);
  }
  // Source schedules checked December 19, 2026. Backups expire with the events.
  const now = Date.now();
  const saved = !times.some((time) => time > now);
  if (saved) {
    for (const day of backup) {
      if (!withdrawn.has(Date.parse(day))) times.push(Date.parse(day + "T13:30:00Z"));
    }
  }
  return times.map((time) => ({ title, eventKind, url, source: "BLS", time, backup: saved }));
}

async function economicCalendar(schedule: ReadSchedule) {
  const calendar = await schedule(bea + "/ics/online-calendar-subscription.ics");
  const events: BriefingItem[] = [];
  const withdrawn = new Set<EventKind>();
  for (const entry of calendar
    .replace(/\r?\n[ \t]/g, "")
    .split("BEGIN:VEVENT")
    .slice(1)) {
    const summary = entry.match(/^SUMMARY:(.+)/m)?.[1] ?? "";
    const eventKind = /^Personal Income and Outlays/.test(summary)
      ? "pce"
      : /^(?:GDP \(|Gross Domestic Product\b(?!\s+(?:by|for)\b))/i.test(summary)
        ? "gdp"
        : null;
    if (!eventKind) continue;
    if (/^STATUS:CANCELLED\s*$/im.test(entry)) {
      withdrawn.add(eventKind);
      continue;
    }
    const date = entry.match(
      /^DTSTART(?:;VALUE=DATE-TIME)?:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/m,
    );
    if (!date) continue;
    const [, year, month, day, hour, minute, second] = date;
    const stamp = `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`;
    const time = Date.parse(stamp);
    if (!Number.isFinite(time) || new Date(time).toISOString() !== stamp) continue;
    events.push({ eventKind, title: beaTitles[eventKind], url: bea, source: "BEA", time });
  }
  // A cancelled release in a valid feed must not reappear as a saved date.
  if (!events.length) {
    for (const eventKind of ["gdp", "pce"] as const) {
      if (withdrawn.has(eventKind)) continue;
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

async function policyCalendar(schedule: ReadSchedule) {
  const html = await schedule(fed);
  const times: number[] = [];
  // The Fed publishes a meeting date range here, not an exact announcement time.
  const sections = html.split(/(\d{4})\s+FOMC\s+Meetings/i);
  for (let i = 1; i < sections.length; i += 2) {
    const year = sections[i];
    const rows = sections[i + 1].split("fomc-meeting__month").slice(1);
    for (const row of rows) {
      const month = row.match(/<strong>\s*([A-Za-z /]+)\s*<\/strong>/i)?.[1];
      const end = row.match(/fomc-meeting__date[^>]*>\s*\d+\s*(?:-|\u2013|&ndash;)\s*(\d+)/i)?.[1];
      if (!month || !end) continue;
      const time = meetingEnd(year, month, end);
      if (time !== null) times.push(time);
    }
  }
  const now = Date.now();
  const saved = !times.some((time) => isUpcoming({ time, dateOnly: true }, now));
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

async function publisherNews() {
  // Merge both publishers when available. After the initial window a single
  // usable feed is enough, while an empty or broken feed never wins the race.
  const first = Promise.withResolvers<BriefingItem[]>();
  const requests = [
    headlines("CoinDesk", "https://www.coindesk.com/arc/outboundfeeds/rss/"),
    headlines("Cointelegraph", "https://cointelegraph.com/rss"),
  ].map(async (request) => {
    const rows = await request;
    if (rows.length) first.resolve(rows);
    return rows;
  });
  const windowElapsed = Promise.withResolvers<void>();
  const timer = setTimeout(windowElapsed.resolve, 600);
  try {
    return await Promise.race([
      Promise.all(requests).then((groups) => groups.flat()),
      windowElapsed.promise.then(() => first.promise),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function loadNews() {
  const news = await priorityFeed(
    [publisherNews, () => headlines("Ethereum Foundation", "https://blog.ethereum.org/feed.xml")],
    (results) => results.find((rows) => rows?.length) ?? null,
    (rows) => rows.length > 0,
    1250,
    3500,
  );
  const links = new Set<string>();
  const titles = new Set<string>();
  return (news ?? [])
    .sort((a, b) => b.time - a.time)
    .filter(({ url, title }) => {
      if (links.has(url)) return false;
      links.add(url);
      // Preserve numbers, signs and questions, which can change the meaning.
      const key = title
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201c\u201d]/g, '"');
      if (titles.has(key)) return false;
      titles.add(key);
      return true;
    });
}

let loadingNews: Promise<BriefingItem[]> | undefined;

export function getNews() {
  loadingNews ??= loadNews().finally(() => {
    loadingNews = undefined;
  });
  return loadingNews;
}

async function loadCalendar() {
  // A single deadline also covers stalled response bodies and fetch implementations
  // that ignore abort. Each unfinished source applies only its own saved dates.
  const controller = new AbortController();
  const deadline = Promise.withResolvers<string>();
  const timer = setTimeout(() => {
    deadline.resolve("");
    controller.abort();
  }, 2000);
  const schedule: ReadSchedule = (url) =>
    Promise.race([read(url, 21600, controller.signal), deadline.promise]);
  try {
    const calendars = await Promise.allSettled([
      economicCalendar(schedule),
      policyCalendar(schedule),
      ...releases.map((release) => laborCalendar(release, schedule)),
    ]);
    const now = Date.now();
    const events = calendars
      .flatMap((result) => (result.status === "fulfilled" ? result.value : []))
      .filter((item) => isUpcoming(item, now));
    // Distinct releases can share a timestamp, including GDP and PCE.
    return [...new Map(events.map((item) => [item.eventKind + ":" + item.time, item])).values()].sort(
      (a, b) => a.time - b.time,
    );
  } finally {
    clearTimeout(timer);
  }
}

let loadingCalendar: Promise<BriefingItem[]> | undefined;

export function getCalendar() {
  loadingCalendar ??= loadCalendar().finally(() => {
    loadingCalendar = undefined;
  });
  return loadingCalendar;
}

export async function getBriefing() {
  const [news, events] = await Promise.all([getNews(), getCalendar()]);
  return { news, events };
}
