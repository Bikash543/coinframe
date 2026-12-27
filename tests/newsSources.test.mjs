import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const briefing = new URL("../src/lib/briefing.ts", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === briefing && ["./calendarScenarios", "./newsTone"].includes(specifier))
      return next(specifier + ".ts", context);
    return next(specifier, context);
  },
});
const { getNews } = await import(briefing);
hooks.deregister();

const desk = "https://www.coindesk.com";
const telegraph = "https://cointelegraph.com";
const backup = "https://blog.ethereum.org";
const now = Date.UTC(2026, 10, 9, 10);
const settle = () => new Promise((resolve) => setImmediate(resolve));

function item(title, url, secondsAgo = 10) {
  const date = new Date(now - secondsAgo * 1000).toUTCString();
  return `<item><title><![CDATA[${title}]]></title><link><![CDATA[${url}]]></link><pubDate>${date}</pubDate></item>`;
}

function rss(...items) {
  return new Response("<rss><channel>" + items.join("") + "</channel></rss>");
}

function fixture(t, fetchFeed) {
  const calls = [];
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url) => {
    const origin = new URL(url).origin;
    calls.push(origin);
    return fetchFeed(origin);
  });
  return calls;
}

test("merges publishers, keeps the newest edit and removes duplicate titles and tracking variants", async (t) => {
  const calls = fixture(t, (origin) =>
    origin === desk
      ? rss(
          item(
            "Bitcoin&#x2019;s <b>rally</b> &amp; demand",
            desk + "/btc?UTM_source=a&amp;z=1&amp;id=2#intro",
            5,
          ),
          item("Older edit", desk + "/btc?id=2&z=1&fbclid=12", 10),
          item("ETH +2%", desk + "/markets?id=1", 20),
          item("ETH -2%", desk + "/markets?id=2", 25),
        )
      : rss(
          item("BITCOIN's rally   & demand", telegraph + "/copy", 15),
          item("Bitcoin falls", telegraph + "/story?utm_campaign=feed#start", 1),
          item("Replaced title", telegraph + "/story", 8),
        ),
  );
  const news = await getNews();
  assert.deepEqual(calls, [desk, telegraph]);
  assert.deepEqual(
    news.map(({ title, url }) => [title, url]),
    [
      ["Bitcoin falls", telegraph + "/story"],
      ["Bitcoin\u2019s rally & demand", desk + "/btc?id=2&z=1"],
      ["ETH +2%", desk + "/markets?id=1"],
      ["ETH -2%", desk + "/markets?id=2"],
    ],
  );
  assert.equal(news[0].source, "Cointelegraph");
  assert.equal(news[0].classification.tone, "Bearish");
});

test("malformed sources, unsafe links and future dates cannot obscure a usable publisher", async (t) => {
  const calls = fixture(t, (origin) =>
    origin === desk
      ? new Response(
          "<!DOCTYPE rss><rss><channel>" + item("Blocked", desk + "/bad") + "</channel></rss>",
        )
      : rss(
          item("Future", telegraph + "/future", -1),
          item("Foreign", "https://cointelegraph.com.example.org/test"),
          item("Credentials", "https://user@cointelegraph.com/test"),
          item("HTTP", "http://cointelegraph.com/test"),
          item("Empty", ""),
          item("<i></i>", telegraph + "/untitled"),
          item("X".repeat(2001), telegraph + "/oversized"),
          item("Single <b>valid</b> story&#33;", telegraph + "/story"),
        ),
  );
  const news = await getNews();
  assert.deepEqual(calls, [desk, telegraph]);
  assert.deepEqual(
    news.map((row) => row.title),
    ["Single valid story!"],
  );
});

test("two misses start the backup immediately and select the published Atom article link", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = fixture(t, (origin) => {
    if (origin === desk) throw Error("offline");
    if (origin === telegraph) return new Response(null, { status: 503 });
    return new Response(`<feed><entry><title>Network update</title>
      <link rel="self" href="${backup}/self.xml"/><link rel="alternate" href="${backup}/post"/>
      <published>2026-11-09T09:00:00Z</published></entry></feed>`);
  });
  const news = await getNews();
  assert.deepEqual(calls, [desk, telegraph, backup]);
  assert.equal(news.length, 1);
  assert.equal(news[0].source, "Ethereum Foundation");
  assert.equal(news[0].url, backup + "/post");
});

test("concurrent reads share publishers and release usable rows without waiting on a stalled peer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const delayed = Promise.withResolvers();
  const calls = fixture(t, (origin) =>
    origin === desk ? delayed.promise : rss(item("Ready", telegraph + "/ready")),
  );
  const pending = Promise.all([getNews(), getNews()]);
  await settle();
  assert.deepEqual(calls, [desk, telegraph]);
  t.mock.timers.tick(600);
  const [one, two] = await pending;
  assert.deepEqual(one, two);
  delayed.resolve(rss(item("Late", desk + "/late")));
  await settle();
  t.mock.timers.tick(5000);
  assert.deepEqual(
    one.map((row) => row.title),
    ["Ready"],
  );
  assert.deepEqual(calls, [desk, telegraph]);
});

test("a slow pair starts the backup within the same request, even if one publisher already failed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = fixture(t, (origin) => {
    if (origin === desk) return rss();
    if (origin === telegraph) return new Promise(() => {});
    return rss(item("Backup article", backup + "/post"));
  });
  const pending = getNews();
  await settle();
  assert.deepEqual(calls, [desk, telegraph]);
  t.mock.timers.tick(1250);
  const news = await pending;
  assert.deepEqual(calls, [desk, telegraph, backup]);
  assert.equal(news[0].source, "Ethereum Foundation");
});

test("a total stall ends with an empty feed and the next request can recover", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let stalled = true;
  const calls = fixture(t, (origin) =>
    stalled ? new Promise(() => {}) : rss(item("Recovered", origin + "/post")),
  );
  const pending = getNews();
  await settle();
  t.mock.timers.tick(1250);
  await settle();
  assert.deepEqual(calls, [desk, telegraph, backup]);
  t.mock.timers.tick(2250);
  assert.deepEqual(await pending, []);
  stalled = false;
  const news = await getNews();
  assert.equal(news[0].title, "Recovered");
  assert.deepEqual(calls, [desk, telegraph, backup, desk, telegraph]);
});
