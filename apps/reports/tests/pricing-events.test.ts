import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eventsForViewer, isProjectsPricingEvent } from "../src/lib/pricing-events";

const ev = (columnName: string, cellKey?: string, tab = "Projects") => ({ tab, columnName, cellKey });

test("Sales Price, Change Quote, Total and Net Terms changes are pricing events", () => {
  assert.ok(isProjectsPricingEvent(ev("Sales Price", "jobField__12__salesPrice")));
  assert.ok(isProjectsPricingEvent(ev("Change Quote", "jobField__12__changeQuote")));
  assert.ok(isProjectsPricingEvent(ev("Total", "jobField__12__totalPrice")));
  assert.ok(isProjectsPricingEvent(ev("Net Terms", "jobField__12__netTerms")));
  // No cell key (a bulk change): the column name decides.
  assert.ok(isProjectsPricingEvent(ev("Sales Price")));
});

test("other Projects cells, and same-named columns on other tabs, are not", () => {
  assert.equal(isProjectsPricingEvent(ev("Parts Cost Quoted", "jobField__12__costQuoted")), false);
  assert.equal(isProjectsPricingEvent(ev("Software Quoted Hours", "quoted__12__10-313")), false);
  assert.equal(isProjectsPricingEvent(ev("Status", "jobField__12__status")), false);
  assert.equal(isProjectsPricingEvent(ev("Total", undefined, "Monthly ETC")), false);
});

test("a viewer without projects:pricing never receives a pricing event; one with it receives all", () => {
  const events = [ev("Sales Price", "jobField__12__salesPrice"), ev("Status", "jobField__12__status"), ev("Total", "jobField__12__totalPrice")];
  assert.equal(eventsForViewer(events, true), events);
  assert.deepEqual(eventsForViewer(events, false), [events[1]]);
  assert.deepEqual(eventsForViewer([events[0]], false), []);
  const plain = [events[1]];
  assert.equal(eventsForViewer(plain, false), plain, "nothing removed: same array, no copy");
});

// The rule only protects anyone if the stream actually applies it.
test("the live change stream filters events through eventsForViewer", () => {
  const src = readFileSync(join(__dirname, "..", "src", "app", "api", "realtime", "stream", "route.ts"), "utf8");
  assert.match(src, /eventsForViewer\(payload\.events, hasPermission\(role, "projects:pricing"\)\)/);
});
