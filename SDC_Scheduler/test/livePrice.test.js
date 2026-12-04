'use strict';
// Invoicing's price rule: Total if the job has one, else Sales Price, never
// contract_value. Run: npm test (no database or network needed).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { livePrice } = require('../lib/livePrice');

test('uses Total (Sales Price + Change Quote) when present', () => {
  assert.strictEqual(livePrice({ pricing_total: 120000, pricing_sales_price: 100000, contract_value: 90000 }), 120000);
});

test('falls back to Sales Price when there is no Total', () => {
  assert.strictEqual(livePrice({ pricing_total: null, pricing_sales_price: 100000, contract_value: 90000 }), 100000);
  assert.strictEqual(livePrice({ pricing_total: 0, pricing_sales_price: 100000 }), 100000);
});

test('never falls back to contract_value', () => {
  assert.strictEqual(livePrice({ pricing_total: null, pricing_sales_price: null, contract_value: 90000 }), null);
  assert.strictEqual(livePrice(undefined), null);
});

test('milestone dollars are percent x the live price', () => {
  const PortalCalc = require('../public/portalCalc');
  const row = { pricing_total: 120000, pricing_sales_price: 100000, contract_value: 90000 };
  const f = { name: 'Pre-ship', percent: 25 };
  const m = PortalCalc.milestoneAmounts([f], livePrice(row), 1);
  assert.deepStrictEqual(m.get(f), { amount: 30000, kind: 'calc' });
  const unsynced = PortalCalc.milestoneAmounts([f], livePrice({ contract_value: 90000 }), 1);
  assert.deepStrictEqual(unsynced.get(f), { amount: null, kind: null });
});

test('routes/financials.js reads the live price, not contract_value', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'financials.js'), 'utf8');
  assert.ok(/livePrice/.test(src));
  assert.ok(!/SELECT[^;]*contract_value/.test(src), 'must not select contract_value for milestone dollars');
});
