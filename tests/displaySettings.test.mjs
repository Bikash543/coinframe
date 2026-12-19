import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDisplay, marketFromLocation } from "../src/features/displaySettings.ts";
test("workspace settings survive corrupt storage and guard chart intervals", () => {
  assert.deepEqual(parseDisplay("{"), parseDisplay(null));
  assert.equal(parseDisplay('{"interval":12}').interval, 60);
  const settings = parseDisplay(
    JSON.stringify({
      symbol: "SOL",
      compact: true,
      interval: 240,
      newsOn: false,
      compared: ["BTC", "SOL", "BTC", "ETH", "XRP", "LINK"],
    }),
  );
  assert.equal(settings.interval, 240);
  assert.equal(settings.newsOn, false);
  assert.deepEqual(settings.compared, ["BTC", "SOL", "ETH", "XRP"]);
});
test("only catalog symbols can initialize a chart from a link", () => {
  assert.equal(marketFromLocation("?market=eth", ["BTC", "ETH"]), "ETH");
  assert.equal(marketFromLocation("?market=QC", ["BTC", "ETH"]), null);
});
