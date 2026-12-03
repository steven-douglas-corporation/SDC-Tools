import "server-only";

import { warehouseConfigured, warehouseSnapshot } from "@/lib/data-warehouse";
import { toHiringPositions, type WarehouseHiringPosition, type WarehouseHiringRow } from "@/lib/hiring-warehouse-parse";
import { devFakeHiringEnabled, fakeWarehouseHiringRows } from "@/lib/dev-fake-hiring";

// ── Open positions, read from the DataWarehouse ─────────────────────────────
//
// The Paylocity Recruiting export no longer sits on the share as Job.xlsx: the
// warehouse loader takes it, and paylocity.hiring_position is its latest file.
// Same arrangement as the roster and position families (paylocity-warehouse.ts):
// when the warehouse isn't configured or can't be read this throws, and
// hiring-positions.ts turns that into the page's hiring error note while
// positions created inside SDC Reports keep showing. There is no file fallback;
// a stale copy answering for a live requisition list is the failure
// data-warehouse.ts exists to prevent.

export const WAREHOUSE_HIRING_LABEL = 'DataWarehouse paylocity.hiring_position';

export async function readHiringPositionsFromWarehouse(): Promise<WarehouseHiringPosition[]> {
  // Local development only: fake postings instead of the warehouse (dev-fake-hiring.ts).
  if (devFakeHiringEnabled()) return toHiringPositions(fakeWarehouseHiringRows());
  if (!warehouseConfigured()) {
    throw new Error("The DataWarehouse is not configured: set DATAWAREHOUSE_URL in .env.");
  }
  const rows = await warehouseSnapshot((q) =>
    q<WarehouseHiringRow>(
      `SELECT hiring_job_id AS "hiringJobId", job_title AS "jobTitle", hiring_department AS "hiringDepartment",
              hiring_managers AS "hiringManagers", job_status AS "jobStatus", job_sub_status AS "jobSubStatus",
              published_at AS "publishedAt"
       FROM paylocity.hiring_position
       ORDER BY published_at DESC NULLS LAST, hiring_job_id`,
    ),
  );
  return toHiringPositions(rows);
}
