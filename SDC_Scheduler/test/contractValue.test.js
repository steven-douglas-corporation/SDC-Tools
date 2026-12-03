'use strict';
// PUT /api/projects/:id: only the ELT may write contract_value (the sales price).
// Run: npm test. No database or network: the pool and Reports are stubbed.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const Module = require('module');

process.env.AUTH_ENABLED = 'true';
process.env.JWT_SECRET = 'test-secret-not-the-dev-default';

let REPORTS_ROLE = 'PM';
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
    return express;
  }
  if (/lib[\\/]mysqlDb(\.js)?$/.test(request) || request === './mysqlDb') {
    return { isEtcSharedConfigured: () => true, etcQuery: async () => [[{ role: REPORTS_ROLE, active: 1 }]] };
  }
  // Everything else is the real module: a missing dependency fails the test.
  return realLoad.call(this, request, parent, isMain);
};

const money = require('../lib/moneyAccess');
const createRouter = require('../routes/projects');

let n = 0;
function setup() {
  const writes = [];
  const pool = {
    async query(sql, args) {
      const q = String(sql).replace(/\s+/g, ' ').trim();
      if (/^SELECT \* FROM projects WHERE name/i.test(q)) return [[{ id: 7, name: 'Job A', contract_value: 100000 }]];
      if (/FROM users WHERE id/i.test(q)) return [[{ reports_user_id: 5 }]];
      if (/^SELECT \* FROM projects WHERE id/i.test(q)) return [[{ id: 7, name: 'Job A', status: 'active', contract_value: 100000 }]];
      if (/^UPDATE projects SET/i.test(q)) { writes.push({ q, args }); return [{}]; }
      return [[]];
    },
  };
  const router = createRouter({ pool, io: {}, requireRole: () => (_q, _s, nx) => nx && nx(), cascadeSchedule() {}, logHistory() {}, plannerClient: {} });
  const route = router.routes.find(r => r.method === 'put' && r.path === '/api/projects/:id');
  return { route, writes, router };
}
async function put(route, role, body) {
  REPORTS_ROLE = role;
  const req = { params: { id: '7' }, body, authUser: { id: 1000 + (n++), role: 'editor' } };
  return new Promise((resolve) => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { resolve({ code: this.code, body: b }); } };
    route.handler(req, res);
  });
}

test('non-ELT editor cannot write contract_value', async () => {
  const { route, writes } = setup();
  const r = await put(route, 'PM', { contract_value: '$1.00' });
  assert.strictEqual(r.code, 403);
  assert.strictEqual(r.body.code, 'ELT_ONLY');
  assert.strictEqual(writes.length, 0, 'nothing is written');
});

test('non-ELT editor cannot clear it either (null / empty string)', async () => {
  const { route, writes } = setup();
  for (const v of [null, '']) assert.strictEqual((await put(route, 'PM', { contract_value: v })).code, 403);
  assert.strictEqual(writes.length, 0);
});

test('non-ELT editor can still change other fields', async () => {
  const { route, writes } = setup();
  const r = await put(route, 'PM', { status: 'on_hold' });
  assert.strictEqual(r.code, 200);
  assert.strictEqual(writes.length, 1);
  assert.ok(!/contract_value/.test(writes[0].q));
  assert.ok(!('contract_value' in r.body), 'price is never sent back');
});

test('ELT can write contract_value', async () => {
  const { route, writes } = setup();
  const r = await put(route, 'ELT', { contract_value: '$172,000.00' });
  assert.strictEqual(r.code, 200);
  assert.strictEqual(writes.length, 1);
  assert.ok(/contract_value = \?/.test(writes[0].q));
  assert.deepStrictEqual(writes[0].args, [172000, 7]);
});

test('a save with nothing to update does not return the sales price', async () => {
  const { route } = setup();
  for (const role of ['PM', 'ELT']) {
    const r = await put(route, role, { not_a_field: 1 });
    assert.strictEqual(r.code, 200);
    assert.ok(!('contract_value' in r.body), role + ': price is not on the wire');
  }
});

test('creating a project that already exists does not return the sales price', async () => {
  const { router } = setup();
  const route = router.routes.find(r => r.method === 'post' && r.path === '/api/projects');
  const r = await new Promise((resolve) => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { resolve({ code: this.code, body: b }); } };
    route.handler({ body: { name: 'Job A' }, authUser: { id: 1, role: 'editor' } }, res);
  });
  assert.strictEqual(r.body.name, 'Job A');
  assert.ok(!('contract_value' in r.body));
});
