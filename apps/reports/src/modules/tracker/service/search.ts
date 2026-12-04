import { TrackerError, type Actor, type Database } from "./database";
import { hasGlobalRole } from "./access";

// Finding cards by their words. What the API's search reads: a short, flat answer per card
// (which card, what it is, where it stands, its dates) and nothing a caller would need a
// project role to be trusted with, such as descriptions, comments, people or hours.

const CATEGORIES = ["todo", "in_progress", "blocked", "done", "cancelled"] as const;
export type StatusCategory = (typeof CATEGORIES)[number];

export const SEARCH_DEFAULT_LIMIT = 25;
export const SEARCH_MAX_LIMIT = 100;
const MAX_QUERY_LENGTH = 200;
const MAX_TERMS = 8;

export interface CardSearch {
  /** Words to look for in the title, the description or the card key. Every word must be found. */
  q?: string | null;
  /** A project key, e.g. "DRAW". */
  project?: string | null;
  /** One of the status categories, or "open" for anything not done or cancelled. */
  status?: string | null;
  /** A kind key: epic, feature, story, task, bug, issue or milestone. */
  kind?: string | null;
  /** Archived cards are left out unless this says "include" (both) or "only". */
  archived?: string | null;
  limit?: number | null;
}

export interface FoundCard {
  key: string;
  title: string;
  kind: string;
  kindLabel: string;
  /** The column the card is in, as the project names it, and what that column means. */
  status: string;
  statusCategory: StatusCategory;
  projectKey: string;
  projectName: string;
  /** The card this one sits under, if any. */
  parentKey: string | null;
  plannedStartDate: string | null;
  dueDate: string | null;
  estimatedCompletionDate: string | null;
  actualStartDate: string | null;
  actualCompletionDate: string | null;
  createdOn: string;
  updatedOn: string;
  archived: boolean;
  /** Where the card is in this app, to be put after the app's address. */
  path: string;
}

export interface CardSearchResult {
  cards: FoundCard[];
  /** True when more cards matched than were returned: narrow the search or raise the limit. */
  truncated: boolean;
}

interface Row {
  project_key: string;
  project_name: string;
  number: number;
  title: string;
  kind: string;
  kind_label: string;
  status: string;
  category: StatusCategory;
  parent_number: number | null;
  planned_start_date: string | null;
  due_date: string | null;
  estimated_completion_date: string | null;
  actual_start_date: string | null;
  actual_completion_date: string | null;
  created_on: string;
  updated_on: string;
  archived: boolean;
}

/** A word as a LIKE pattern that finds it anywhere, with LIKE's own wildcards taken literally. */
function contains(term: string): string {
  return `%${term.replace(/[\\%_]/g, "\\$&")}%`;
}

function clean(value: string | null | undefined): string {
  return (value ?? "").trim();
}

/**
 * The cards matching a search, among the projects the caller may see: the ones they are a
 * member of, or all of them for an admin. A project that is not theirs gives no cards, the
 * same as one that does not exist. An exact card key comes first, then cards with every word
 * in the title, most recently changed first.
 */
export async function searchCards(db: Database, actor: Actor, search: CardSearch): Promise<CardSearchResult> {
  const q = clean(search.q);
  if (q.length > MAX_QUERY_LENGTH) {
    throw new TrackerError("invalid", `Search text can be at most ${MAX_QUERY_LENGTH} characters.`);
  }
  const terms = q.split(/\s+/).filter(Boolean);
  if (terms.length > MAX_TERMS) {
    throw new TrackerError("invalid", `Search for at most ${MAX_TERMS} words at a time.`);
  }

  const status = clean(search.status).toLowerCase();
  if (status && status !== "open" && !(CATEGORIES as readonly string[]).includes(status)) {
    throw new TrackerError("invalid", `Status must be one of: open, ${CATEGORIES.join(", ")}.`);
  }

  const archived = clean(search.archived).toLowerCase() || "exclude";
  if (!["exclude", "include", "only"].includes(archived)) {
    throw new TrackerError("invalid", "Archived must be one of: exclude, include, only.");
  }

  const limit = search.limit ?? SEARCH_DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_MAX_LIMIT) {
    throw new TrackerError("invalid", `Limit must be a whole number from 1 to ${SEARCH_MAX_LIMIT}.`);
  }

  const kind = clean(search.kind).toLowerCase();
  const project = clean(search.project).toUpperCase();

  return db.transaction(async (tx) => {
    if (kind) {
      const kinds = await tx.query<{ key: string }>(`SELECT key FROM tracker.work_kind ORDER BY sort_order`);
      if (!kinds.rows.some((k) => k.key === kind)) {
        throw new TrackerError("invalid", `Kind must be one of: ${kinds.rows.map((k) => k.key).join(", ")}.`);
      }
    }

    const params: unknown[] = [actor.personId, await hasGlobalRole(tx, actor, "admin")];
    const add = (value: unknown) => `$${params.push(value)}`;
    const where = ["($2::boolean OR m.role IS NOT NULL)"];

    const inTitle: string[] = [];
    for (const term of terms) {
      const p = add(contains(term));
      inTitle.push(`t.title ILIKE ${p}`);
      where.push(`(t.title ILIKE ${p} OR t.description ILIKE ${p} OR (p.key || '-' || t.number) ILIKE ${p})`);
    }
    if (project) where.push(`p.key = ${add(project)}`);
    if (kind) where.push(`t.kind = ${add(kind)}`);
    if (status === "open") where.push(`s.category NOT IN ('done', 'cancelled')`);
    else if (status) where.push(`s.category::text = ${add(status)}`);
    if (archived === "exclude") where.push(`t.archived_at IS NULL`);
    else if (archived === "only") where.push(`t.archived_at IS NOT NULL`);

    // With no words there is nothing to rank by, and Postgres refuses a constant in ORDER BY.
    const order: string[] = [];
    if (terms.length > 0) {
      order.push(`((p.key || '-' || t.number) = ${add(q.toUpperCase())}) DESC`, `(${inTitle.join(" AND ")}) DESC`);
    }
    order.push("t.updated_at DESC", "t.id DESC");
    // One more than asked for, to know whether there were more.
    const top = add(limit + 1);

    const { rows } = await tx.query<Row>(
      `SELECT p.key AS project_key, p.name AS project_name, t.number, t.title,
              t.kind, k.label AS kind_label, s.name AS status, s.category,
              (SELECT up.number FROM tracker.task up WHERE up.id = t.parent_task_id) AS parent_number,
              t.planned_start_date::text, t.due_date::text, t.estimated_completion_date::text,
              t.actual_start_date::text, t.actual_completion_date::text,
              t.created_at::date::text AS created_on, t.updated_at::date::text AS updated_on,
              (t.archived_at IS NOT NULL) AS archived
         FROM tracker.task t
         JOIN tracker.project p ON p.id = t.project_id
         JOIN tracker.workflow_status s ON s.id = t.status_id
         JOIN tracker.work_kind k ON k.key = t.kind
    LEFT JOIN tracker.project_member m ON m.project_id = p.id AND m.person_id = $1
        WHERE ${where.join("\n          AND ")}
        ORDER BY ${order.join(", ")}
        LIMIT ${top}`,
      params,
    );

    return {
      truncated: rows.length > limit,
      cards: rows.slice(0, limit).map((r) => ({
        key: `${r.project_key}-${r.number}`,
        title: r.title,
        kind: r.kind,
        kindLabel: r.kind_label,
        status: r.status,
        statusCategory: r.category,
        projectKey: r.project_key,
        projectName: r.project_name,
        parentKey: r.parent_number == null ? null : `${r.project_key}-${r.parent_number}`,
        plannedStartDate: r.planned_start_date,
        dueDate: r.due_date,
        estimatedCompletionDate: r.estimated_completion_date,
        actualStartDate: r.actual_start_date,
        actualCompletionDate: r.actual_completion_date,
        createdOn: r.created_on,
        updatedOn: r.updated_on,
        archived: r.archived === true,
        path: `/tracker/${r.project_key}/${r.number}`,
      })),
    };
  });
}
