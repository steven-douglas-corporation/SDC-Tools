'use strict';
// PUT /api/vendor-pos/:id: on a row synced from Total ETO, PO dates and tracking cannot be typed
// (DEVPRAC-12). Run: npm test. No database or network: express and the pool are stubbed.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');

const realLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'express') {
    const Router = () => {
      const routes = [];
      const reg = (method) => (p, ...h) => { routes.push({ method, path: p, handler: h[h.length - 1] }); };
      return { routes, get: reg('get'), post: reg('post'), put: reg('put'), delete: reg('delete'), use() {} };
    };
    return { Router };
  }
  return realLoad.call(this, request, parent, isMain);
};
const createRouter = require('../routes/vendorPos');

function setup(row) {
  const writes = [];
  const pool = {
    async query(sql, args) {
      if (/^SELECT/i.test(sql)) return [[row]];
      writes.push({ sql, args });
      return [{}];
    },
  };
  const router = createRouter({ pool, io: { emit() {} }, requireRole: () => (_q, _s, n) => n() });
  const put = router.routes.find(r => r.method === 'put').handler;
  return { writes, put };
}
async function call(put, body) {
  const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await put({ params: { id: '7' }, body }, res);
  return res;
}
const SYNCED = { id: 7, eto_synced: 1, po_date: '2026-11-01', eta: '2026-12-10', delivery_date: null, tracking: '1Z999', comments: null };

for (const [field, value] of [['po_date', '2026-11-02'], ['eta', '2026-12-20'], ['delivery_date', '2026-12-01'], ['tracking', 'typed here']]) {
  test(`an ETO row refuses a typed ${field}`, async () => {
    const { writes, put } = setup({ ...SYNCED });
    const res = await call(put, { [field]: value });
    assert.strictEqual(res.code, 409);
    assert.deepStrictEqual(res.body.fields, [field]);
    assert.match(res.body.error, /Total ETO/);
    assert.strictEqual(writes.length, 0);
  });
}

test('an ETO row refuses the whole save when one field is ETO-owned', async () => {
  const { writes, put } = setup({ ...SYNCED });
  const res = await call(put, { comments: 'call vendor', eta: '2026-12-20' });
  assert.strictEqual(res.code, 409);
  assert.strictEqual(writes.length, 0);
});

test('an ETO row still takes Scheduler-owned fields', async () => {
  const { writes, put } = setup({ ...SYNCED });
  const res = await call(put, { comments: 'call vendor', priority: 1, pm: 'Pat' });
  assert.strictEqual(res.code, 200);
  assert.strictEqual(writes.length, 1);
  assert.match(writes[0].sql, /`comments` = \?, `priority` = \?, `pm` = \?|`priority` = \?, `pm` = \?, `comments` = \?/);
});

test('an ETO row accepts an ETO-owned field sent back unchanged', async () => {
  const { put } = setup({ ...SYNCED });
  const res = await call(put, { eta: '2026-12-10', tracking: '1Z999', delivery_date: '', comments: 'ok' });
  assert.strictEqual(res.code, 200);
});

test('a hand-added row (not from ETO) is unchanged by this rule', async () => {
  const { writes, put } = setup({ ...SYNCED, eto_synced: 0 });
  const res = await call(put, { eta: '2026-12-20', tracking: 'typed here' });
  assert.strictEqual(res.code, 200);
  assert.strictEqual(writes.length, 1);
});
