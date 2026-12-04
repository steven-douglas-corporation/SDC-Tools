// ── The warehouse's model, shaped for the Warehouse Model page (2026-12-02) ───
//
// The design lives in the warehouse's catalog (tools/data-warehouse/catalog/model.toml,
// loaded into catalog.model_table and catalog.fact_dimension). Two views compare it with
// what is built: catalog.model_status and catalog.fact_dimension_status
// (tools/data-warehouse/sql/08_catalog.sql). lib/warehouse-model.ts reads those views;
// this file turns the rows into what the page draws. Pure on purpose, so
// tests/warehouse-model.test.ts can assert it without a database.

export type ModelStatus = "built" | "planned" | "proposed";

export type ModelTable = {
  /** With its schema: "fact.job_hours". */
  name: string;
  kind: "fact" | "dimension";
  /** Facts only: "cost_and_revenue" or "labor_and_schedule". */
  subjectArea: string | null;
  status: ModelStatus;
  /** Facts: what one row is. */
  grain: string | null;
  /** Dimensions: what it holds. */
  description: string | null;
  source: string | null;
};

export type ModelLink = {
  fact: string;
  dimension: string;
  /** "code": the fact carries the source's code until the dimension is built. */
  link: "key" | "code";
  /** The fact holds at most one row per dimension row (fact.job_summary to dimension.job). Otherwise many to one. */
  oneToOne: boolean;
};

/** One row of catalog.model_status. */
export type ModelStatusRow = {
  tableName: string;
  kind: string;
  subjectArea: string | null;
  status: string;
  grain: string | null;
  description: string | null;
  source: string | null;
};

/** One row of catalog.fact_dimension_status. */
export type ModelLinkRow = { factName: string; dimensionName: string; link: string; isEnforced: boolean; isOneToOne: boolean };

export type WarehouseModel = {
  dimensions: ModelTable[];
  facts: ModelTable[];
  links: ModelLink[];
  /** Tables that exist in the dimension or fact schema and are missing from the design. */
  notInDesign: string[];
  /** Keyed links between two built tables with no foreign key behind them. */
  unenforced: ModelLink[];
};

export const SUBJECT_AREA_LABEL: Record<string, string> = {
  cost_and_revenue: "Cost and revenue",
  labor_and_schedule: "Labor and schedule",
};

export const STATUS_LABEL: Record<ModelStatus, string> = { built: "Built", planned: "Planned", proposed: "Proposed" };

/** Rows arrive in the design file's order (catalog.model_status.sort_order) and keep it. */
export function shapeWarehouseModel(tables: ModelStatusRow[], links: ModelLinkRow[]): WarehouseModel {
  const designed: ModelTable[] = [];
  const notInDesign: string[] = [];
  for (const r of tables) {
    if (r.status === "not_in_design") {
      notInDesign.push(r.tableName);
      continue;
    }
    designed.push({
      name: r.tableName,
      kind: r.kind === "fact" ? "fact" : "dimension",
      subjectArea: r.subjectArea,
      status: r.status === "built" ? "built" : r.status === "proposed" ? "proposed" : "planned",
      grain: r.grain,
      description: r.description,
      source: r.source,
    });
  }
  const built = new Set(designed.filter((t) => t.status === "built").map((t) => t.name));
  const shaped: ModelLink[] = links.map((l) => ({
    fact: l.factName,
    dimension: l.dimensionName,
    link: l.link === "code" ? "code" : "key",
    oneToOne: l.isOneToOne === true,
  }));
  const unenforced = links
    .filter((l) => l.link === "key" && !l.isEnforced && built.has(l.factName) && built.has(l.dimensionName))
    .map((l): ModelLink => ({ fact: l.factName, dimension: l.dimensionName, link: "key", oneToOne: l.isOneToOne === true }));
  return {
    dimensions: designed.filter((t) => t.kind === "dimension"),
    facts: designed.filter((t) => t.kind === "fact"),
    links: shaped,
    notInDesign: notInDesign.sort(),
    unenforced,
  };
}

/** "fact.job_hours" -> "job_hours": the short name used in the bus matrix's headings. */
export const shortName = (name: string): string => name.slice(name.indexOf(".") + 1);
