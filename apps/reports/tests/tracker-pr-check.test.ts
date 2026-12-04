import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_DIFF_CHARS,
  cardKeysIn,
  checkCardAgainstPr,
  promptFor,
  pullRequestCardIsAbout,
  readAnswer,
  type Ask,
  type CardToCheck,
  type PullRequestToCheck,
} from "../src/modules/tracker/pr-check";

const card: CardToCheck = {
  key: "OPENPO-1",
  title: "Show whether a PO has shipped, with its tracking number",
  description: null,
  checklist: [
    { body: "Tracking number column", done: false },
    { body: "Shipped indicator", done: false },
  ],
};
const pr: PullRequestToCheck = {
  number: 330,
  title: "Open POs: tracking column",
  body: "Tracker: OPENPO-1",
  diff: "diff --git a/x.ts b/x.ts\n+const tracking = po.trackingNumber;",
};

const answering =
  (answer: unknown): Ask =>
  async () =>
    typeof answer === "string" ? answer : JSON.stringify(answer);

test("card keys are read the way the PR check reads them", () => {
  assert.deepEqual(cardKeysIn("Tracker: DRAW-13"), ["DRAW-13"]);
  assert.deepEqual(cardKeysIn("tracker# svcsup-1"), ["SVCSUP-1"], "any case, # allowed");
  assert.deepEqual(cardKeysIn("tracker #svcsup-1"), [], "the : or # comes straight after the word, as in the PR check");
  assert.deepEqual(cardKeysIn("Fix\n\nTracker: OPENPO-1, OPENPO-3 and DW-16"), ["OPENPO-1", "OPENPO-3", "DW-16"]);
  assert.deepEqual(cardKeysIn("Tracker: TRACK-4\nTracker: TRACK-4"), ["TRACK-4"], "each once");
  assert.deepEqual(cardKeysIn("Encoding is UTF-8, per ISO-9001"), [], "a key needs the word tracker before it");
  assert.deepEqual(cardKeysIn("Tracker: DRAW-13. See also UTF-8."), ["DRAW-13"], "and stops at the end of the list");
});

test("the prompt holds the card, its checklist and the whole diff", () => {
  const text = promptFor(card, pr);
  assert.match(text, /Key: OPENPO-1/);
  assert.match(text, /- \[ \] Shipped indicator/);
  assert.match(text, /Description: \(none\)/);
  assert.ok(text.includes(pr.diff));
  assert.ok(text.indexOf("<card>") < text.indexOf("<pull_request>"));
});

test("a well-formed answer comes back as it was given", async () => {
  const result = await checkCardAgainstPr(
    card,
    pr,
    answering({
      verdict: "partly",
      summary: " Tracking is there; shipped is not. ",
      requirements: [
        { requirement: "Tracking number column", met: "yes", evidence: "x.ts" },
        { requirement: "Shipped indicator", met: "no", evidence: "Nothing in the diff." },
      ],
    }),
  );
  assert.equal(result.cardKey, "OPENPO-1");
  assert.equal(result.verdict, "partly");
  assert.equal(result.summary, "Tracking is there; shipped is not.");
  assert.equal(result.requirements.length, 2);
});

test("satisfied is held to its definition: every requirement met", () => {
  const some = readAnswer(
    "A-1",
    JSON.stringify({
      verdict: "satisfied",
      summary: "s",
      requirements: [
        { requirement: "a", met: "yes", evidence: "e" },
        { requirement: "b", met: "unclear", evidence: "e" },
      ],
    }),
  );
  assert.equal(some?.verdict, "partly", "one unmet requirement is not satisfied");
  const none = readAnswer("A-1", JSON.stringify({ verdict: "satisfied", summary: "s", requirements: [] }));
  assert.equal(none?.verdict, "cant_tell", "nothing listed is nothing shown");
  const all = readAnswer(
    "A-1",
    JSON.stringify({
      verdict: "satisfied",
      summary: "s",
      requirements: [{ requirement: "a", met: "yes", evidence: "e" }],
    }),
  );
  assert.equal(all?.verdict, "satisfied");
});

test("anything that is not an answer is cant_tell, never a verdict", async () => {
  const cases: [string, Ask][] = [
    ["not JSON", answering("Looks good to me!")],
    ["unknown verdict", answering({ verdict: "done", summary: "s", requirements: [] })],
    [
      "bad requirement",
      answering({ verdict: "partly", summary: "s", requirements: [{ requirement: "a", met: "maybe", evidence: "e" }] }),
    ],
    ["no answer", async () => null],
    [
      "the call fails",
      async () => {
        throw new Error("network");
      },
    ],
  ];
  for (const [name, ask] of cases) {
    const result = await checkCardAgainstPr(card, pr, ask);
    assert.equal(result.verdict, "cant_tell", name);
    assert.match(result.summary, /^Not checked:/, name);
  }
});

test("a diff is sent whole or not at all", async () => {
  let asked = false;
  const ask: Ask = async () => {
    asked = true;
    return null;
  };
  const big = await checkCardAgainstPr(card, { ...pr, diff: "x".repeat(MAX_DIFF_CHARS + 1) }, ask);
  assert.equal(big.verdict, "cant_tell");
  assert.match(big.summary, /too large/);
  const empty = await checkCardAgainstPr(card, { ...pr, diff: "  " }, ask);
  assert.match(empty.summary, /no diff/);
  assert.equal(asked, false, "the model is not asked in either case");
});

test("with no key set, nothing is asked and nothing is decided", async () => {
  const saved = process.env.TRACKER_AI_API_KEY;
  delete process.env.TRACKER_AI_API_KEY;
  try {
    const result = await checkCardAgainstPr(card, pr);
    assert.equal(result.verdict, "cant_tell");
    assert.match(result.summary, /TRACKER_AI_API_KEY is not set/);
  } finally {
    if (saved !== undefined) process.env.TRACKER_AI_API_KEY = saved;
  }
});

test("a card that asks for a pull request to be merged is met by the merge, with no model call", async () => {
  let asked = false;
  const ask: Ask = async () => {
    asked = true;
    return JSON.stringify({ verdict: "not_addressed", summary: "s", requirements: [] });
  };
  const merge: CardToCheck = {
    key: "ONEAPP-2",
    title: "Review and merge pull request 294",
    description: null,
    checklist: [],
  };
  assert.equal(pullRequestCardIsAbout(merge), 294);
  assert.equal(pullRequestCardIsAbout({ ...merge, title: "Merge PR #294 (one app shell)" }), 294);
  assert.equal(pullRequestCardIsAbout({ ...merge, title: "Review and merge the tracker pull request (269)" }), 269);
  assert.equal(pullRequestCardIsAbout(card), null, "an ordinary card");
  assert.equal(
    pullRequestCardIsAbout({ ...merge, checklist: [{ body: "Smoke test after", done: false }] }),
    null,
    "a checklist is requirements of its own",
  );

  const done = await checkCardAgainstPr(merge, { ...pr, number: 294, merged: true, diff: "" }, ask);
  assert.equal(done.verdict, "satisfied");
  assert.deepEqual(done.requirements, [
    { requirement: "Review and merge pull request 294", met: "yes", evidence: "Pull request 294 is merged." },
  ]);

  const open = await checkCardAgainstPr(merge, { ...pr, number: 294, merged: false }, ask);
  assert.equal(open.verdict, "cant_tell");
  assert.match(open.summary, /not merged yet/);
  assert.equal(asked, false, "neither asked the model");

  // Another pull request that names the card is judged like any other.
  const other = await checkCardAgainstPr(merge, { ...pr, number: 300, merged: true }, ask);
  assert.equal(asked, true);
  assert.equal(other.verdict, "not_addressed");
});

test("a diff that could not be read is said so, and nothing is asked", async () => {
  let asked = false;
  const ask: Ask = async () => {
    asked = true;
    return null;
  };
  const result = await checkCardAgainstPr(card, { ...pr, diff: "", diffProblem: "HTTP 406: too many lines" }, ask);
  assert.equal(result.verdict, "cant_tell");
  assert.equal(
    result.summary,
    "Not checked: the diff of pull request 330 could not be read (HTTP 406: too many lines).",
  );
  assert.equal(asked, false);
});

test("a card is judged against every pull request merged for it, or not at all", async () => {
  const card: CardToCheck = { key: "X-1", title: "Two things", description: null, checklist: [] };
  const pr: PullRequestToCheck = {
    number: 361,
    title: "The second thing",
    body: "",
    diff: "diff of 361",
    merged: true,
    earlier: [{ number: 355, title: "The first thing", body: "Its text", diff: "diff of 355" }],
  };
  const text = promptFor(card, pr);
  assert.ok(text.indexOf("<earlier_pull_request>") < text.indexOf("<pull_request>"), "earlier ones come first");
  assert.ok(text.includes("Number: 355") && text.includes("diff of 355") && text.includes("diff of 361"));
  assert.ok(!promptFor(card, { ...pr, earlier: [] }).includes("earlier_pull_request"));

  let asked = 0;
  const ask: Ask = async () => {
    asked++;
    return null;
  };
  // Each fits by itself; together they do not. No verdict on part of the work.
  const half = "x".repeat(Math.floor(MAX_DIFF_CHARS / 2) + 1);
  const big = await checkCardAgainstPr(
    card,
    { ...pr, diff: half, earlier: [{ number: 355, title: "t", body: "", diff: half }] },
    ask,
  );
  assert.equal(big.verdict, "cant_tell");
  assert.match(big.summary, /the 2 pull requests merged for this card are together too large/);
  assert.equal(asked, 0);
});
