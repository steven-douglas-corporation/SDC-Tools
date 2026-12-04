'use strict';
const { Router } = require('express');

// Server-to-server integration API for OTHER SDC apps (not signed-in users)
// to read a project's schedule dates by ETO ProjectID — the same join key
// etoDb.js already uses: scheduler projects.job_number === ETO ProjectID.
//
// Mounted BEFORE the global requireAuth guard in server.js (see the "Public
// auth routes" section there) since a caller here is another server process,
// not a browser session. Authenticated instead via a bearer token that must
// match READINESS_SHARED_TOKEN on both this app and the caller's — same
// pattern as lib/plannerClient.js's SCHEDULER_SHARED_TOKEN, just the other
// direction (Build Readiness Report calling in, instead of this app calling
// out to the ETC Planner).
//
// First consumer: apps/build-readiness/server/services/scheduler.js,
// added to replace the removed Smartsheet integration's build/ship dates.
module.exports = function createRouter(deps) {
  const { pool } = deps;
  const router = Router();

  const TOKEN = process.env.READINESS_SHARED_TOKEN || '';

  function requireSharedToken(req, res, next) {
    if (!TOKEN) return res.status(503).json({ error: 'READINESS_SHARED_TOKEN not configured on this server' });
    const auth = req.get('authorization') || '';
    const provided = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (provided !== TOKEN) return res.status(401).json({ error: 'Unauthorized' });
    next();
  }

  // Separate token from READINESS_SHARED_TOKEN above: this one is the existing
  // ETC Planner <-> Scheduler secret (SCHEDULER_SHARED_TOKEN), already used the
  // other direction by lib/plannerClient.js and by the ETC Planner's own
  // scheduler-push.ts/scheduler-sso.ts. Reusing it here (rather than minting a
  // third token) is deliberate: it is already the trust anchor for
  // server-to-server calls between exactly these two apps.
  const SCHEDULER_TOKEN = process.env.SCHEDULER_SHARED_TOKEN || '';

  function requireSchedulerToken(req, res, next) {
    if (!SCHEDULER_TOKEN) return res.status(503).json({ error: 'SCHEDULER_SHARED_TOKEN not configured on this server' });
    const auth = req.get('authorization') || '';
    const provided = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (provided !== SCHEDULER_TOKEN) return res.status(401).json({ error: 'Unauthorized' });
    next();
  }

  // GET /api/integration/project-dates/:jobNumber
  router.get('/api/integration/project-dates/:jobNumber', requireSharedToken, async (req, res) => {
    try {
      const [rows] = await pool.query(
        'SELECT job_number, est_start_date, complete_date FROM projects WHERE job_number = ? LIMIT 1',
        [String(req.params.jobNumber)]
      );
      if (!rows[0]) {
        return res.status(404).json({ error: `No scheduler project for job ${req.params.jobNumber}` });
      }
      res.json({
        jobNumber:  rows[0].job_number,
        buildStart: rows[0].est_start_date,
        shipDate:   rows[0].complete_date,
      });
    } catch (e) {
      console.error('[integration] project-dates failed:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // POST /api/integration/project-pricing
  // Body: { jobNumber, salesPrice, changeQuotes, totalPrice, netTerms }
  //
  // The ETC Planner's push (its scheduler-pricing-sync.ts) after every save on its
  // Projects grid or Change Quotes panel. Mirrors those 4 figures onto every live
  // (non-template) project row sharing this job_number — see the job_number
  // uniqueness notes above this file's sibling queries for why more than one row
  // can legitimately share a number. The Planner is the source of truth: this
  // route is the ONLY writer of these 4 columns in this app.
  router.post('/api/integration/project-pricing', requireSchedulerToken, async (req, res) => {
    const { jobNumber, salesPrice, changeQuotes, totalPrice, netTerms } = req.body || {};
    if (!jobNumber) return res.status(400).json({ error: 'jobNumber is required' });
    const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
    const nums = [salesPrice, changeQuotes, totalPrice, netTerms].map(num);
    if (nums.some((n) => n !== null && !Number.isFinite(n))) {
      return res.status(400).json({ error: 'salesPrice, changeQuotes, totalPrice and netTerms must be numbers or null' });
    }
    try {
      const [result] = await pool.query(
        `UPDATE projects
            SET pricing_sales_price = ?, pricing_change_quotes = ?, pricing_total = ?, pricing_net_terms = ?, pricing_synced_at = NOW()
          WHERE job_number = ? AND (is_template IS NULL OR is_template = 0)`,
        [...nums, String(jobNumber)]
      );
      if (result.affectedRows === 0) {
        return res.status(404).json({ error: `No scheduler project for job ${jobNumber}` });
      }
      res.json({ ok: true, updated: result.affectedRows });
    } catch (e) {
      console.error('[integration] project-pricing failed:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  return router;
};
