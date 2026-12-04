'use strict';
// The price the Invoicing tab bases milestone dollars on: the Sales Price the ETC
// Planner (Reports) pushes live (pricing_sales_price). NOT pricing_total — a
// milestone percent is a share of the Sales Price only; change quotes are their own
// milestone rows with a typed amount, so adding them here would count them twice
// (see the note above PortalCalc.milestoneAmounts). The old hand-imported
// contract_value is never used: a job Reports has not synced has no price (null), so
// it shows percent only instead of a stale dollar figure.
function livePrice(row) {
  if (!row || row.pricing_sales_price == null) return null;
  return row.pricing_sales_price;
}
module.exports = { livePrice };
