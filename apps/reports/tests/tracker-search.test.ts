// The tracker's card search (service/search.ts) against a real Postgres engine (PGlite), and
// the service tokens that let a caller who is not a person use it (api-token.ts).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { TrackerError, type Actor, type Database } from "../src/modules/tracker/service/database";
import { createProject, ensurePerson, setProjectMember } from "../src/modules/tracker/service/projects";
import { archiveTask, changeStatus, createTask } from "../src/modules/tracker/service/tasks";
import { searchCards, SEARCH_MAX_LIMIT } from "../src/modules/tracker/service/search";
import {
  TOKEN_PATHS,
  acceptsServiceToken,
  bearerToken,
  callerForToken,
  isServiceTokenRequest,
  newToken,
  parseTokenEntries,
} from "../src/modules/tracker/api-token";

const migrations = fileURLToPath(new URL("../db/tracker/migrations/", import.meta.url));

let db: Database;
let ana: Actor, ben: Actor;
/** What a service token reads as: no such person, all-access. */
const service: Actor = { personId: 0, admin: true };

const keys = async (actor: Actor, search: Parameters<typeof searchCards>[2]) =>
  (await searchCards(db, actor, search)).cards.map((c) => c.key);

async function refuses(fn: () => Promise<unknown>, message: RegExp) {
  await assert.rejects(fn, (e: unknown) => {
    assert.ok(e instanceof TrackerError, `expected a TrackerError, got ${e}`);
    assert.equal(e.code, "invalid");
    assert.match(e.message, message);
    return true;
  });
}

before(async () => {
  const pg = new PGlite();
  for (const file of readdirSync(migrations).sort()) {
    if (file.endsWith(".sql")) await pg.exec(readFileSync(migrations + file, "utf8"));
  }
  await pg.exec("RESET search_path");
  db = { transaction: (fn) => pg.transaction((tx) => fn({ query: (sql, params) => tx.query(sql, params) })) as never };

  ana = { personId: await ensurePerson(db, { email: "ana@example.test", displayName: "Ana" }) };
  ben = { personId: await ensurePerson(db, { email: "ben@example.test", displayName: "Ben" }) };

  // Ana's project, which Ben can also see, and one that is hers alone.
  const draw = await createProject(db, ana, { key: "DRAW", name: "Drawing release" });
  await setProjectMember(db, ana, draw.id, ben.personId, "viewer");
  const hr = await createProject(db, ana, { key: "HR", name: "Hiring" });

  const status = async (projectId: number, name: string) =>
    Number(
      (
        await pg.query<{ id: number }>(`SELECT id FROM tracker.workflow_status WHERE project_id = $1 AND name = $2`, [
          projectId,
          name,
        ])
      ).rows[0]!.id,
    );

  // DRAW-1 an epic, DRAW-2 a story under it, DRAW-3 a bug that is done, DRAW-4 archived.
  const epic = await createTask(db, ana, { projectId: draw.id, title: "Label printing", kind: "epic" });
  await createTask(db, ana, {
    projectId: draw.id,
    title: "Print a label from the release screen",
    description: "Uses the Zebra printer in receiving.",
    kind: "story",
    parentTaskId: epic.id,
    dueDate: "2027-01-15",
  });
  const bug = await createTask(db, ana, { projectId: draw.id, title: "Label shows 100% twice", kind: "bug" });
  await changeStatus(db, ana, bug.id, await status(draw.id, "Done"));
  const old = await createTask(db, ana, { projectId: draw.id, title: "Old label layout" });
  await archiveTask(db, ana, old.id);
  // HR-1, in the project Ben is not on.
  await createTask(db, ana, { projectId: hr.id, title: "Label the interview rooms" });
});

test("search finds cards by words in the title, the description or the key", async () => {
  assert.deepEqual((await keys(ana, { q: "label" })).sort(), ["DRAW-1", "DRAW-2", "DRAW-3", "HR-1"]);
  // Every word must be found, in any order and any case.
  assert.deepEqual(await keys(ana, { q: "SCREEN label" }), ["DRAW-2"]);
  // A word that is only in the description still finds the card.
  assert.deepEqual(await keys(ana, { q: "zebra" }), ["DRAW-2"]);
  assert.deepEqual(await keys(ana, { q: "nothing-like-this" }), []);
});

test("an exact card key comes first", async () => {
  assert.equal((await keys(ana, { q: "draw-2" }))[0], "DRAW-2");
});

test("a card comes back with what it is, where it stands and its dates, and nothing more", async () => {
  const { cards, truncated } = await searchCards(db, ana, { q: "release screen" });
  assert.equal(truncated, false);
  assert.equal(cards.length, 1);
  const c = cards[0]!;
  assert.match(c.createdOn, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(c.updatedOn, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(
    { ...c, createdOn: "", updatedOn: "" },
    {
      key: "DRAW-2",
      title: "Print a label from the release screen",
      kind: "story",
      kindLabel: "Story",
      status: "Backlog",
      statusCategory: "todo",
      projectKey: "DRAW",
      projectName: "Drawing release",
      parentKey: "DRAW-1",
      plannedStartDate: null,
      dueDate: "2027-01-15",
      estimatedCompletionDate: null,
      actualStartDate: null,
      actualCompletionDate: null,
      createdOn: "",
      updatedOn: "",
      archived: false,
      path: "/tracker/DRAW/2",
    },
  );
});

test("search narrows by project, status and kind", async () => {
  assert.deepEqual(await keys(ana, { q: "label", project: "hr" }), ["HR-1"]);
  assert.deepEqual(await keys(ana, { q: "label", status: "done" }), ["DRAW-3"]);
  assert.deepEqual((await keys(ana, { q: "label", status: "open" })).sort(), ["DRAW-1", "DRAW-2", "HR-1"]);
  assert.deepEqual(await keys(ana, { kind: "Epic" }), ["DRAW-1"]);
  // With no words at all, the filters alone decide.
  assert.deepEqual((await keys(ana, { project: "DRAW" })).sort(), ["DRAW-1", "DRAW-2", "DRAW-3"]);
});

test("archived cards are left out unless asked for", async () => {
  assert.ok(!(await keys(ana, { q: "layout" })).includes("DRAW-4"));
  assert.deepEqual(await keys(ana, { q: "layout", archived: "include" }), ["DRAW-4"]);
  assert.deepEqual(await keys(ana, { archived: "only" }), ["DRAW-4"]);
  const [card] = (await searchCards(db, ana, { archived: "only" })).cards;
  assert.equal(card!.archived, true);
});

test("a person finds only cards in projects they are on; a service token finds them all", async () => {
  assert.deepEqual((await keys(ben, { q: "label" })).sort(), ["DRAW-1", "DRAW-2", "DRAW-3"]);
  // Naming the project does not get round it: the answer is the same as for no such project.
  assert.deepEqual(await keys(ben, { project: "HR" }), []);
  assert.deepEqual(await keys(ben, { q: "HR-1" }), []);
  assert.deepEqual((await keys(service, { q: "label" })).sort(), ["DRAW-1", "DRAW-2", "DRAW-3", "HR-1"]);
});

test("the limit caps the answer and says when there was more", async () => {
  const few = await searchCards(db, ana, { q: "label", limit: 2 });
  assert.equal(few.cards.length, 2);
  assert.equal(few.truncated, true);
  const all = await searchCards(db, ana, { q: "label", limit: 4 });
  assert.equal(all.cards.length, 4);
  assert.equal(all.truncated, false);
});

test("LIKE's wildcards in the search words are taken as written", async () => {
  assert.deepEqual(await keys(ana, { q: "100%" }), ["DRAW-3"]);
  assert.deepEqual(await keys(ana, { q: "%" }), ["DRAW-3"]);
  assert.deepEqual(await keys(ana, { q: "_" }), []);
});

test("a search that makes no sense is refused in words", async () => {
  await refuses(() => searchCards(db, ana, { status: "stuck" }), /Status must be one of/);
  await refuses(() => searchCards(db, ana, { kind: "chore" }), /Kind must be one of: epic, feature/);
  await refuses(() => searchCards(db, ana, { archived: "yes" }), /Archived must be one of/);
  await refuses(() => searchCards(db, ana, { limit: 0 }), /Limit/);
  await refuses(() => searchCards(db, ana, { limit: SEARCH_MAX_LIMIT + 1 }), /Limit/);
  await refuses(() => searchCards(db, ana, { limit: NaN }), /Limit/);
  await refuses(() => searchCards(db, ana, { q: "x".repeat(201) }), /at most 200 characters/);
  await refuses(() => searchCards(db, ana, { q: "a b c d e f g h i" }), /at most 8 words/);
});

// ---- service tokens ----

test("a new token is recognised by its own entry and by no other", () => {
  const ci = newToken("github-actions");
  const ai = newToken("claude-connector");
  assert.match(ci.token, /^sdctrk_[A-Za-z0-9_-]{43}$/);
  assert.match(ci.entry, /^github-actions:[0-9a-f]{64}$/);
  // The entry holds a hash, never the token.
  assert.ok(!ci.entry.includes(ci.token));

  const entries = parseTokenEntries(`${ci.entry}, ${ai.entry}`);
  assert.equal(callerForToken(ci.token, entries), "github-actions");
  assert.equal(callerForToken(ai.token, entries), "claude-connector");
  assert.equal(callerForToken(newToken("someone-else").token, entries), null);
  assert.equal(callerForToken("", entries), null);
  // Withdrawn by taking its entry out.
  assert.equal(callerForToken(ci.token, parseTokenEntries(ai.entry)), null);
  assert.throws(() => newToken("Not A Name"));
});

test("with no entries no token is accepted, and a malformed entry is never one", () => {
  const { token, entry } = newToken("ci");
  const hash = entry.split(":")[1]!;
  assert.deepEqual(parseTokenEntries(undefined), []);
  assert.deepEqual(parseTokenEntries("  "), []);
  assert.equal(callerForToken(token, []), null);
  // The token itself pasted in place of its hash, a short hash, no name, extra parts.
  for (const bad of [
    `ci:${token}`,
    `ci:${hash.slice(0, 40)}`,
    hash,
    `:${hash}`,
    `ci:${hash}:extra`,
    `CI Name:${hash}`,
  ]) {
    assert.deepEqual(parseTokenEntries(bad), [], bad);
  }
  // A second entry under a name already used is ignored.
  const other = newToken("ci");
  assert.equal(callerForToken(other.token, parseTokenEntries(`${entry},${other.entry}`)), null);
  // An uppercase hash is the same hash.
  assert.equal(callerForToken(token, parseTokenEntries(`ci:${hash.toUpperCase()}`)), "ci");
});

test("a bearer token is read from the Authorization header only in that form", () => {
  assert.equal(bearerToken("Bearer abc"), "abc");
  assert.equal(bearerToken("bearer   abc "), "abc");
  assert.equal(bearerToken(null), null);
  assert.equal(bearerToken(""), null);
  assert.equal(bearerToken("Bearer"), null);
  assert.equal(bearerToken("Basic abc"), null);
  assert.equal(bearerToken("Bearer a b"), null);
});

test("only a GET for search, carrying a token, gets past the sign-in check", () => {
  assert.deepEqual(TOKEN_PATHS, ["/api/tracker/search"]);
  assert.equal(isServiceTokenRequest("GET", "/api/tracker/search", "Bearer x"), true);
  assert.equal(isServiceTokenRequest("GET", "/api/tracker/search/", "Bearer x"), true);
  assert.equal(isServiceTokenRequest("GET", "/api/tracker/search", null), false);
  assert.equal(isServiceTokenRequest("POST", "/api/tracker/search", "Bearer x"), false);
  assert.equal(isServiceTokenRequest("GET", "/api/tracker/projects", "Bearer x"), false);
  assert.equal(isServiceTokenRequest("GET", "/api/tracker/projects/DRAW/tasks/1", "Bearer x"), false);
  assert.equal(isServiceTokenRequest("GET", "/tracker", "Bearer x"), false);
  assert.equal(acceptsServiceToken("/api/tracker/search/more"), false);
});
