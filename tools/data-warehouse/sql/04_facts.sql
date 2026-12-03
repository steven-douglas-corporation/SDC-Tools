-- DataWarehouse (PostgreSQL): facts, and the refresh that loads every
-- dimension and fact.
--
-- Run after 03_dimensions.sql, as the database owner. Safe to re-run: tables
-- are only created when missing, and functions are CREATE OR REPLACE.

CREATE SCHEMA IF NOT EXISTS fact;

-- ── Job hours ───────────────────────────────────────────────────────────────
-- Grain: one Paylocity punch row (employee, work date, job, section, function,
-- travel) as delivered, plus the migration snapshot unpivoted to one row per job
-- and section-function (lifetime hours through 2025-01-31; Employee = Unknown,
-- WorkDate = 2025-01-31; see LoadJobHours). Vertical: one hours value per row. Punches have no ID in Paylocity, so loads replace whole
-- years rather than upserting rows: a punch edited or deleted in Paylocity is
-- simply different in the next file, and replacing the year picks that up.

CREATE TABLE IF NOT EXISTS fact.job_hours (
    job_hours_id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    date_key        integer     NOT NULL REFERENCES dimension.date (date_key),
    employee_key    bigint      NOT NULL REFERENCES dimension.employee (employee_key),
    employee_id     text,                    -- Paylocity Employee Id, kept even when unmatched
    work_date       date        NOT NULL,
    work_year       integer     NOT NULL,    -- the replace window
    job_code        text,                    -- as in Paylocity: '0114', '2025 SERVICE', 'Not Defined'
    job_number      text,                    -- digits-only codes without leading zeros; NULL otherwise
    job_name        text,
    section_code    text,
    section_number  integer,
    function_code   text,
    function_number integer,
    travel_code     text,                    -- as in Paylocity
    travel_location text,                    -- 'Not Defined' -> Concord, 'TRAVEL' -> Travel (the Power BI rule)
    hours          numeric     NOT NULL,
    source_report   text        NOT NULL,
    source_file_id   bigint      NOT NULL,
    source_sheet_row integer     NOT NULL,
    loaded_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_job_hours_date_key     ON fact.job_hours (date_key);
CREATE INDEX IF NOT EXISTS ix_job_hours_employee_key ON fact.job_hours (employee_key);
CREATE INDEX IF NOT EXISTS ix_job_hours_job_number   ON fact.job_hours (job_number);
CREATE INDEX IF NOT EXISTS ix_job_hours_work_year    ON fact.job_hours (work_year);

-- Punches already counted inside the migration snapshot: January 2025 punches on
-- jobs the snapshot covers (see LoadJobHours). Kept, not deleted, exactly as the
-- reports app does (actual-hours.ts, supersededBySnapshot / OUTSIDE_SNAPSHOT).
-- Totals: sum(hours) WHERE NOT superseded_by_snapshot.
ALTER TABLE fact.job_hours ADD COLUMN IF NOT EXISTS superseded_by_snapshot boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS ix_job_hours_source_report ON fact.job_hours (source_report);

-- The person's name as the source gives it, for punches whose report carries a name and
-- no Employee Id (the temp punches, SourceReport 'temp_punches'). NULL for every other
-- source. When such a report gains an Employee Id, employee_id fills in and this stays
-- as a convenience.
ALTER TABLE fact.job_hours ADD COLUMN IF NOT EXISTS employee_name text;

-- Replace every year present in staging with what staging holds now.
-- Each punch gets the employee version in effect on its work date; punches
-- dated before the employee history starts get the employee's earliest
-- version, and punches for an employee missing from every roster get -1.
CREATE OR REPLACE FUNCTION fact.load_job_hours() RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    snapshot_through constant date := date '2025-01-31';   -- the reports app's SNAPSHOT_THROUGH_MONTH '2025-01'
    n_deleted   int;
    n_inserted  int;
    n_snapshot  int;
    n_flagged   int;
    n_temp      int;
    years       int[];
BEGIN
    -- Punches: replace every year present in staging, for the punch sources only.
    SELECT array_agg(DISTINCT extract(year FROM work_date)::int ORDER BY extract(year FROM work_date)::int)
    INTO years
    FROM paylocity.job_hours WHERE work_date IS NOT NULL;

    DELETE FROM fact.job_hours
    WHERE work_year = ANY (years)
      AND source_report IN (SELECT report_key FROM paylocity.job_hours_source);
    GET DIAGNOSTICS n_deleted = ROW_COUNT;

    INSERT INTO fact.job_hours
        (date_key, employee_key, employee_id, work_date, work_year, job_code, job_number, job_name,
         section_code, section_number, function_code, function_number, travel_code, travel_location,
         hours, source_report, source_file_id, source_sheet_row, employee_name)
    SELECT coalesce(dd.date_key, -1),
           coalesce(emp.employee_key, -1),
           h.employee_id,
           h.work_date,
           extract(year FROM h.work_date)::int,
           h.job_code, h.job_number, h.job_name,
           h.section_code, h.section_number, h.function_code, h.function_number,
           h.travel,
           CASE WHEN upper(h.travel) = 'TRAVEL' THEN 'Travel'
                WHEN h.travel = 'Not Defined'   THEN 'Concord'
                ELSE h.travel END,
           h.hours,
           h.source_report, h.file_id, h.sheet_row, h.employee_name
    FROM paylocity.job_hours AS h
    LEFT JOIN dimension.date AS dd ON dd.date = h.work_date
    LEFT JOIN LATERAL (
        SELECT e.employee_key
        FROM dimension.employee AS e
        WHERE e.employee_id = h.employee_id AND e.employee_key > 0
        ORDER BY (e.valid_from::date <= h.work_date) DESC,                          -- versions in effect by then first
                 CASE WHEN e.valid_from::date <= h.work_date THEN e.valid_from END DESC NULLS LAST,  -- the latest of those
                 e.valid_from                                                         -- otherwise the earliest
        LIMIT 1
    ) AS emp ON true
    WHERE h.work_date IS NOT NULL AND h.hours IS NOT NULL;
    GET DIAGNOSTICS n_inserted = ROW_COUNT;

    -- Migration snapshot (Hours Through 20250131.xlsx), already unpivoted by the staging
    -- view paylocity.job_hours_snapshot: lifetime hours per job and section-function
    -- through 2025-01-31, from before the punch feed. The source has no employee and no
    -- date, so Employee = Unknown (-1) and WorkDate = 2025-01-31 (Jon, 2026-10-04; Power BI
    -- did the same: Employee 0, Date 20250131). Replaced whole on every refresh.
    DELETE FROM fact.job_hours WHERE source_report = 'hours_through_20250131';
    INSERT INTO fact.job_hours
        (date_key, employee_key, employee_id, work_date, work_year, job_code, job_number, job_name,
         section_code, section_number, function_code, function_number, hours,
         source_report, source_file_id, source_sheet_row)
    SELECT to_char(s.through_date, 'YYYYMMDD')::int, -1, NULL, s.through_date, extract(year FROM s.through_date)::int,
           s.job_code, s.job_number, s.job_name,
           s.section_code, s.section_number, s.function_code, s.function_number, s.hours,
           'hours_through_20250131', s.file_id, s.sheet_row
    FROM paylocity.job_hours_snapshot AS s;
    GET DIAGNOSTICS n_snapshot = ROW_COUNT;

    -- No double counting, the reports app's rule (actual-hours.ts, 2026-09-28): the
    -- snapshot already contains January 2025, and the punch feed starts 2025-01-06. So a
    -- punch dated on or before the snapshot's month counts only when its job has NO
    -- non-zero snapshot row. Per job, not per section: a 0 in the crosstab means no hours
    -- were booked there. Jobs the snapshot doesn't cover keep their January punches,
    -- since they're the only record of that work (Power BI's flat 2025-02-01 cut-over
    -- dropped them). Rows are flagged, not deleted.
    UPDATE fact.job_hours AS f
    SET superseded_by_snapshot = coalesce(f.source_report <> 'hours_through_20250131'
                                  AND f.work_date <= snapshot_through
                                  AND f.job_number IN (SELECT job_number FROM paylocity.job_hours_snapshot
                                                        WHERE job_number IS NOT NULL), false)  -- no job number: not superseded
    WHERE f.work_year <= extract(year FROM snapshot_through)::int;
    SELECT count(*) INTO n_flagged FROM fact.job_hours WHERE superseded_by_snapshot;
    SELECT count(*) INTO n_temp FROM fact.job_hours WHERE source_report = 'temp_punches';

    RETURN jsonb_build_object('years_replaced', years, 'rows_removed', n_deleted, 'rows_loaded', n_inserted,
                              'snapshot_rows', n_snapshot, 'punches_superseded_by_snapshot', n_flagged,
                              'temp_punch_rows', n_temp);
END;
$$;

-- ── Refresh ─────────────────────────────────────────────────────────────────
-- Dimensions first, then facts (facts look up dimension keys). Called by the
-- loader at the end of each run, in one transaction: if anything fails, the
-- warehouse keeps its previous state.
CREATE OR REPLACE FUNCTION integration.refresh_warehouse() RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    employee  jsonb;
    job_hours jsonb;
BEGIN
    employee  := dimension.load_employee();
    job_hours := fact.load_job_hours();
    RETURN jsonb_build_object('employee', employee, 'job_hours', job_hours);
END;
$$;

-- ── Rebuild the employee history ────────────────────────────────────────────
-- Run by hand, once, after a change to what dimension.load_employee tracks or
-- works out, when the existing history should show the new attributes too:
--
--   SELECT integration.rebuild_employee_history();
--
-- It empties the employee dimension, replays every roster snapshot since the
-- history start through the current load, and reloads the job hours so each punch
-- points at the rebuilt version in effect on its work date. One transaction: if
-- anything fails, the warehouse keeps its previous state.
--
-- Employee keys are issued again, so every employee_key changes. Nothing outside
-- fact.job_hours stores one (checked 2026-12-02: the reports app reads
-- employee_id); check again before running this if that may have changed.
--
-- Without it nothing is lost: the next ordinary load gives every employee a new
-- version carrying the new attributes, and older versions keep them NULL.
CREATE OR REPLACE FUNCTION integration.rebuild_employee_history() RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    n_before  int;
    employee  jsonb;
    job_hours jsonb;
BEGIN
    SELECT count(*) INTO n_before FROM dimension.employee WHERE employee_key > 0;

    -- Facts point at the versions about to go; park them on Unknown until the reload.
    UPDATE fact.job_hours SET employee_key = -1 WHERE employee_key > 0;
    DELETE FROM dimension.employee WHERE employee_key > 0;
    UPDATE integration.dimension_load SET last_snapshot_utc = NULL WHERE table_name = 'dimension.employee';

    employee  := dimension.load_employee();
    job_hours := fact.load_job_hours();
    RETURN jsonb_build_object('versions_before', n_before,
                              'versions_after', (SELECT count(*) FROM dimension.employee WHERE employee_key > 0),
                              'employee', employee, 'job_hours', job_hours);
END;
$$;
