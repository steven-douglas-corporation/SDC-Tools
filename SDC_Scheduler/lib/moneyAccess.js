'use strict';
// Who may see dollars — sales price, milestone amounts, anything a sales
// price can be worked back out of. ELT only (2026-11-30).
//
// This app has no ELT role of its own (viewer / editor / admin say what you
// may EDIT, not what you may see), and the list of who is on the ELT is
// already kept in one place: Reports' User.role. So the answer is read from
// there, through the account link (users.reports_user_id), over the shared
// connection routes/auth.js already uses.
//
// The link is required on purpose. Sign-up here takes any company email
// without proving it, so an email that merely matches an ELT member's must
// not be enough; reports_user_id is only set at a sign-in that proved the
// email (lib/accountLink.js) or by the one-time backfill.
//
// Every failure is a "no": not linked, shared connection not configured, the
// read fails, the Reports account is disabled. Percent is what everyone sees;
// dollars are the exception that has to be proven.
const { AUTH_ENABLED } = require('./auth');
const { isEtcSharedConfigured, etcQuery } = require('./mysqlDb');

const TTL_MS = 60 * 1000;
const _cache = new Map(); // scheduler user id -> { ok, expiresAt }

// deps is for tests; production callers pass (req, pool) only.
async function canSeeMoney(req, pool, deps = {}) {
  const authEnabled = deps.authEnabled != null ? deps.authEnabled : AUTH_ENABLED;
  const configured = deps.isEtcSharedConfigured || isEtcSharedConfigured;
  const readReports = deps.etcQuery || etcQuery;
  const cache = deps.cache || _cache;

  // Customers (share link or portal session) never see dollars.
  if (req.shareProject || req.shareCustomer) return false;
  // Auth off = a developer's own machine: nobody is signed in and every
  // request is already a synthetic admin. Production runs with auth on.
  if (!authEnabled) return true;

  const id = req.authUser && req.authUser.id;
  if (!id) return false;
  const hit = cache.get(id);
  if (hit && Date.now() < hit.expiresAt) return hit.ok;

  let ok = false;
  try {
    if (configured()) {
      const [[u]] = await pool.query('SELECT reports_user_id FROM users WHERE id = ? AND active = 1', [id]);
      if (u && u.reports_user_id != null) {
        const [rows] = await readReports('SELECT role, active FROM User WHERE id = ?', [u.reports_user_id]);
        ok = !!rows[0] && rows[0].role === 'ELT' && !!rows[0].active;
      }
    }
  } catch (_) { ok = false; }
  cache.set(id, { ok, expiresAt: Date.now() + TTL_MS });
  return ok;
}

// Drop the cached answer for one account — called when it is linked to its
// Reports account, so the new answer applies on the very next request.
function forgetMoneyAccess(id) { _cache.delete(id); }

// Take the dollars off milestone rows headed to someone who may not see them.
// money_kind 'hidden' tells the page the figure was withheld, so it shows
// percent rather than reading the blank as "no sales price on file". A 'dup'
// mark (a repeat of a job-level milestone) carries no figure and is kept, so
// the grid leaves the same rows out for everyone.
function hideMoney(rows) {
  (Array.isArray(rows) ? rows : [rows]).forEach(r => {
    if (!r) return;
    r.amount = null;
    r.money_amount = null;
    r.money_kind = r.money_kind === 'dup' ? 'dup' : 'hidden';
  });
  return rows;
}

// Total ETO costing (routes/eto.js): sales price, both margins and every cost
// figure go. Hours are not money and stay.
const COSTING_MONEY_KEYS = [
  'SalesPrice', 'BudgetMargin', 'ActualMargin',
  'EstEngLabor', 'ActEngLabor', 'EstMfgLabor', 'ActMfgLabor',
  'EstMaterials', 'ActMaterials', 'TotalEstimate', 'TotalActualCost',
];
function hideCosting(c) {
  if (!c) return c;
  COSTING_MONEY_KEYS.forEach(k => { if (k in c) c[k] = null; });
  return c;
}

// Service Log (routes/service.js): the PO value on a request, the amount on a
// quote, and the dollar figures the history lines quote back.
function hideServiceRequest(rows) {
  (Array.isArray(rows) ? rows : [rows]).forEach(r => {
    if (!r) return;
    if ('po_amount' in r) r.po_amount = null;
    if ('quote_amount' in r) r.quote_amount = null;
  });
  return rows;
}
function hideServiceQuote(rows) {
  (Array.isArray(rows) ? rows : [rows]).forEach(q => { if (q && 'amount' in q) q.amount = null; });
  return rows;
}
// History lines are text ("PO value: "$172,000" → "$180,000"", "Quote Q-1 ($4,200)").
function hideServiceHistory(rows) {
  (Array.isArray(rows) ? rows : [rows]).forEach(h => {
    if (h && typeof h.detail === 'string') h.detail = h.detail.replace(/\$\s?[\d,]+(?:\.\d+)?/g, () => '$•••');
  });
  return rows;
}

module.exports = {
  canSeeMoney, hideMoney, forgetMoneyAccess,
  hideCosting, hideServiceRequest, hideServiceQuote, hideServiceHistory,
};
