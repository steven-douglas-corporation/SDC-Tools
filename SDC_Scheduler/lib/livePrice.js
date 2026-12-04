'use strict';
// The price the Invoicing tab bases milestone dollars on: what the ETC Planner
// (Reports) pushes live. pricing_total (Sales Price + Change Quote) when the job
// has one, otherwise pricing_sales_price. The old hand-imported contract_value is
// never used — a job Reports has not synced has no price (null), so it shows
// percent only instead of a stale dollar figure.
function livePrice(row) {
  if (!row) return null;
  if (Number(row.pricing_total) > 0) return row.pricing_total;
  return row.pricing_sales_price == null ? null : row.pricing_sales_price;
}
module.exports = { livePrice };
