import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { after, mock, test } from "node:test";
import { setImmediate } from "node:timers/promises";

const hooks = registerHooks({
  resolve(name, context, next) {
    if(name === "@/lib/calendarScenarios") return next(new URL("../src/lib/calendarScenarios.ts",import.meta.url).href,context);
    return next(name,context);
  },
});
after(()=>hooks.deregister());

// Capture the hook's real store subscriptions without mounting a browser renderer.
const react = createRequire(import.meta.url)("react");
const hook = mock.method(react, "useSyncExternalStore", (_, snapshot) => snapshot());
after(() => hook.mock.restore());

const now = Date.UTC(2026, 11, 20);
const story = { title: "Headline", url: "https://feed.test/story", source: "Feed", time: now };
const event = { ...story, title: "Event", time: now + 86_400_000 };

async function setup(t) {
  // Each test needs fresh module-scoped news and calendar stores.
  const briefing = await import("../src/features/useBriefing.ts?" + encodeURIComponent(t.name));
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  globalThis.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  globalThis.document = Object.assign(new EventTarget(), { hidden: false });
  const requests = [];
  t.mock.method(globalThis, "fetch", (url, { signal }) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    requests.push({ url, signal, resolve, reject });
    return promise;
  });
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
    delete navigator.onLine;
  });
  async function tick(ms = 0) {
    t.mock.timers.tick(ms);
    await setImmediate();
  }
  return {
    requests,
    tick,
    async nextAfter(delay) {
      const count = requests.length;
      await tick(delay - 1);
      assert.equal(requests.length, count);
      await tick(1);
      assert.equal(requests.length, count + 1);
      return requests.at(-1);
    },
    watchHeadlines: briefing.watchHeadlines,
    mount(initial, calendar = false) {
      const read = () => briefing.useBriefing(initial, calendar);
      let state = read();
      const [subscribe] = hook.mock.calls.at(-1).arguments;
      const stop = subscribe(() => {
        state = read();
      });
      return {
        get state() {
          return state;
        },
        stop,
      };
    },
    hide(hidden) {
      document.hidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    },
    online(online) {
      navigator.onLine = online;
      window.dispatchEvent(new Event(online ? "online" : "offline"));
    },
  };
}

test("overview, news and alerts share one poll while the calendar refreshes independently", async (t) => {
  const { mount, watchHeadlines, requests, tick, nextAfter } = await setup(t);
  const preview = mount();
  const initial = { news: [story], events: [] };
  const page = mount(initial);
  const received = [];
  const stopAlerts = watchHeadlines((items) => received.push(items));
  const calendar = mount(undefined, true);
  await tick();
  assert.equal(page.state.data, initial);
  assert.equal(preview.state.busy, true);
  assert.deepEqual(
    requests.map((r) => r.url),
    ["/api/briefing?news=1", "/api/briefing?calendar=1"],
  );
  requests[0].resolve(
    Response.json({ news: [null, story, { ...story, url: "http://feed.test" }], events: [event] }),
  );
  requests[1].resolve(Response.json({ news: [story], events: [event] }));
  await tick();
  assert.equal(preview.state.data, page.state.data);
  assert.deepEqual(page.state.data, initial);
  assert.deepEqual(received, [[story]]);
  assert.deepEqual(calendar.state.data, { news: [], events: [event] });
  preview.stop();
  page.stop();
  const headlines = await nextAfter(60_000);
  assert.equal(headlines.url, "/api/briefing?news=1");
  assert.deepEqual(received, [[story]]);
  stopAlerts();
  assert.equal(headlines.signal.aborted, true);

  const hourly = await nextAfter(3_600_000 - 60_000);
  assert.equal(hourly.url, "/api/briefing?calendar=1");
  hourly.resolve(new Response(null, { status: 503 }));
  await tick();
  assert.equal(calendar.state.failed, true);
  assert.deepEqual(calendar.state.data.events, [event]);
  const retry = await nextAfter(60_000);
  assert.equal(retry.url, hourly.url);
  calendar.stop();
  assert.equal(retry.signal.aborted, true);
});

test("hidden and offline feeds pause, preserve data and discard responses from before reconnect", async (t) => {
  const { mount, watchHeadlines, requests, tick, hide, online } = await setup(t);
  const page = mount();
  const received = [];
  const stopAlerts = watchHeadlines((items) => received.push(items));
  await tick();
  hide(true);
  assert.equal(requests[0].signal.aborted, true);
  await tick(60_000);
  assert.equal(requests.length, 1);
  hide(false);
  await tick();
  requests[1].resolve(Response.json({ news: [story] }));
  await tick();
  const last = page.state.data;
  await tick(60_000);
  online(false);
  assert.equal(requests[2].signal.aborted, true);
  assert.equal(page.state.failed, true);
  assert.equal(page.state.busy, false);
  assert.equal(page.state.data, last);
  await tick(60_000);
  assert.equal(requests.length, 3);
  online(true);
  await tick();
  page.state.retry();
  assert.equal(requests.length, 4);
  requests[0].resolve(Response.json({ news: [{ ...story, title: "Old" }] }));
  await tick();
  assert.equal(page.state.busy, true);
  const fresh = { ...story, title: "New" };
  requests[3].resolve(Response.json({ news: [fresh] }));
  await tick();
  requests[2].reject(new Error("Late failure"));
  await tick();
  assert.equal(page.state.failed, false);
  assert.equal(page.state.checkedAt, Date.now());
  assert.deepEqual(page.state.data.news, [fresh]);
  assert.deepEqual(received, [[story], [fresh]]);
  stopAlerts();
  page.stop();
});

test("timeouts back off, a success resets retries and visibility honors the minimum gap", async (t) => {
  const { mount, requests, tick, hide, nextAfter } = await setup(t);
  const page = mount();
  await tick();
  const first = requests[0];
  first.signal.addEventListener("abort", () => first.reject(first.signal.reason));
  await tick(7_999);
  assert.equal(first.signal.aborted, false);
  await tick(1);
  assert.equal(first.signal.aborted, true);
  assert.equal(page.state.failed, true);
  for (const delay of [15_000, 30_000, 60_000]) {
    const retry = await nextAfter(delay);
    retry.resolve(new Response(null, { status: 503 }));
    await tick();
  }
  const recovery = await nextAfter(60_000);
  recovery.resolve(Response.json({ news: [story] }));
  await tick();
  const checkedAt = page.state.checkedAt;
  hide(true);
  await tick(10_000);
  hide(false);
  const resumed = await nextAfter(5_000);
  resumed.resolve(Response.json({ news: [] }));
  await tick();
  assert.equal(page.state.failed, true);
  assert.equal(page.state.checkedAt, checkedAt);
  assert.deepEqual(page.state.data.news, [story]);
  await nextAfter(15_000);
  page.stop();
});

test("an expired-only cached calendar cannot hide the upcoming schedule or delay a retry", async t => {
  const {mount,requests,tick,nextAfter} = await setup(t);
  const initial={news:[],events:[event]};
  const page=mount(initial,true);
  await tick();
  const expired={...event,time:now-1,dateOnly:true};
  requests[0].resolve(Response.json({events:[expired]}));
  await tick();
  assert.equal(page.state.failed,true);
  assert.equal(page.state.data,initial);
  const retry=await nextAfter(60_000);
  retry.resolve(Response.json({events:[expired,event]}));
  await tick();
  assert.equal(page.state.failed,false);
  assert.deepEqual(page.state.data.events,[event]);
  page.stop();
});
