import type { Pool, RowDataPacket } from "mysql2/promise";

// The name this module writes to task_history.changed_by and task_comments.author_name.
//
// The old app writes the signed-in person's `users.name` there: its JWT carries users.name, and
// lib/auth.js sets req.user to it (routes/tasks.js logHistory and the comment route use it).
// So for "history reads the same in both apps", the same person must get the same string here.
//
// The old users row is found by the link the old app keeps to this app's account
// (users.reports_user_id = User.id, set at each proven sign-in by lib/accountLink.js), then by
// email. A person who has never used the old app has no row, and gets this app's own name for
// them. users is not ported (stage 7 replaces it); this only reads it.

export type DisplayNameSources = {
  /** users.name in sdc_scheduler for this person, when they have an old-app account. */
  legacyName: string | null;
  /** This app's User.name. */
  userName: string | null;
  /** The linked roster Employee.name, if any. */
  employeeName: string | null;
  email: string;
};

export function pickDisplayName(s: DisplayNameSources): string {
  for (const candidate of [s.legacyName, s.userName, s.employeeName]) {
    const t = candidate?.trim();
    if (t) return t;
  }
  return s.email;
}

/** users.name for this person in the old app, or null (no row, or the read failed). */
export async function legacyUserName(
  pool: Pick<Pool, "query"> | null,
  who: { reportsUserId: number | null; email: string },
): Promise<string | null> {
  if (!pool) return null;
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT name FROM users
        WHERE (reports_user_id IS NOT NULL AND reports_user_id = ?) OR LOWER(TRIM(email)) = ?
        ORDER BY (reports_user_id IS NOT NULL AND reports_user_id = ?) DESC
        LIMIT 1`,
      [who.reportsUserId, who.email.trim().toLowerCase(), who.reportsUserId],
    );
    const name = rows[0]?.name;
    return typeof name === "string" && name.trim() ? name.trim() : null;
  } catch {
    // Fail soft: the name falls back to this app's own. The schema check reports a database
    // that cannot be read.
    return null;
  }
}
