import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { compileFunction } from "node:vm";
import { createElement, useId } from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const source = readFileSync(new URL("../src/features/WatchAccount.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  fileName: "WatchAccount.tsx",
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX,
  },
});
const load = compileFunction(outputText, ["exports", "require", "process", "window", "navigator"]);

function signup(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests = [];
  const redirects = [];
  const navigator = { onLine: true };
  const location = Object.assign(new URL("https://coinframe.test/signup"), {
    assign: (url) => redirects.push(url),
  });
  const window = Object.assign(new EventTarget(), { location, setTimeout, clearTimeout });
  const auth = {
    signInWithOAuth(request) {
      const { promise, resolve } = Promise.withResolvers();
      requests.push({ ...request, reply: (url) => resolve({ data: { url } }) });
      return promise;
    },
  };

  // Keep state, refs and effect cleanup across explicit renders of the signup panel.
  // Two clicks on one render exercise the gap before React commits a disabled button.
  let index, button;
  const slots = [];
  const react = {
    useId,
    useState(initial) {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = initial;
      return [
        slots[slot],
        (value) => {
          slots[slot] = value;
        },
      ];
    },
    useRef(current) {
      return (slots[index++] ??= { current });
    },
    useEffect(start, deps) {
      const slot = index++;
      const prior = slots[slot];
      if (prior && deps.every((value, i) => Object.is(value, prior.deps[i]))) return;
      prior?.stop?.();
      slots[slot] = { deps, stop: start() };
    },
  };
  t.after(() => slots.forEach((slot) => slot?.stop?.()));
  const capture = (render) => (type, props, key) => {
    if (type === "button") button = props;
    return render(type, props, key);
  };
  const deps = {
    react,
    "react/jsx-runtime": { ...jsx, jsx: capture(jsx.jsx), jsxs: capture(jsx.jsxs) },
    "@supabase/supabase-js": { createClient: () => ({ auth }) },
  };
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "http://localhost",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  };
  const exports = {};
  load(exports, (name) => deps[name] ?? { default: {} }, { env }, window, navigator);
  function render(ready = true) {
    index = 0;
    button = undefined;
    const html = renderToStaticMarkup(
      createElement(exports.AccountPanel, {
        account: { ready },
        initialMode: "signup",
        standalone: true,
      }),
    );
    assert.equal(html.match(/<button\b/g)?.length, 1);
    assert.doesNotMatch(html, /<(input|form)\b/);
    return { html, button, click: button.onClick };
  }
  return { render, requests, redirects, navigator, window };
}

test("signup waits for the session and sends rapid clicks to Google only once", async (t) => {
  const { render, requests, redirects } = signup(t);
  const checking = render(false);
  assert.equal(checking.button.disabled, true);
  await checking.click();
  assert.equal(requests.length, 0);
  const ready = render();
  assert.match(ready.html, /sign up with Google/i);
  assert.match(ready.html, /risk disclosure/i);
  const clicks = [ready.click(), ready.click()];
  assert.equal(render().button.disabled, true);
  await setImmediate();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].provider, "google");
  assert.equal(requests[0].options.redirectTo, "https://coinframe.test/login");
  assert.equal(requests[0].options.skipBrowserRedirect, true);
  requests[0].reply("https://provider.test/first");
  await Promise.all(clicks);
  assert.deepEqual(redirects, ["https://provider.test/first"]);
  assert.equal(render().button.disabled, true);
});

test("signup recovers from being offline before a click or while waiting for Google", async (t) => {
  const { render, requests, redirects, navigator } = signup(t);
  navigator.onLine = false;
  await render().click();
  assert.equal(requests.length, 0);
  const retry = render();
  assert.match(retry.html, /role="alert"/);
  assert.equal(retry.button.disabled, false);
  navigator.onLine = true;
  const pending = retry.click();
  assert.doesNotMatch(render().html, /role="alert"/);
  await setImmediate();
  navigator.onLine = false;
  requests[0].reply("https://provider.test/offline");
  await pending;
  assert.deepEqual(redirects, []);
  assert.equal(render().button.disabled, false);
  assert.match(render().html, /role="alert"/);
});

test("aborted navigation unlocks signup after the timeout without retrying automatically", async (t) => {
  const { render, requests, redirects } = signup(t);
  const pending = render().click();
  render();
  await setImmediate();
  requests[0].reply("https://provider.test/aborted");
  await pending;
  t.mock.timers.tick(11_999);
  assert.equal(render().button.disabled, true);
  t.mock.timers.tick(1);
  const retry = render();
  assert.equal(retry.button.disabled, false);
  assert.match(retry.html, /role="alert"/);
  assert.equal(requests.length, 1);
  const next = retry.click();
  await setImmediate();
  requests[1].reply("https://provider.test/retry");
  await next;
  assert.deepEqual(redirects, ["https://provider.test/aborted", "https://provider.test/retry"]);
});

test("restoring signup discards late Google responses without releasing a newer attempt", async (t) => {
  const { render, requests, redirects, window } = signup(t);
  const first = render().click();
  render();
  await setImmediate();
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  const restored = render();
  assert.equal(restored.button.disabled, false);
  const second = restored.click();
  render();
  await setImmediate();
  requests[0].reply("https://provider.test/stale");
  await first;
  assert.deepEqual(redirects, []);
  assert.equal(render().button.disabled, true);
  requests[1].reply("https://provider.test/current");
  await second;
  assert.deepEqual(redirects, ["https://provider.test/current"]);
});
