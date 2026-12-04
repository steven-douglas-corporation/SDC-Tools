import "server-only";

import { warehouseSnapshot } from "@/lib/data-warehouse";
import { shapeWarehouseModel, type ModelLinkRow, type ModelStatusRow, type WarehouseModel } from "@/lib/warehouse-model-shape";

// Reads the warehouse's catalog: the designed model beside what is built. The two
// views do the comparing (tools/data-warehouse/sql/08_catalog.sql); see
// lib/warehouse-model-shape.ts for what the rows become.
export async function readWarehouseModel(): Promise<WarehouseModel> {
  return warehouseSnapshot(async (q) => {
    const tables = await q<ModelStatusRow>(
      `SELECT table_name AS "tableName", kind, subject_area AS "subjectArea", status, grain, description, source
         FROM catalog.model_status
        ORDER BY sort_order NULLS LAST, table_name`,
    );
    const links = await q<ModelLinkRow>(
      `SELECT fact_name AS "factName", dimension_name AS "dimensionName", link, is_enforced AS "isEnforced",
              is_one_to_one AS "isOneToOne"
         FROM catalog.fact_dimension_status
        ORDER BY fact_name, dimension_name`,
    );
    return shapeWarehouseModel(tables, links);
  });
}
