'use strict';
// Tests for the ELT-only money rules (lib/moneyAccess.js and the routes that
// use it). Run: npm test
//
// Nothing here needs a database or a network: the pool and the Reports
// connection are stubbed. The ONE thing that is real is the code under test.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

process.env.AUTH_ENABLED = 'true';
process.env.JWT_SECRET = 'test-secret-not-the-dev-default';

// ── stubs for modules the routes load but the tests never exercise ──────────
let REPORTS_ROLE = 'PM';                       // what the stubbed Reports says
const realLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'express') {
    const Router = () => {
      const routes = [];
      const reg = (method) => (p, ...h) => { routes.push({ method, path: p, handler: h[h.length - 1] }); };
      return { routes, get: reg('get'), post: reg('post'), put: reg('put'), delete: reg('delete'), use() {} };
    };
    const express = () => ({});
    express.Router = Router;
    express.json = () => (_q, _s, n) => n && n();
    express.urlencoded = express.json;
    express.static = express.json;
    return express;
  }
  if (request === 'multer') {
    const m = () => ({ array: () => (_q, _s, n) => n && n(), single: () => (_q, _s, n) => n && n() });
    m.diskStorage = () => ({});
    m.memoryStorage = () => ({});
    return m;
  }
  if (/lib[\\/]mysqlDb(\.js)?$/.test(request) || request === './mysqlDb') {
    return {
      isEtcSharedConfigured: () => true,
      etcQuery: async () => [[{ role: REPORTS_ROLE, active: 1 }]],
    };
  }
  try { return realLoad.call(this, request, parent, isMain); }
  catch (e) {
    // dotenv / anthropic sdk etc. may not be installed where the tests run
    if (e.code === 'MODULE_NOT_FOUND' && !request.startsWith('.') && !path.isAbsolute(request)) {
      return new Proxy(function () {}, { get: () => () => ({}), apply: () => ({}) });
    }
    throw e;
  }
};

const money = require('../lib/moneyAccess');
const agent = require('../lib/agent');

// ── helpers ────────────────────────────────────────────────────────────────
test('hideCosting nulls every money figure, keeps hours, sets money_hidden', () => {
  const c = money.hideCosting({
    JobID: 1, Description: 'x', EstEngHrs: 10, ActEngHrs: 8, EstMfgHrs: 5, ActMfgHrs: 4,
    SalesPrice: 500000, BudgetMargin: 30, ActualMargin: 25, EstMaterials: 1, ActMaterials: 2,
    TotalEstimate: 3, TotalActualCost: 4, EstEngLabor: 5, ActEngLabor: 6, EstMfgLabor: 7, ActMfgLabor: 8,
  });
  for (const k of ['SalesPrice', 'BudgetMargin', 'ActualMargin', 'EstMaterials', 'ActMaterials',
    'TotalEstimate', 'TotalActualCost', 'EstEngLabor', 'ActEngLabor', 'EstMfgLabor', 'ActMfgLabor']) {
    assert.strictEqual(c[k], null, k);
  }
  assert.strictEqual(c.EstEngHrs, 10);
  assert.strictEqual(c.ActMfgHrs, 4);
  assert.strictEqual(c.money_hidden, true);
});

// Catches the case Jon asked about: a new cost column added to the costing
// query that nobody remembered to hide.
test('every non-hours column the costing query selects is hidden', () => {
  const src = fs.readFileSync(path.join(__dirname, '../lib/etoDb.js'), 'utf8');
  const body = src.slice(src.indexOf('async function getProjectCosting'), src.indexOf('async function getPartCost'));
  const aliases = [...body.matchAll(/\bAS\s+(\w+)/g)].map(m => m[1]);
  assert.ok(aliases.length > 8, 'found the costing SELECT');
  const NOT_MONEY = /^(JobID|Description|\w+Hrs|\w+Hours)$/;
  const missing = aliases.filter(a => !NOT_MONEY.test(a) && !money.COSTING_MONEY_KEYS.includes(a));
  assert.deepStrictEqual(missing, [], 'add these to COSTING_MONEY_KEYS in lib/moneyAccess.js (or to NOT_MONEY here if they are not money)');
});

test('service request / quote helpers null amounts and flag money_hidden', () => {
  const rows = money.hideServiceRequest([{ po_amount: 172000, quote_amount: 4200, po_number: 'X' }]);
  assert.strictEqual(rows[0].po_amount, null);
  assert.strictEqual(rows[0].quote_amount, null);
  assert.strictEqual(rows[0].po_number, 'X');
  assert.strictEqual(rows[0].money_hidden, true);
  const q = money.hideServiceQuote({ amount: 9, quote_no: 'Q-1' });
  assert.strictEqual(q.amount, null);
  assert.strictEqual(q.quote_no, 'Q-1');
  assert.strictEqual(q.money_hidden, true);
});

test('history masking touches only the PO value and quote value parts', () => {
  const [a, b, c, d] = money.hideServiceHistory([
    { detail: 'Updated PO value: "$172,000" → "$180,000.50"; Machine type: "Press" → "Cell".' },
    { detail: 'Quote Q-1 ($4,200) logged, sent 2026-11-01.' },
    { detail: 'Updated Service details: "Customer says repair was $5,000 last time" → "Customer says $6,000".' },
    { detail: 'Quote Q-2 updated: value: (empty) → "$900"; notes: "a" → "b".' },
  ]);
  assert.strictEqual(a.detail, 'Updated PO value: (withheld) → (withheld); Machine type: "Press" → "Cell".');
  assert.strictEqual(b.detail, 'Quote Q-1 logged, sent 2026-11-01.');
  assert.ok(c.detail.includes('$5,000') && c.detail.includes('$6,000'), 'ordinary text is left alone');
  assert.strictEqual(d.detail, 'Quote Q-2 updated: value: (withheld) → (withheld); notes: "a" → "b".');
});

// ── the assistant ──────────────────────────────────────────────────────────
test('assistant: non-ELT SQL naming a money column or table is refused', () => {
  for (const sql of [
    'SELECT po_amount FROM service_requests',
    'SELECT contract_value FROM projects',
    'SELECT amount FROM project_financials',
    'SELECT * FROM service_quotes',
    'SELECT * FROM projects',
    'SELECT p.* FROM projects p',
  ]) assert.throws(() => agent.assertNoMoney(sql), /ELT|Name the columns/, sql);
});

test('assistant: ordinary queries still work for non-ELT', () => {
  for (const sql of [
    'SELECT name, job_number FROM projects',
    'SELECT COUNT(*) FROM tasks',
    'SELECT COUNT(*) AS n FROM projects',
  ]) assert.doesNotThrow(() => agent.assertNoMoney(sql), sql);
});

test('assistant: money keys are stripped from rows as a second layer', () => {
  const out = agent.stripMoneyKeys({ rows: [{ name: 'a', contract_value: 1, po_amount: 2, amount: 3 }] });
  assert.deepStrictEqual(out.rows[0], { name: 'a' });
});

// ── the service routes: "saving never wipes a stored amount" ────────────────
// A tiny in-memory pool: one service request and one quote, enough for the
// handlers to run end to end.
function makePool() {
  const state = {
    request: { id: 1, request_no: 'SR-1', company_name: 'Acme', po_amount: 172000, po_number: 'P1', quote_sent: 0, po_received: 0, service_complete: 0 },
    quote: { id: 7, service_request_id: 1, quote_no: 'Q-1', amount: 4200, status: 'sent', sent_date: null, notes: null },
    updates: [],
  };
  const pool = {
    state,
    async query(sql, args = []) {
      const s = String(sql).replace(/\s+/g, ' ').trim();
      if (/^SELECT reports_user_id FROM users/i.test(s)) return [[{ reports_user_id: 5 }]];
      if (/^SELECT \* FROM service_requests WHERE id/i.test(s)) return [[{ ...state.request }]];
      if (/^SELECT \* FROM service_quotes WHERE id/i.test(s)) return [[{ ...state.quote }]];
      if (/^UPDATE service_requests SET/i.test(s)) {
        state.updates.push({ table: 'service_requests', sql: s, args });
        const cols = s.match(/SET (.*) WHERE/i)[1].split(',').map(x => x.trim().split(' ')[0]);
        cols.forEach((c, i) => { state.request[c] = args[i]; });
        return [{ affectedRows: 1 }];
      }
      if (/^UPDATE service_quotes SET/i.test(s)) {
        state.updates.push({ table: 'service_quotes', sql: s, args });
        const cols = s.match(/SET (.*) WHERE/i)[1].split(',').map(x => x.trim().split(' ')[0]);
        cols.forEach((c, i) => { state.quote[c] = args[i]; });
        return [{ affectedRows: 1 }];
      }
      return [[], []];                          // history inserts, flag syncs, ...
    },
  };
  return pool;
}

function loadService(pool) {
  delete require.cache[require.resolve('../routes/service')];
  const create = require('../routes/service');
  const { router } = create({ pool, io: { emit() {} }, requireRole: () => (_q, _s, n) => n && n(), emailSvc: {} });
  return router;
}
const find = (router, method, p) => router.routes.find(r => r.method === method && r.path === p).handler;
function call(handler, req) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ code: this.statusCode, body: b, headers: this.headers }); } };
    handler({ body: {}, params: {}, query: {}, ...req }, res);
  });
}
let nextUser = 100;                             // a fresh id per test: the access answer is cached per user
const asUser = (role) => { REPORTS_ROLE = role; return { authUser: { id: nextUser++, name: 'T', email: 't@x.com', role: 'editor' } }; };

test('service request PUT: a non-ELT save neither changes nor returns the PO value', async () => {
  const pool = makePool();
  const router = loadService(pool);
  const put = find(router, 'put', '/api/service/requests/:id');
  // the page echoes back the blank it was sent, plus an ordinary edit
  const r = await call(put, { ...asUser('PM'), params: { id: '1' }, body: { po_amount: '', current_status: 'quoted' } });
  assert.strictEqual(r.code, 200);
  assert.strictEqual(pool.state.request.po_amount, 172000, 'stored PO value untouched');
  assert.strictEqual(pool.state.request.current_status, 'quoted', 'the ordinary edit still saved');
  assert.strictEqual(r.body.po_amount, null);
  assert.strictEqual(r.body.money_hidden, true);
});

test('service request PUT: an ELT save changes and returns the PO value', async () => {
  const pool = makePool();
  const router = loadService(pool);
  const put = find(router, 'put', '/api/service/requests/:id');
  const r = await call(put, { ...asUser('ELT'), params: { id: '1' }, body: { po_amount: '180000' } });
  assert.strictEqual(pool.state.request.po_amount, 180000);
  assert.strictEqual(r.body.po_amount, 180000);
  assert.ok(!r.body.money_hidden);
});

test('quote PUT: a non-ELT save neither changes nor returns the amount', async () => {
  const pool = makePool();
  const router = loadService(pool);
  const put = find(router, 'put', '/api/service/quotes/:id');
  const r = await call(put, { ...asUser('PM'), params: { id: '7' }, body: { amount: '', status: 'accepted' } });
  assert.strictEqual(pool.state.quote.amount, 4200, 'stored amount untouched');
  assert.strictEqual(pool.state.quote.status, 'accepted', 'the status change still saved');
  assert.strictEqual(r.body.amount, null);
  assert.strictEqual(r.body.money_hidden, true);
});

// ═══ Added after review: part cost, vendor / PO prices, readiness, assistant ═══

test('history masking: a quote number that contains a parenthesis', () => {
  const [a, b] = money.hideServiceHistory([
    { detail: 'Quote Q-7 (rev B) ($4,200) logged, sent 2026-11-01.' },
    { detail: 'Quote Q-8 ($1,000.50) logged.' },
  ]);
  assert.strictEqual(a.detail, 'Quote Q-7 (rev B) logged, sent 2026-11-01.');
  assert.strictEqual(b.detail, 'Quote Q-8 logged.');
});

test('hide helpers work on a copy: the cached ETO object keeps its real figures', () => {
  const vendors = { job: 1, vendors: [{ name: 'V', pos: [{ po: '9', price: 1234, lines: [{ price: 12, qty: 2 }] }] }] };
  const hiddenV = money.hideVendorStatus(vendors);
  assert.strictEqual(hiddenV.vendors[0].pos[0].price, null);
  assert.strictEqual(hiddenV.vendors[0].pos[0].lines[0].price, null);
  assert.strictEqual(hiddenV.vendors[0].pos[0].lines[0].qty, 2, 'non-money kept');
  assert.strictEqual(vendors.vendors[0].pos[0].price, 1234, 'original untouched');

  const readiness = { totals: { parts: 3, cost: 900 }, specs: [{ assemblies: [{ stats: { total: 2, cost: 500 }, parts: [{ pn: 'A', unitPrice: 4.5, qty: 2 }] }] }] };
  const hiddenR = money.hideReadiness(readiness);
  assert.strictEqual(hiddenR.totals.cost, null);
  assert.strictEqual(hiddenR.totals.parts, 3);
  assert.strictEqual(hiddenR.specs[0].assemblies[0].parts[0].unitPrice, null);
  assert.strictEqual(hiddenR.specs[0].assemblies[0].parts[0].qty, 2);
  assert.strictEqual(readiness.totals.cost, 900, 'original untouched');
  assert.strictEqual(readiness.specs[0].assemblies[0].parts[0].unitPrice, 4.5, 'original untouched');

  const pc = { job: 1, estimated: 10, actual: 9, purchased: 8, received: 7, paid: 6, leftToPay: 2, etc: 1, projection: 9, pctPaid: 75 };
  const hiddenP = money.hidePartCost(pc);
  for (const k of money.PARTCOST_MONEY_KEYS) if (k in pc) assert.strictEqual(hiddenP[k], null, k);
  assert.strictEqual(hiddenP.pctPaid, 75, 'percentages are not dollars');
  assert.strictEqual(pc.purchased, 8, 'original untouched');

  const lines = money.hidePoLines([{ partNumber: 'A', qty: 2, price: 3.5 }]);
  assert.strictEqual(lines[0].price, null);
  assert.strictEqual(lines[0].qty, 2);
});

test('assistant: history text through run_select is masked, po_price is stripped', () => {
  const out = agent.stripMoneyKeys({ rows: [
    { id: 1, detail: 'Updated PO value: "$172,000" → "$180,000"; Machine type: "A" → "B".', po_price: '$5,000' },
    { id: 2, detail: 'Quote Q-1 ($4,200) logged.' },
  ] });
  assert.strictEqual(out.rows[0].detail, 'Updated PO value: (withheld) → (withheld); Machine type: "A" → "B".');
  assert.ok(!('po_price' in out.rows[0]));
  assert.strictEqual(out.rows[1].detail, 'Quote Q-1 logged.');
});

test('assistant: price and estimate columns are refused for non-ELT', () => {
  for (const sql of ['SELECT po_price FROM vendor_pos', 'SELECT materials_estimate FROM job_estimates', 'SELECT * FROM job_estimates'])
    assert.throws(() => agent.assertNoMoney(sql), /ELT/, sql);
});

test('assistant: harmless queries that merely mention a star, projects or the word "amount" pass', () => {
  for (const sql of [
    'SELECT t.id, t.name FROM tasks t JOIN projects p ON p.name = t.project',
    'SELECT COUNT(*) AS n FROM projects',
    'SELECT progress * 100 AS pct FROM tasks t JOIN projects p ON p.name = t.project',
    "SELECT id FROM tasks WHERE name = 'amount due'",
    'SELECT name FROM projects',
  ]) assert.doesNotThrow(() => agent.assertNoMoney(sql), sql);
});

test('assistant: stars that really reach projects / service_requests are still refused', () => {
  for (const sql of [
    'SELECT * FROM projects',
    'SELECT DISTINCT * FROM service_requests',
    'SELECT p.* FROM projects p',
    'SELECT s.* FROM service_requests AS s',
    'SELECT projects.* FROM projects',
    'SELECT * FROM tasks t JOIN projects p ON p.name = t.project',
    'SELECT 1 AS a, 2 AS b UNION ALL SELECT p.* FROM tasks t, projects p',
    'SELECT x.* FROM sdc.projects x',
    'SELECT p.* FROM (projects p)',
    'SELECT t.* FROM tasks t JOIN projects p ON p.name = t.project',
  ]) assert.throws(() => agent.assertNoMoney(sql), /not available/, sql);
});

// ── the ETO routes ──────────────────────────────────────────────────────────
function makeEtoStub() {
  const calls = { partcost: 0 };
  return {
    calls,
    CONFIGURED: true,
    getPartCost: async () => { calls.partcost++; return { job: 5, estimated: 100, actual: 90, purchased: 80, received: 70, paid: 60, leftToPay: 20, etc: 20, projection: 100, pctPaid: 75 }; },
    getVendorStatus: async () => ({ job: 5, vendors: [{ name: 'V', pos: [{ po: '9', price: 1234, lines: [{ price: 12, qty: 2 }] }] }] }),
    getReadiness: async () => ({ job: 5, totals: { parts: 3, cost: 900 }, specs: [] }),
    getPoLines: async () => [{ partNumber: 'A', qty: 2, price: 3.5 }],
    getProjectCosting: async () => ({}),
  };
}
function loadEto(pool, etoDb) {
  delete require.cache[require.resolve('../routes/eto')];
  const create = require('../routes/eto');
  return create({ pool, io: { emit() {} }, requireRole: () => (_q, _s, n) => n && n(), etoDb, ops: {} });
}

test('ETO routes: non-ELT get no dollars, the ELT still does, and the cache is not poisoned', async () => {
  const pool = makePool();
  const eto = makeEtoStub();
  const router = loadEto(pool, eto);

  const nonElt = asUser('PM');
  const pc = await call(find(router, 'get', '/api/eto/partcost/:job'), { ...nonElt, params: { job: '5' } });
  assert.strictEqual(pc.body.purchased, null);
  assert.strictEqual(pc.body.estimated, null);
  assert.strictEqual(pc.body.money_hidden, true);

  const vs = await call(find(router, 'get', '/api/eto/vendors/:job'), { ...nonElt, params: { job: '5' } });
  assert.strictEqual(vs.body.vendors[0].pos[0].price, null);
  assert.strictEqual(vs.body.vendors[0].pos[0].lines[0].price, null);

  const rd = await call(find(router, 'get', '/api/eto/readiness/:job'), { ...nonElt, params: { job: '5' } });
  assert.strictEqual(rd.body.totals.cost, null);
  assert.strictEqual(rd.body.totals.parts, 3);

  const pl = await call(find(router, 'get', '/api/eto/po/:job/:po/lines'), { ...nonElt, params: { job: '5', po: '9' } });
  assert.strictEqual(pl.body[0].price, null);

  // the ELT right after, from the same caches
  const elt = asUser('ELT');
  const pc2 = await call(find(router, 'get', '/api/eto/partcost/:job'), { ...elt, params: { job: '5' } });
  assert.strictEqual(pc2.body.purchased, 80);
  const vs2 = await call(find(router, 'get', '/api/eto/vendors/:job'), { ...elt, params: { job: '5' } });
  assert.strictEqual(vs2.body.vendors[0].pos[0].price, 1234);
  const rd2 = await call(find(router, 'get', '/api/eto/readiness/:job'), { ...elt, params: { job: '5' } });
  assert.strictEqual(rd2.body.totals.cost, 900);
});

test('materials estimate PUT: only the ELT may set it, with a clear message', async () => {
  const pool = makePool();
  const router = loadEto(pool, makeEtoStub());
  const put = find(router, 'put', '/api/eto/partcost/:job/estimate');
  const no = await call(put, { ...asUser('PM'), params: { job: '5' }, body: { estimate: 5000 } });
  assert.strictEqual(no.code, 403);
  assert.match(no.body.error, /ELT/);
  const yes = await call(put, { ...asUser('ELT'), params: { job: '5' }, body: { estimate: 5000 } });
  assert.strictEqual(yes.code, 200);
});

// ── manually kept Vendor POs ────────────────────────────────────────────────
function makeVpoPool() {
  const state = { row: { id: 3, po: 'P-1', vendor: 'V', po_price: '$5,000', complete: 0 } };
  return {
    state,
    async query(sql, args = []) {
      const s = String(sql).replace(/\s+/g, ' ').trim();
      if (/^SELECT reports_user_id FROM users/i.test(s)) return [[{ reports_user_id: 5 }]];
      if (/^SELECT \* FROM vendor_pos ORDER BY/i.test(s)) return [[{ ...state.row }]];
      if (/^SELECT \* FROM vendor_pos WHERE id/i.test(s)) return [[{ ...state.row }]];
      if (/^UPDATE vendor_pos SET/i.test(s)) {
        const cols = s.match(/SET (.*) WHERE/i)[1].split(',').map(x => x.trim().replace(/`/g, '').split(' ')[0]);
        cols.forEach((c, i) => { state.row[c] = args[i]; });
        return [{ affectedRows: 1 }];
      }
      return [[], []];
    },
  };
}
function loadVpo(pool) {
  delete require.cache[require.resolve('../routes/vendorPos')];
  const create = require('../routes/vendorPos');
  return create({ pool, io: { emit() {} }, requireRole: () => (_q, _s, n) => n && n() });
}

test('vendor POs: non-ELT list shows no price; their save never wipes the stored price', async () => {
  const pool = makeVpoPool();
  const router = loadVpo(pool);
  const list = await call(find(router, 'get', '/api/vendor-pos'), { ...asUser('PM') });
  assert.strictEqual(list.body[0].po_price, null);
  assert.strictEqual(list.body[0].money_hidden, true);

  const put = find(router, 'put', '/api/vendor-pos/:id');
  const r = await call(put, { ...asUser('PM'), params: { id: '3' }, body: { po_price: '', vendor: 'V2' } });
  assert.strictEqual(pool.state.row.po_price, '$5,000', 'stored price untouched');
  assert.strictEqual(pool.state.row.vendor, 'V2', 'the ordinary edit still saved');
  assert.strictEqual(r.body.po_price, null);

  const elt = await call(put, { ...asUser('ELT'), params: { id: '3' }, body: { po_price: '$6,000' } });
  assert.strictEqual(pool.state.row.po_price, '$6,000');
  assert.strictEqual(elt.body.po_price, '$6,000');
});

// ═══ Added after the third review round ═══

test('history masking: a deleted-quote line is masked too', () => {
  const [a, b] = money.hideServiceHistory([
    { detail: 'Quote Q-1 ($4,200) deleted.' },
    { detail: 'Quote Q-7 (rev B) ($4,200) deleted.' },
  ]);
  assert.strictEqual(a.detail, 'Quote Q-1 deleted.');
  assert.strictEqual(b.detail, 'Quote Q-7 (rev B) deleted.');
});

test('assistant: history text is masked whatever the column is called', () => {
  const out = agent.stripMoneyKeys({ rows: [
    { note: 'Updated PO value: "$172,000" → "$180,000".' },
    { combined: 'quote_added: Quote Q-1 ($4,200) logged.', n: 3 },
  ] });
  assert.strictEqual(out.rows[0].note, 'Updated PO value: (withheld) → (withheld).');
  assert.strictEqual(out.rows[1].combined, 'quote_added: Quote Q-1 logged.');
  assert.strictEqual(out.rows[1].n, 3, 'non-strings are left alone');
});

test('assistant: SQL comments are refused, so a quote inside one cannot hide a column', () => {
  for (const sql of [
    "SELECT name, /* ' */ contract_value AS x /* ' */ FROM projects",
    "SELECT name, contract_value AS x -- '\nFROM projects",
    "SELECT name, contract_value AS x # '\nFROM projects",
    'SELECT name /* hello */ FROM projects',
  ]) assert.throws(() => agent.assertNoMoney(sql), /Comments are not allowed/, sql);
});

// ═══ Edit path and empty list on the Vendor POs page ═══

test('vendor POs list: a non-ELT response carries X-Money-Hidden even when there are no rows', async () => {
  const pool = makeVpoPool();
  pool.state.row = null;                         // empty table
  const orig = pool.query.bind(pool);
  pool.query = async (sql, args) => (/^SELECT \* FROM vendor_pos ORDER BY/i.test(String(sql).replace(/\s+/g, ' ').trim()) ? [[]] : orig(sql, args));
  const router = loadVpo(pool);
  const no = await call(find(router, 'get', '/api/vendor-pos'), { ...asUser('PM') });
  assert.deepStrictEqual(no.body, []);
  assert.strictEqual(no.headers['X-Money-Hidden'], '1');
  const yes = await call(find(router, 'get', '/api/vendor-pos'), { ...asUser('ELT') });
  assert.strictEqual(yes.headers['X-Money-Hidden'], undefined);
});

test('Vendor POs page: the row editor and the Add form lock PO Price for non-ELT', () => {
  const src = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  // row editor
  assert.ok(/c\.key === 'po_price' && \(r\.money_hidden \|\| state\.vendorMoneyHidden\)/.test(src), 'row editor locks po_price');
  // Add form depends on the header, not on a loaded row
  assert.ok(/name="po_price"[^>]*\$\{state\.vendorMoneyHidden \? 'disabled/.test(src), 'Add form locks po_price from the header');
  assert.ok(/X-Money-Hidden/.test(src), 'list() reads the header');
});
