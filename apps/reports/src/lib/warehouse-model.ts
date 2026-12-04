import "server-only";

import { warehouseSnapshot } from "@/lib/data-warehouse";
import { JOB_FLOW, type JobHours } from "@/lib/business-model";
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

// The hours booked to jobs, summed by section and function, for the business flow's effort
// shares. Every hour on record that a later snapshot has not replaced. Totals only: no
// person, job or customer leaves the warehouse here.
export async function readJobHours(): Promise<JobHours | null> {
  return warehouseSnapshot(async (q) => {
    const rows = await q<{ section: number | null; fn: number | null; hours: string; from: string; to: string }>(
      `SELECT section_number AS section, function_number AS fn, sum(hours)::text AS hours,
              to_char(min(work_date), 'YYYY-MM-DD') AS "from", to_char(max(work_date), 'YYYY-MM-DD') AS "to"
         FROM fact.job_hours
        WHERE NOT superseded_by_snapshot
        GROUP BY section_number, function_number`,
    );
    if (rows.length === 0) return null;

    // How long each stage ran on each finished job, estimated from its time bookings
    // (lib/business-model.ts, "Length", says why). The stages' rules are sent in, so the
    // sections stay written in one place; only "which side of the house is a function"
    // is repeated here, and must match workGroupOf(): the shop is 4xx plus 512 and 513.
    //
    // A job counts for a stage when it booked at least 80 hours to it, its first booking
    // is more than 45 days after the hours on record begin (so the start was seen), and
    // its last is more than 60 days old (so it is over).
    const rules = JOB_FLOW.filter((s) => s.hours && !s.hours.noLength).map((s) => ({
      stage: s.name,
      sections: s.hours!.sections,
      side: s.hours!.side ?? null,
    }));
    const lengthRows = await q<{ stage: string; days: number }>(
      `WITH rule AS (
         SELECT r->>'stage' AS stage, r->>'side' AS side,
                ARRAY(SELECT jsonb_array_elements_text(r->'sections')::int) AS sections
           FROM jsonb_array_elements($1::jsonb) AS r
       ), span AS (
         SELECT min(work_date) AS first_day, max(work_date) AS last_day FROM fact.job_hours WHERE NOT superseded_by_snapshot
       ), day AS (
         SELECT rule.stage, h.job_key, h.work_date, sum(h.hours) AS hours
           FROM fact.job_hours AS h
           JOIN rule ON h.section_number = ANY (rule.sections)
                    AND (rule.side IS NULL
                         OR rule.side = CASE WHEN h.function_number BETWEEN 400 AND 499 OR h.function_number IN (512, 513)
                                             THEN 'shop' ELSE 'engineering' END)
          WHERE NOT h.superseded_by_snapshot AND h.job_key > 0 AND h.function_number BETWEEN 100 AND 599
          GROUP BY rule.stage, h.job_key, h.work_date
       ), run AS (
         SELECT stage, job_key, work_date,
                sum(hours) OVER (PARTITION BY stage, job_key ORDER BY work_date) / sum(hours) OVER (PARTITION BY stage, job_key) AS done,
                sum(hours) OVER (PARTITION BY stage, job_key) AS total
           FROM day
       ), job AS (
         SELECT stage, job_key, max(total) AS total, min(work_date) AS first_day, max(work_date) AS last_day,
                min(work_date) FILTER (WHERE done >= 0.10) AS from_day,
                min(work_date) FILTER (WHERE done >= 0.90) AS to_day
           FROM run
          GROUP BY stage, job_key
       )
       SELECT job.stage, (job.to_day - job.from_day + 1)::int AS days
         FROM job, span
        WHERE job.total >= 80 AND job.first_day > span.first_day + 45 AND job.last_day < span.last_day - 60`,
      [JSON.stringify(rules)],
    );
    const lengths: Record<string, number[]> = {};
    for (const r of lengthRows) (lengths[r.stage] ??= []).push(r.days);

    return {
      lengths,
      rows: rows.map((r) => ({ section: r.section, fn: r.fn, hours: Number(r.hours) })),
      from: rows.reduce((a, r) => (r.from < a ? r.from : a), rows[0].from),
      to: rows.reduce((a, r) => (r.to > a ? r.to : a), rows[0].to),
    };
  });
}
