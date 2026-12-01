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
// Events another app may ask this one to broadcast (POST /api/integration/notify). The
// same list as apps/reports/src/modules/scheduler/service/signals.ts; keep the two equal.
const NOTIFY_EVENTS = new Set([
  'tasks:updated', 'team:updated', 'settings:updated', 'comments:updated', 'notes:updated',
  'service:updated', 'shop_parts:updated', 'vendor_pos:updated', 'users:updated',
]);

// What a notify payload may carry: the same small hints this app's own emits send
// ({ project }, { key }, { taskId, project }). Anything else is dropped.
function notifyPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out = {};
  if (typeof raw.project === 'string' && raw.project.length <= 255) out.project = raw.project;
  if (typeof raw.key === 'string' && raw.key.length <= 255) out.key = raw.key;
  if (Number.isInteger(raw.taskId)) out.taskId = raw.taskId;
  return Object.keys(out).length ? out : undefined;
}

module.exports = function createRouter(deps) {
  const { pool, io } = deps;
  const router = Router();

  // ── POST /api/integration/notify ──────────────────────────────────────────
  // The Scheduler module in Reports writes the same database while both apps run
  // (apps/reports/docs/scheduler/SPEC.md section 5). After each write it calls this,
  // and this app broadcasts the event exactly as if one of its own users had saved,
  // so open tabs here refresh. Guarded by SCHEDULER_SHARED_TOKEN, checked the same
  // way as routes/auth.js's server-to-server routes (_checkSharedSecret).
  router.post('/api/integration/notify', (req, res) => {
    const secret = process.env.SCHEDULER_SHARED_TOKEN || '';
    if (!secret) return res.status(503).json({ error: 'SCHEDULER_SHARED_TOKEN not configured on this server' });
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (token.length !== secret.length || token !== secret) return res.status(401).json({ error: 'Unauthorized' });

    const event = req.body && req.body.event;
    if (typeof event !== 'string' || !NOTIFY_EVENTS.has(event)) {
      return res.status(400).json({ error: 'Unknown event' });
    }
    if (!io) return res.status(503).json({ error: 'Realtime is not available' });
    const payload = notifyPayload(req.body.payload);
    if (payload) io.emit(event, payload);
    else io.emit(event);
    res.json({ ok: true });
  });

  const TOKEN = process.env.READINESS_SHARED_TOKEN || '';

  function requireSharedToken(req, res, next) {
    if (!TOKEN) return res.status(503).json({ error: 'READINESS_SHARED_TOKEN not configured on this server' });
    const auth = req.get('authorization') || '';
    const provided = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (provided !== TOKEN) return res.status(401).json({ error: 'Unauthorized' });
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

  return router;
};
