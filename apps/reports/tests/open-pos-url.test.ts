import test from "node:test";
import assert from "node:assert/strict";
import { openPosHref, openPosViewParams, readOpenPosParams } from "../src/lib/open-pos-url";

test("open-pos url: no params is Cards with nothing to land on", () => {
  assert.deepEqual(readOpenPosParams(undefined), { view: "cards", focus: null });
  assert.deepEqual(readOpenPosParams({}), { view: "cards", focus: null });
});

test("open-pos url: an unknown view falls back to Cards; case and spaces don't matter", () => {
  assert.equal(readOpenPosParams({ view: "gantt" }).view, "cards");
  assert.equal(readOpenPosParams({ view: " Timeline " }).view, "timeline");
  assert.equal(readOpenPosParams({ view: "table" }).view, "table");
});

test("open-pos url: job lands on its project group, with an optional PO in it", () => {
  assert.deepEqual(readOpenPosParams({ view: "timeline", job: "1118" }).focus, { kind: "projects", key: "1118" });
  assert.deepEqual(readOpenPosParams({ job: "1118", po: "PO-77" }).focus, { kind: "projects", key: "1118", po: "PO-77" });
});

test("open-pos url: supplier lands on its group; job wins when both are given", () => {
  assert.deepEqual(readOpenPosParams({ supplier: "Acme" }).focus, { kind: "suppliers", key: "Acme" });
  assert.equal(readOpenPosParams({ job: "1118", supplier: "Acme" }).focus?.kind, "projects");
});

test("open-pos url: a PO alone is a PO landing; blank values are ignored", () => {
  assert.deepEqual(readOpenPosParams({ po: "PO-77" }).focus, { kind: "po", po: "PO-77" });
  assert.equal(readOpenPosParams({ job: "  ", po: "" }).focus, null);
});

test("open-pos url: Cards writes no view param; the others write theirs", () => {
  assert.deepEqual(openPosViewParams("cards"), {});
  assert.deepEqual(openPosViewParams("timeline"), { view: "timeline" });
});

test("open-pos url: links in", () => {
  assert.equal(openPosHref({}), "/open-pos");
  assert.equal(openPosHref({ view: "timeline", job: "1118" }), "/open-pos?view=timeline&job=1118");
  assert.equal(openPosHref({ view: "cards", supplier: "A & B" }), "/open-pos?supplier=A+%26+B");
});
