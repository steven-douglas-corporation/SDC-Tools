import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkin,
  checkSecretExpiry,
  emptyState,
  MAX_REMINDERS,
  raise,
  resolve,
  sweep,
  type CheckConfig,
} from "../src/rules.ts";

// Eastern is UTC-5 in December. Wednesday 2026-12-02 19:00 Eastern:
const WED_7PM = new Date("2026-12-03T00:00:00Z");
const hours = (d: Date, h: number) => new Date(d.getTime() + h * 3_600_000);
const eastern = (day: string, hour: number) => hours(new Date(`${day}T00:00:00Z`), hour + 5);

const BACKUP: CheckConfig = { name: "nightly-backup", label: "The nightly database backup", maxAgeHours: 26 };
const alert = {
  source: "reports",
  key: "hours-load",
  title: "Hours data is out of date",
  detail: "No load since 6:00",
};

test("a new problem posts once; repeats are counted, not posted", () => {
  const s = emptyState();
  const first = raise(s, alert, WED_7PM);
  assert.equal(first.length, 1);
  assert.equal(first[0].kind, "opened");
  assert.equal(first[0].title, "Hours data is out of date");
  assert.deepEqual(first[0].lines, ["No load since 6:00"]);

  assert.deepEqual(raise(s, alert, hours(WED_7PM, 1)), []);
  assert.deepEqual(raise(s, alert, hours(WED_7PM, 2)), []);
  assert.equal(s.problems["reports/hours-load"].count, 3);
});

test("resolving an open problem posts once; resolving nothing is silent", () => {
  const s = emptyState();
  raise(s, alert, WED_7PM);
  const done = resolve(s, "reports", "hours-load", hours(WED_7PM, 3));
  assert.equal(done.length, 1);
  assert.equal(done[0].kind, "resolved");
  assert.equal(done[0].title, "Resolved: Hours data is out of date");
  assert.deepEqual(s.problems, {});
  assert.deepEqual(resolve(s, "reports", "hours-load", hours(WED_7PM, 4)), []);
});

test("a successful check-in posts nothing", () => {
  const s = emptyState();
  assert.deepEqual(checkin(s, BACKUP, "ok", WED_7PM), []);
  assert.deepEqual(checkin(s, BACKUP, "ok", hours(WED_7PM, 24)), []);
});

test("a failed check-in opens a problem and the next success clears it", () => {
  const s = emptyState();
  const failed = checkin(s, BACKUP, "fail", WED_7PM, "2 item(s) failed");
  assert.equal(failed.length, 1);
  assert.equal(failed[0].title, "The nightly database backup failed");
  assert.deepEqual(failed[0].lines, ["2 item(s) failed"]);

  const ok = checkin(s, BACKUP, "ok", hours(WED_7PM, 24));
  assert.equal(ok.length, 1);
  assert.equal(ok[0].kind, "resolved");
  assert.deepEqual(s.problems, {});
});

test("a backup that never runs is reported after 26 hours, once", () => {
  const s = emptyState();
  checkin(s, BACKUP, "ok", WED_7PM);
  assert.deepEqual(sweep(s, [BACKUP], hours(WED_7PM, 25)), [], "25 hours is still on time");

  const late = sweep(s, [BACKUP], hours(WED_7PM, 26.5));
  assert.equal(late.length, 1);
  assert.equal(late[0].kind, "opened");
  assert.equal(late[0].title, "The nightly database backup has not run");
  assert.match(late[0].lines[0], /last successful run was Dec 2, 2026, 7:00 PM/);

  assert.deepEqual(sweep(s, [BACKUP], hours(WED_7PM, 26.6)), [], "the next pass says nothing more");
  assert.equal(s.problems["nightly-backup/late"].count, 1);

  const back = checkin(s, BACKUP, "ok", hours(WED_7PM, 48));
  assert.equal(back.length, 1);
  assert.equal(back[0].kind, "resolved");
});

test("a job that has never checked in is measured from when monitoring started", () => {
  const s = emptyState();
  assert.deepEqual(sweep(s, [BACKUP], WED_7PM), []);
  assert.deepEqual(sweep(s, [BACKUP], hours(WED_7PM, 25)), []);
  const late = sweep(s, [BACKUP], hours(WED_7PM, 27));
  assert.equal(late.length, 1);
  assert.match(late[0].lines[0], /has not reported a successful run since monitoring started/);
});

test("an open problem gets one reminder per business day, after 8am, five at most", () => {
  const s = emptyState();
  raise(s, alert, eastern("2026-12-03", 19)); // Thursday evening

  assert.deepEqual(sweep(s, [], eastern("2026-12-03", 21)), [], "same day: nothing");
  assert.deepEqual(sweep(s, [], eastern("2026-12-04", 7)), [], "Friday before 8am: nothing");

  const fri = sweep(s, [], eastern("2026-12-04", 8));
  assert.equal(fri.length, 1);
  assert.equal(fri[0].kind, "reminder");
  assert.equal(fri[0].title, "Still open: Hours data is out of date");
  assert.deepEqual(sweep(s, [], eastern("2026-12-04", 15)), [], "only one on Friday");

  assert.deepEqual(sweep(s, [], eastern("2026-12-05", 10)), [], "Saturday: nothing");
  assert.deepEqual(sweep(s, [], eastern("2026-12-06", 10)), [], "Sunday: nothing");

  let sent = 1;
  for (const day of ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14"]) {
    sent += sweep(s, [], eastern(day, 9)).length;
  }
  assert.equal(sent, MAX_REMINDERS);
  assert.ok(s.problems["reports/hours-load"], "it stays open after the last reminder");
});

test("the mail secret warns 30 days before it expires and clears when renewed", () => {
  const s = emptyState();
  assert.deepEqual(checkSecretExpiry(s, undefined, WED_7PM), []);
  assert.deepEqual(checkSecretExpiry(s, "2027-06-01", WED_7PM), []);

  const warn = checkSecretExpiry(s, "2026-12-20", WED_7PM);
  assert.equal(warn.length, 1);
  assert.equal(warn[0].severity, "warning");
  assert.match(warn[0].lines[0], /expires on 2026-12-20 \(17 days\)/);
  assert.deepEqual(checkSecretExpiry(s, "2026-12-20", hours(WED_7PM, 1)), []);

  const renewed = checkSecretExpiry(s, "2028-12-01", hours(WED_7PM, 2));
  assert.equal(renewed.length, 1);
  assert.equal(renewed[0].kind, "resolved");
});
