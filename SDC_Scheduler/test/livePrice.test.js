'use strict';
// Invoicing's price rule: the live Sales Price from Reports, never the Total (change
// quotes are their own milestone rows) and never contract_value. Run: npm test (no
// database or network needed).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { livePrice } = require('../lib/livePrice');

test('uses the live Sales Price, not the Total', () => {
  assert.strictEqual(livePrice({ pricing_total: 120000, pricing_sales_price: 100000, contract_value: 90000 }), 100000);
});

test('never falls back to the Total or to contract_value', () => {
  assert.strictEqual(livePrice({ pricing_total: 120000, pricing_sales_price: null, contract_value: 90000 }), null);
  assert.strictEqual(livePrice({ contract_value: 90000 }), null);
  assert.strictEqual(livePrice(undefined), null);
});

test('milestone dollars are percent x the live Sales Price', () => {
  const PortalCalc = require('../public/portalCalc');
  const row = { pricing_total: 120000, pricing_sales_price: 100000, contract_value: 90000 };
  const f = { name: 'Pre-ship', percent: 25 };
  const m = PortalCalc.milestoneAmounts([f], livePrice(row), 1);
  assert.deepStrictEqual(m.get(f), { amount: 25000, kind: 'calc' });
  const unsynced = PortalCalc.milestoneAmounts([f], livePrice({ contract_value: 90000 }), 1);
  assert.deepStrictEqual(unsynced.get(f), { amount: null, kind: null });
});

test('routes/financials.js reads the live price, not contract_value or the Total', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'financials.js'), 'utf8');
  assert.ok(/livePrice/.test(src));
  assert.ok(!/SELECT[^;]*contract_value/.test(src), 'must not select contract_value for milestone dollars');
  assert.ok(!/SELECT[^;]*pricing_total/.test(src), 'must not select pricing_total for milestone dollars');
});
