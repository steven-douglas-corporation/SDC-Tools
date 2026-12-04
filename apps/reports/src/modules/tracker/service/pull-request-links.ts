import { TrackerError, one, type Actor, type Database } from "./database";
import { requireProjectRole } from "./access";
import { lockTask } from "./tasks";

// Which pull request belongs to which card (tracker.github_pr_link, there since the first
// migration). A link is what lets a merged pull request close its card, and what gives a pull
// request its topic: the topic of the card's project.
//
// A pull request can be linked to several cards and a card to several pull requests. A link
// made by the job that reads GitHub is marked "auto"; one a person makes is "manual".

/** Kinds of card a pull request may be linked to. An Epic or a Feature is finished by the cards under it. */
export const LINKABLE_KINDS = ["story", "task", "bug", "issue"] as const;

export interface LinkableCard {
  id: number;
  key: string;
  title: string;
  description: string | null;
  kind: string;
  projectKey: string;
  projectName: string;
}

/** Every open card a pull request could be linked to, in projects that are still going. */
export async function listLinkableCards(db: Database): Promise<LinkableCard[]> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{
      id: number;
      key: string;
      title: string;
      description: string | null;
      kind: string;
      project_key: string;
      project_name: string;
    }>(
      `SELECT t.id, p.key || '-' || t.number AS key, t.title, t.description, t.kind,
              p.key AS project_key, p.name AS project_name
         FROM tracker.task t
         JOIN tracker.project p ON p.id = t.project_id
         JOIN tracker.workflow_status s ON s.id = t.status_id
        WHERE t.archived_at IS NULL
          AND t.kind = ANY($1::text[])
          AND s.category NOT IN ('done', 'cancelled')
          AND p.state NOT IN ('completed', 'cancelled')
        ORDER BY p.key, t.number`,
      [[...LINKABLE_KINDS]],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      key: r.key,
      title: r.title,
      description: r.description,
      kind: r.kind,
      projectKey: r.project_key,
      projectName: r.project_name,
    }));
  });
}

export interface ProjectForNewCards {
  id: number;
  key: string;
  name: string;
  topicName: string | null;
}

/** The projects a new card could be put in: every one that is not finished or cancelled. */
export async function listProjectsForNewCards(db: Database): Promise<ProjectForNewCards[]> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: number; key: string; name: string; topic_name: string | null }>(
      `SELECT p.id, p.key, p.name, t.name AS topic_name
         FROM tracker.project p
         LEFT JOIN tracker.topic t ON t.id = p.topic_id
        WHERE p.state NOT IN ('completed', 'cancelled')
        ORDER BY p.key`,
      [],
    );
    return rows.map((r) => ({ id: Number(r.id), key: r.key, name: r.name, topicName: r.topic_name }));
  });
}

export interface PullRequestRef {
  /** "owner/repo". */
  repo: string;
  number: number;
  url: string;
  title: string;
  author: string | null;
  state: "open" | "closed" | "merged";
  mergedAt: string | null;
}

export interface PullRequestLink {
  taskId: number;
  cardKey: string;
  state: string | null;
  source: "manual" | "auto";
  /** When the job last finished its work on this link. Null until it has. */
  lastSyncedAt: string | null;
}

/** The cards a pull request is linked to. */
export async function linksOfPullRequest(db: Database, repo: string, number: number): Promise<PullRequestLink[]> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{
      task_id: number;
      key: string;
      state: string | null;
      link_source: "manual" | "auto";
      last_synced_at: string | null;
    }>(
      `SELECT l.task_id, p.key || '-' || t.number AS key, l.state::text, l.link_source, l.last_synced_at::text
         FROM tracker.github_pr_link l
         JOIN tracker.task t ON t.id = l.task_id
         JOIN tracker.project p ON p.id = t.project_id
        WHERE l.repo_full_name = $1 AND l.pr_number = $2
        ORDER BY l.id`,
      [repo, number],
    );
    return rows.map((r) => ({
      taskId: Number(r.task_id),
      cardKey: r.key,
      state: r.state,
      source: r.link_source,
      lastSyncedAt: r.last_synced_at,
    }));
  });
}

/**
 * Links a pull request to a card, or brings an existing link up to date with the pull request
 * (its title, whether it is merged). `synced` says the job has finished with it at this state,
 * so it is not checked twice. Who made a link first, and how, is never overwritten.
 */
export async function linkPullRequest(
  db: Database,
  actor: Actor,
  taskId: number,
  pr: PullRequestRef,
  options: { source?: "manual" | "auto"; synced?: boolean } = {},
): Promise<void> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(pr.repo)) throw new TrackerError("invalid", "A repository is written owner/name.");
  if (!Number.isInteger(pr.number) || pr.number <= 0) {
    throw new TrackerError("invalid", `${pr.number} is not a pull request number.`);
  }
  await db.transaction(async (tx) => {
    const task = await lockTask(tx, taskId);
    await requireProjectRole(tx, task.project_id, actor, "contributor");
    if (!(LINKABLE_KINDS as readonly string[]).includes(task.kind ?? "task")) {
      throw new TrackerError(
        "invalid",
        "A pull request is linked to a Story, Task, Bug or Issue, not to an Epic or a Feature.",
      );
    }
    await one(
      tx,
      `INSERT INTO tracker.github_pr_link
         (task_id, repo_full_name, pr_number, url, title, state, author_login, merged_at, link_source, linked_by,
          last_synced_at)
       VALUES ($1, $2, $3, $4, $5, $6::tracker.pr_state, $7, $8, $9, $10, CASE WHEN $11 THEN now() END)
       ON CONFLICT (task_id, repo_full_name, pr_number) DO UPDATE
          SET url = EXCLUDED.url, title = EXCLUDED.title, state = EXCLUDED.state,
              author_login = EXCLUDED.author_login, merged_at = EXCLUDED.merged_at,
              last_synced_at = coalesce(EXCLUDED.last_synced_at, tracker.github_pr_link.last_synced_at)
       RETURNING id`,
      [
        taskId,
        pr.repo,
        pr.number,
        pr.url,
        pr.title.slice(0, 500),
        pr.state,
        pr.author,
        pr.mergedAt,
        options.source ?? "manual",
        actor.personId,
        options.synced === true,
      ],
      "Link",
    );
  });
}

/** The status a project's cards are moved to when they are done, or null if it has none. */
export async function doneStatusOf(db: Database, taskId: number): Promise<number | null> {
  return firstStatusOf(db, taskId, "done");
}

/** The first status of a kind in a card's project (its first In Progress column, say), or null. */
export async function firstStatusOf(
  db: Database,
  taskId: number,
  category: "todo" | "in_progress" | "blocked" | "done" | "cancelled",
): Promise<number | null> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: number }>(
      `SELECT s.id
         FROM tracker.task t
         JOIN tracker.workflow_status s ON s.project_id = t.project_id AND s.category::text = $2
        WHERE t.id = $1
        ORDER BY s.sort_order, s.id LIMIT 1`,
      [taskId, category],
    );
    return rows[0] ? Number(rows[0].id) : null;
  });
}

/** The tracker's person with this email, or null. Never creates one: a job acts as somebody who exists. */
export async function personIdByEmail(db: Database, email: string): Promise<number | null> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: number }>(`SELECT id FROM tracker.person WHERE lower(email) = lower($1)`, [
      email.trim(),
    ]);
    return rows[0] ? Number(rows[0].id) : null;
  });
}

/** The numbers of the merged pull requests the tracker has linked to a card, oldest first. */
export async function mergedPullRequestsOfCard(db: Database, repo: string, taskId: number): Promise<number[]> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ pr_number: number }>(
      `SELECT pr_number FROM tracker.github_pr_link
        WHERE repo_full_name = $1 AND task_id = $2 AND state = 'merged'
        ORDER BY pr_number`,
      [repo, taskId],
    );
    return rows.map((r) => Number(r.pr_number));
  });
}
