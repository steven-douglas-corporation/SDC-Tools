'use strict';
// Link a Scheduler account to the same person's Reports account
// (users.reports_user_id) at a sign-in that has PROVEN the email.
//
// The link used to be set in two places only: the one-time backfill
// (scripts/link-etc-users.js) and the moment the Reports hand-off creates a
// brand-new Scheduler row. An account that existed already and was missed, or
// was made later by sign-up or by the Microsoft sign-in, stayed unlinked for
// good — and anything that reads a person's Reports role through the link
// (lib/moneyAccess.js) treated them as nobody.
//
// Call this ONLY where the email is proven: the Microsoft sign-in
// (routes/ssoCentral.js) and the signed Reports hand-off (/api/auth/sso).
// Never from password login or sign-up — sign-up takes any company email on
// trust, so an email match there proves nothing.
//
// That is also why linking does two more things. Someone may have signed up
// here under another person's email before the real owner ever arrived:
//   * the password becomes the Reports one, so the old one stops working;
//   * token_version is bumped, so sessions opened before the link are over.
// The real owner is not affected — their new session is signed after this.
//
// Best-effort throughout: any failure leaves the account as it was, unlinked,
// and the sign-in carries on.
const { isEtcSharedConfigured, etcQuery } = require('./mysqlDb');

const BCRYPT_HASH_RE = /^\$2[aby]\$\d{2}\$.{53}$/;

// Returns the user row to sign the session from: the fresh row when a link
// was made, otherwise the one passed in. onLinked(id) lets the caller drop
// anything it has cached about the account.
// deps is for tests; production callers pass (pool, user, onLinked) only.
async function linkReportsAccount(pool, user, onLinked, deps = {}) {
  const configured = deps.isEtcSharedConfigured || isEtcSharedConfigured;
  const readReports = deps.etcQuery || etcQuery;
  try {
    if (!user || user.reports_user_id != null || !configured()) return user;
    const email = String(user.email || '').trim().toLowerCase();
    if (!email) return user;
    const [rows] = await readReports('SELECT id, passwordHash FROM User WHERE LOWER(TRIM(email)) = ?', [email]);
    const reports = rows[0];
    if (!reports) return user;

    const sets = ['reports_user_id = ?', 'token_version = COALESCE(token_version, 0) + 1'];
    const params = [reports.id];
    if (BCRYPT_HASH_RE.test(String(reports.passwordHash || ''))) { sets.push('password_hash = ?'); params.push(reports.passwordHash); }
    // "AND reports_user_id IS NULL" keeps two sign-ins at once from both
    // bumping the version. The unique index on reports_user_id refuses a
    // Reports account another Scheduler row already holds — that lands in the
    // catch, and this account stays unlinked.
    const [r] = await pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = ? AND reports_user_id IS NULL`, [...params, user.id]);
    if (!r.affectedRows) return user;

    try { if (onLinked) onLinked(user.id); } catch (_) {}
    const [fresh] = await pool.query('SELECT * FROM users WHERE id = ?', [user.id]);
    return fresh[0] || user;
  } catch (_) {
    return user;
  }
}

module.exports = { linkReportsAccount };
