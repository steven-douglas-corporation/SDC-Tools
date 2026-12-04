import { TrackerError, one, type Actor, type Database, type Tx } from "./database";
import { hasGlobalRole, requireGlobalRole } from "./access";

// The company's list of topics (migration 0015): the parts of the business that work is grouped
// by. A project has one. The list is short and changes rarely; it is edited on the Topics tab by
// someone who may arrange the portfolio, and read by anything that adds work up by subject.

export interface Topic {
  id: number;
  name: string;
  /** False once retired: still shown where it is already in use, no longer offered. */
  active: boolean;
  /** How many projects have it. */
  projects: number;
}

const MAX_NAME = 80;

function cleanName(name: string): string {
  const clean = name.trim().replace(/\s+/g, " ");
  if (!clean) throw new TrackerError("invalid", "A topic needs a name.");
  if (clean.length > MAX_NAME) throw new TrackerError("invalid", `Keep the name under ${MAX_NAME} characters.`);
  return clean;
}

/** Refuses a name another topic already has, in words; the index would refuse it in code. */
async function assertNameFree(tx: Tx, name: string, exceptId: number | null): Promise<void> {
  const { rows } = await tx.query(
    `SELECT 1 FROM tracker.topic WHERE lower(name) = lower($1) AND id IS DISTINCT FROM $2`,
    [name, exceptId],
  );
  if (rows.length) throw new TrackerError("invalid", `There is already a topic called "${name}".`);
}

/** The topics in their listed order. Retired ones are left out unless asked for. */
export async function listTopics(db: Database, options: { withRetired?: boolean } = {}): Promise<Topic[]> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: number; name: string; active: boolean; projects: number }>(
      `SELECT t.id, t.name, t.active,
              (SELECT count(*)::int FROM tracker.project p WHERE p.topic_id = t.id) AS projects
         FROM tracker.topic t
        WHERE t.active OR $1
        ORDER BY t.sort_order, lower(t.name)`,
      [options.withRetired === true],
    );
    return rows.map((r) => ({ id: Number(r.id), name: r.name, active: r.active, projects: Number(r.projects) }));
  });
}

/** Adds a topic at the end of the list. */
export async function createTopic(db: Database, actor: Actor, name: string): Promise<number> {
  const clean = cleanName(name);
  return db.transaction(async (tx) => {
    await requireGlobalRole(tx, actor, "portfolio_owner");
    await assertNameFree(tx, clean, null);
    const row = await one<{ id: number }>(
      tx,
      `INSERT INTO tracker.topic (name, sort_order)
       VALUES ($1, (SELECT coalesce(max(sort_order), 0) + 10 FROM tracker.topic))
       RETURNING id`,
      [clean],
      "Topic",
    );
    return Number(row.id);
  });
}

/** Rewords a topic. Every project that has it follows, because they hold the topic, not its name. */
export async function renameTopic(db: Database, actor: Actor, topicId: number, name: string): Promise<void> {
  const clean = cleanName(name);
  await db.transaction(async (tx) => {
    await requireGlobalRole(tx, actor, "portfolio_owner");
    await one(tx, `SELECT id FROM tracker.topic WHERE id = $1 FOR UPDATE`, [topicId], "Topic");
    await assertNameFree(tx, clean, topicId);
    await tx.query(`UPDATE tracker.topic SET name = $2 WHERE id = $1`, [topicId, clean]);
  });
}

/**
 * Retires a topic, or brings it back. A retired topic is never deleted: the projects that have
 * it keep it and still say so. It is only no longer offered when a topic is chosen.
 */
export async function setTopicActive(db: Database, actor: Actor, topicId: number, active: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    await requireGlobalRole(tx, actor, "portfolio_owner");
    await one(tx, `SELECT id FROM tracker.topic WHERE id = $1 FOR UPDATE`, [topicId], "Topic");
    await tx.query(`UPDATE tracker.topic SET active = $2 WHERE id = $1`, [topicId, active]);
  });
}

/** The name of a topic a project can be given, or a refusal if there is none such in use. */
export async function topicName(tx: Tx, id: number): Promise<string> {
  const { rows } = await tx.query<{ name: string; active: boolean }>(
    `SELECT name, active FROM tracker.topic WHERE id = $1`,
    [id],
  );
  if (!rows[0] || !rows[0].active) throw new TrackerError("invalid", "Choose a topic from the list.");
  return rows[0].name;
}

/** Whether this person may change the list: the same people who may arrange the portfolio. */
export async function mayEditTopics(db: Database, actor: Actor): Promise<boolean> {
  return db.transaction((tx) => hasGlobalRole(tx, actor, "portfolio_owner"));
}

/** The repository whose pull requests are counted on Version History. */
export const APP_REPOSITORY = "steven-douglas-corporation/SDC-Tools";

/**
 * The topic of every pull request that has one, by its number. Two ways to have one:
 *
 *   given directly (tracker.pull_request_topic): a person chose it, so it wins;
 *   through its card (tracker.github_pr_link): the topic of the project the card is in. A pull
 *   request linked to cards on more than one topic takes that of the card linked first.
 *
 * A retired topic is still named: the work was on that subject whatever became of it.
 */
export async function pullRequestTopics(db: Database, repo: string = APP_REPOSITORY): Promise<Map<number, string>> {
  return db.transaction(async (tx) => {
    const linked = await tx.query<{ number: number; name: string }>(
      `SELECT DISTINCT ON (l.pr_number) l.pr_number AS number, t.name
         FROM tracker.github_pr_link l
         JOIN tracker.task c ON c.id = l.task_id
         JOIN tracker.project p ON p.id = c.project_id
         JOIN tracker.topic t ON t.id = p.topic_id
        WHERE l.repo_full_name = $1
        ORDER BY l.pr_number, l.id`,
      [repo],
    );
    const direct = await tx.query<{ number: number; name: string }>(
      `SELECT pt.pull_request_number AS number, t.name
         FROM tracker.pull_request_topic pt
         JOIN tracker.topic t ON t.id = pt.topic_id`,
      [],
    );
    return new Map([...linked.rows, ...direct.rows].map((r) => [Number(r.number), r.name]));
  });
}

/**
 * Gives pull requests a topic, or takes it away (null). One that already has a topic is given
 * the new one. All of them are saved, or none.
 */
export async function setPullRequestTopics(
  db: Database,
  actor: Actor,
  choices: { pullRequest: number; topicId: number | null }[],
): Promise<void> {
  for (const c of choices) {
    if (!Number.isInteger(c.pullRequest) || c.pullRequest <= 0) {
      throw new TrackerError("invalid", `${c.pullRequest} is not a pull request number.`);
    }
  }
  await db.transaction(async (tx) => {
    await requireGlobalRole(tx, actor, "portfolio_owner");
    const offered = new Set<number>();
    for (const c of choices) {
      if (c.topicId == null) {
        await tx.query(`DELETE FROM tracker.pull_request_topic WHERE pull_request_number = $1`, [c.pullRequest]);
        continue;
      }
      if (!offered.has(c.topicId)) {
        await topicName(tx, c.topicId);
        offered.add(c.topicId);
      }
      await tx.query(
        `INSERT INTO tracker.pull_request_topic (pull_request_number, topic_id, set_by)
         VALUES ($1, $2, $3)
         ON CONFLICT (pull_request_number)
         DO UPDATE SET topic_id = EXCLUDED.topic_id, set_by = EXCLUDED.set_by, set_at = now()`,
        [c.pullRequest, c.topicId, actor.personId],
      );
    }
  });
}
