import test from "node:test";
import assert from "node:assert/strict";
import { formatCarrier, parseTrackingNumbers, trackingUrl } from "../src/lib/tracking-numbers";

// Tracking numbers out of Total ETO's free-text Custom2. The cases are the warehouse plan's
// (tools/data-warehouse/INBOUND-TRACKING-PLAN.md §5.2), with made-up numbers.

const parse = (s: string | null) => parseTrackingNumbers(s).map((t) => [t.number, t.carrier]);

test("the same number typed twice is one", () => {
  assert.deepEqual(parse("1Z999AA10123456784, 1Z999AA10123456784"), [["1Z999AA10123456784", "ups"]]);
});

test("a carrier word applies to the numbers after it", () => {
  assert.deepEqual(parse("DHL 1234567890 DHL 2345678901"), [
    ["1234567890", "dhl"],
    ["2345678901", "dhl"],
  ]);
  // A typed carrier wins over the number's format (12 digits reads as FedEx).
  assert.deepEqual(parse("UPS 123456789012"), [["123456789012", "ups"]]);
  assert.deepEqual(parse("fed ex 123456789012345"), [["123456789012345", "fedex"]]);
});

test("separators: semicolons, commas, line breaks", () => {
  assert.deepEqual(parse(" 1234567890; 123456789012"), [
    ["1234567890", "dhl"],
    ["123456789012", "fedex"],
  ]);
  assert.deepEqual(parse("1234567890\n9400111899223344556677"), [
    ["1234567890", "dhl"],
    ["9400111899223344556677", "usps"],
  ]);
});

test("a UPS number written with spaces is joined", () => {
  assert.deepEqual(parse("1Z 999 AA1 01 2345 6784"), [["1Z999AA10123456784", "ups"]]);
});

test("words that aren't tracking numbers are dropped", () => {
  assert.deepEqual(parse("BI-FACIAL CHAMBERS"), []);
  assert.deepEqual(parse(""), []);
  assert.deepEqual(parse(null), []);
  // Long enough with 6+ digits, but no known format: kept, carrier unknown.
  assert.deepEqual(parse("AB12345678CD"), [["AB12345678CD", null]]);
});

test("format carriers", () => {
  assert.equal(formatCarrier("1Z999AA10123456784"), "ups");
  assert.equal(formatCarrier("123456789012"), "fedex");
  assert.equal(formatCarrier("123456789012345"), "fedex");
  assert.equal(formatCarrier("1234567890"), "dhl");
  assert.equal(formatCarrier("9400111899223344556677"), "usps");
  assert.equal(formatCarrier("12345"), null);
});

test("links go to the carrier's own page; no carrier, no link", () => {
  assert.equal(trackingUrl({ number: "1Z999AA10123456784", carrier: "ups" }), "https://www.ups.com/track?tracknum=1Z999AA10123456784");
  assert.match(trackingUrl({ number: "123456789012", carrier: "fedex" })!, /^https:\/\/www\.fedex\.com\/.*123456789012$/);
  assert.equal(trackingUrl({ number: "AB12345678CD", carrier: null }), null);
});
