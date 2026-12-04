import { test } from "node:test";
import assert from "node:assert/strict";
import { expectedButtonPassword, matchesButtonPassword, type ButtonGate } from "../src/lib/button-password";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { APP_VERSION, appBuildLabel, appVersionLabel, shortVersion } from "../src/lib/app-version";

// The phrase behind every protected button, changed on 2026-08-04. It used to be
// declared in five places AND overridden by two .env values, so "change the
// password" was a seven-thing search in which missing one would leave the old
// phrase working on some buttons and not others. These tests are the guard against
// that: they assert every gate agrees, without ever writing the phrase down more
// than once.
//
// The phrase itself is deliberately NOT hardcoded here. A test that spells it out is
// one more place to update, and it would put the phrase in a file that ships to
// nobody but is read by everybody.
// Projects, Standard Sheet and Audit Log were retired from this list 2026-08-18
// — those three are role checks now (lib/permissions.ts), not a shared phrase.
const GATES: ButtonGate[] = ["submit", "confirm"];

// Read once from the module rather than restated — this is the value under test.
const PHRASE = expectedButtonPassword("submit");

test("every gate accepts the current shared phrase", () => {
  for (const gate of GATES) {
    assert.equal(matchesButtonPassword(PHRASE, gate), true, `${gate} rejected the shared phrase`);
  }
});

test("the previous phrase no longer works on ANY gate", () => {
  // The one place the old phrase appears, because "it no longer works" is exactly
  // what has to be provable. Both casings, since the gates compare exactly.
  for (const old of ["sdcautomation", "SDCAutomation"]) {
    for (const gate of GATES) {
      assert.equal(matchesButtonPassword(old, gate), false, `${gate} still accepts the old phrase "${old}"`);
    }
  }
});

test("a wrong phrase is rejected everywhere", () => {
  for (const gate of GATES) {
    assert.equal(matchesButtonPassword("", gate), false);
    assert.equal(matchesButtonPassword("sdc", gate), false, "comparison is case-sensitive");
    assert.equal(matchesButtonPassword(`${PHRASE} `, gate), false, "trailing space is not trimmed away");
    assert.equal(matchesButtonPassword(`${PHRASE}x`, gate), false);
  }
});

test("both gates resolve to the same phrase unless overridden", () => {
  // No per-gate env override is set in the test environment, so they must agree.
  // If one of these ever diverges silently, this is what catches it.
  const distinct = new Set(GATES.map((g) => expectedButtonPassword(g)));
  assert.equal(distinct.size, 1, "gates disagree about the shared phrase");
});

test("the comparison does not depend on input length", () => {
  // Both sides are hashed before comparing, so timingSafeEqual always sees equal
  // lengths. A short and a very long attempt must both simply return false rather
  // than throwing, which is what a raw timingSafeEqual on the strings would do.
  assert.equal(matchesButtonPassword("x", "submit"), false);
  assert.equal(matchesButtonPassword("x".repeat(5000), "submit"), false);
});

// ── Application version (one source, shown in the sidebar) ──────────────────

test("the app version is a real version, not a placeholder", () => {
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+/, `APP_VERSION looks unset: "${APP_VERSION}"`);
});

test("the version label is formatted the way the sidebar shows it", () => {
  assert.equal(appVersionLabel(), `Version ${APP_VERSION}`);
});

test("the sidebar shows the version people quote and when the app was last updated, in SDC's time", () => {
  const v = "3.0.57+9e6c472";
  assert.equal(shortVersion(v), "3.0.57");
  assert.equal(appBuildLabel("2026-12-04T02:34:40.776Z", v), "Version 3.0.57 · Dec 3, 9:34 PM");
  assert.equal(appBuildLabel("2026-07-01T16:05:00Z", v), "Version 3.0.57 · Jul 1, 12:05 PM", "daylight time too");
  // With no build time, or one that cannot be read, just the version.
  assert.equal(appBuildLabel(null, v), "Version 3.0.57");
  assert.equal(appBuildLabel("yesterday", v), "Version 3.0.57");
});

// The one version number is worked out by scripts/app-version.js at the repository root. It is
// CommonJS because the server's scripts are, and tested here because this is the suite CI runs.
const version = createRequire(import.meta.url)("../../../scripts/app-version.js");
const HEAD = "9e6c47218d8997b6925f242b4ea02ec4fd53e8dc";

test("the version is the VERSION file, the changes since, and the commit", () => {
  assert.equal(version.baseFrom(" 3.0 "), "3.0", "space and the line end around it are ignored");
  assert.equal(version.baseFrom("3.0.1"), null, "the third part is never typed");
  assert.equal(version.baseFrom("three"), null);
  assert.equal(version.versionFrom("3.0", 57, HEAD), "3.0.57+9e6c472");
  assert.equal(version.versionFrom("3.0", 0, null), "3.0.0", "no git to ask");
  assert.equal(version.versionFrom(null, 4, HEAD), "0.0.4+9e6c472", "no VERSION file is plain to see");
  assert.ok(version.versionFrom("12.34", 99999, HEAD).length <= 32, "fits the columns that store it");
});

test("the repository's own VERSION file is one this code reads", () => {
  const text = readFileSync(fileURLToPath(new URL("../../../VERSION", import.meta.url)), "utf8");
  assert.notEqual(version.baseFrom(text), null, `VERSION must be two numbers with a dot, got "${text.trim()}"`);
});

test("the count is of changes that reached master since VERSION was last edited", () => {
  const asked: string[][] = [];
  const git = (args: string[]) => {
    asked.push(args);
    if (args[0] === "rev-parse") return HEAD;
    if (args[0] === "log") return "a".repeat(40);
    return "57";
  };
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  assert.match(version.readVersion(root, git), /^\d+\.\d+\.57\+9e6c472$/);
  assert.deepEqual(asked[2], ["rev-list", "--count", "--first-parent", `${"a".repeat(40)}..HEAD`]);
  // With no git at all it still answers, and never throws.
  const none = version.readVersion(root, () => {
    throw new Error("no git");
  });
  assert.match(none, /^\d+\.\d+\.0$/);
});
