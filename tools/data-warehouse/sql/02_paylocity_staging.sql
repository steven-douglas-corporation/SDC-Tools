-- DataWarehouse (PostgreSQL): Paylocity staging. One typed view per report, built
-- from the raw rows in raw_paylocity.file_row.
--
-- Run after 01_schema.sql, as the database owner. Safe to re-run: functions and
-- views are CREATE OR REPLACE, the settings table is IF NOT EXISTS, and its seed
-- rows are only inserted when missing.
--
--   psql "host=localhost port=5432 dbname=DataWarehouse user=dw_loader" -v ON_ERROR_STOP=1 -f 02_paylocity_staging.sql
--
-- Staging stays faithful to the source: it converts text to proper types and
-- parses codes, but makes no business decisions. Matching jobs to Total ETO,
-- and relabelling Travel happen in the dimension and fact layers. Codes keep their original text next to the parsed
-- number, so nothing is lost.
--
-- Every view carries file_id and snapshot_utc (when Paylocity produced the
-- file), so any row traces back to integration.source_file.

CREATE SCHEMA IF NOT EXISTS paylocity;

-- ── Conversion helpers ──────────────────────────────────────────────────────
-- Each returns NULL for a value it can't convert, rather than failing the query.

CREATE OR REPLACE FUNCTION integration.try_numeric(value text) RETURNS numeric
LANGUAGE sql STABLE PARALLEL SAFE AS $$
    SELECT CASE WHEN pg_input_is_valid(btrim(value), 'numeric') THEN btrim(value)::numeric END
$$;

CREATE OR REPLACE FUNCTION integration.try_timestamp(value text) RETURNS timestamp
LANGUAGE sql STABLE PARALLEL SAFE AS $$
    SELECT CASE WHEN pg_input_is_valid(btrim(value), 'timestamp') THEN btrim(value)::timestamp END
$$;

CREATE OR REPLACE FUNCTION integration.try_date(value text) RETURNS date
LANGUAGE sql STABLE PARALLEL SAFE AS $$
    SELECT integration.try_timestamp(value)::date
$$;

-- A clock time as text ('08:00 AM', '04:30 PM', '13:05') -> time of day.
CREATE OR REPLACE FUNCTION integration.try_time(value text) RETURNS time
LANGUAGE sql STABLE PARALLEL SAFE AS $$
    SELECT CASE WHEN pg_input_is_valid(btrim(value), 'time') THEN btrim(value)::time END
$$;

-- 'Yes' / 'No' (any case) -> true / false; anything else -> NULL.
CREATE OR REPLACE FUNCTION integration.yes_no(value text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT CASE lower(btrim(value)) WHEN 'yes' THEN true WHEN 'no' THEN false END
$$;

-- A section or function code as a number: '10' -> 10, '010 - Complete Design & Build' -> 10.
-- 'Not Defined', blanks and anything else that isn't a number -> NULL.
-- Same rule as the reports app's normalizeSectionId / normalizeFunctionId.
CREATE OR REPLACE FUNCTION integration.code_number(value text) RETURNS integer
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT CASE WHEN btrim(split_part(btrim(value), '-', 1)) ~ '^[0-9]{1,9}$'
                THEN btrim(split_part(btrim(value), '-', 1))::integer END
$$;

-- A job number with leading zeros removed: '0114' -> '114'. Only for codes that are
-- all digits; named categories ('2025 SERVICE', 'Not Defined') and machine-suffixed
-- codes ('1037-02') return NULL and are resolved against the job master later.
CREATE OR REPLACE FUNCTION integration.job_number(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT CASE WHEN btrim(value) ~ '^[0-9]+$'
                THEN coalesce(nullif(ltrim(btrim(value), '0'), ''), '0') END
$$;

-- ── Employees ───────────────────────────────────────────────────────────────

-- Every daily snapshot of the roster: the history a slowly-changing employee
-- dimension is built from.
CREATE OR REPLACE VIEW paylocity.employee_information_snapshot AS
SELECT
    nullif(btrim(d.row_json ->> 'Employee Id'), '')              AS employee_id,
    nullif(btrim(d.row_json ->> 'First Name'), '')               AS first_name,
    nullif(btrim(d.row_json ->> 'Last Name'), '')                AS last_name,
    nullif(btrim(d.row_json ->> 'Job Title'), '')                AS job_title,
    nullif(btrim(d.row_json ->> 'Supervisor''s Employee ID'), '') AS supervisor_employee_id,
    integration.yes_no(d.row_json ->> 'Is Active')            AS is_active,
    nullif(btrim(d.row_json ->> 'Position Code'), '')            AS position_code,
    nullif(btrim(d.row_json ->> 'Position Job Title'), '')       AS position_job_title,
    d.file_id,
    d.remote_modified_utc                                         AS snapshot_utc,
    d.file_id = l.file_id                                       AS is_latest,
    -- Asked of Paylocity, not in the report yet (2026-12-02): these four are NULL
    -- until the roster report carries columns with exactly these headers. Like every
    -- other column they are read by header text, so they fill in with no change here
    -- on the first file that has them. New columns go at the end: CREATE OR REPLACE
    -- VIEW cannot insert one in the middle.
    nullif(btrim(d.row_json ->> 'Department'), '')               AS department,
    integration.try_date(d.row_json ->> 'Hire Date')             AS hire_date,
    integration.try_date(d.row_json ->> 'Termination Date')      AS termination_date,
    nullif(btrim(d.row_json ->> 'Employment Status'), '')        AS employment_status
FROM raw_paylocity.data_row AS d
LEFT JOIN raw_paylocity.latest_file AS l ON l.report_key = d.report_key
WHERE d.report_key = 'employee_information';

-- The current roster: the latest snapshot only.
CREATE OR REPLACE VIEW paylocity.employee_information AS
SELECT employee_id, first_name, last_name, job_title, supervisor_employee_id, is_active,
       position_code, position_job_title, file_id, snapshot_utc,
       department, hire_date, termination_date, employment_status
FROM paylocity.employee_information_snapshot
WHERE is_latest;

-- ── Position families ───────────────────────────────────────────────────────

CREATE OR REPLACE VIEW paylocity.position_family AS
SELECT
    nullif(btrim(d.row_json ->> 'Family Code'), '')            AS family_code,
    nullif(btrim(d.row_json ->> 'Family Name'), '')            AS family_name,
    nullif(btrim(d.row_json ->> 'Position Code'), '')          AS position_code,
    nullif(btrim(d.row_json ->> 'Title'), '')                  AS title,
    integration.try_numeric(d.row_json ->> 'Total Headcount')::integer AS total_headcount,
    d.file_id,
    d.remote_modified_utc                                       AS snapshot_utc
FROM raw_paylocity.data_row AS d
JOIN raw_paylocity.latest_file AS l USING (file_id)
WHERE d.report_key = 'position_families';

-- Every Position_Families file ever loaded, so the employee dimension can use the
-- families as they stood when each roster was taken (dimension.load_employee).
-- position_family above stays the latest file only.
CREATE OR REPLACE VIEW paylocity.position_family_snapshot AS
SELECT
    nullif(btrim(d.row_json ->> 'Family Code'), '')            AS family_code,
    nullif(btrim(d.row_json ->> 'Family Name'), '')            AS family_name,
    nullif(btrim(d.row_json ->> 'Position Code'), '')          AS position_code,
    nullif(btrim(d.row_json ->> 'Title'), '')                  AS title,
    d.file_id,
    d.remote_modified_utc                                       AS snapshot_utc
FROM raw_paylocity.data_row AS d
WHERE d.report_key = 'position_families';

-- Our position family overrides were a hand-maintained file on the share
-- (Position_Families_Overrides.xlsx), staged by a view here. Since 2026-10-28
-- they are a table in the reports app, set on its Data Management page, so the
-- view is gone. Its raw rows stay in raw_paylocity like any old file's.
DROP VIEW IF EXISTS paylocity.position_family_override;

-- ── Temp and contractor punches ─────────────────────────────────────────────

-- Paylocity's PunchDetail report for the TEMPS group ("Temp Punches.xls"): four
-- preamble rows, then the header on sheet row 5. Temps are not in the Job Hours
-- report, which is why this exists. The loader keys each row by the sheet's own header
-- text, so a header Paylocity changes is a missing key here, not a shifted column;
-- checks/temp_punches.sql flags that. Two headers carry a double space in the file
-- ('Regular Duration  (Hours)', 'Punch Out Time  (Rounded)'); they are matched as written.
--
-- The header row is set here, before the first file lands or as a one-off re-assertion.
-- Changing it for files already loaded needs them reloaded: see the README.
INSERT INTO integration.source_report (source, report_key, header_row, notes)
VALUES ('paylocity', 'temp_punches', 5, 'PunchDetail, group TEMPS: header on sheet row 5')
ON CONFLICT (source, report_key) DO UPDATE SET header_row = EXCLUDED.header_row, notes = EXCLUDED.notes;

-- Every row of the latest file, typed, as delivered. Source-faithful: no year gate, no
-- dropping of lunch rows or open punches, so the Data Management checks can list them.
-- The report has no Employee Id column today. If Paylocity adds one, it arrives here
-- under either spelling with no change; until then employee_id is NULL and the reports
-- app matches the name to its own roster.
CREATE OR REPLACE VIEW paylocity.temp_punch AS
WITH row_ AS (
    SELECT d.row_json, d.file_id, d.sheet_row, d.remote_modified_utc
    FROM raw_paylocity.data_row AS d
    JOIN raw_paylocity.latest_file AS l USING (file_id)
    WHERE d.report_key = 'temp_punches'
),
typed AS (
    SELECT
        r.file_id, r.sheet_row, r.remote_modified_utc,
        nullif(btrim(r.row_json ->> 'Last Name'), '')                  AS last_name,
        nullif(btrim(r.row_json ->> 'Preferred / First Name'), '')     AS first_name,
        coalesce(nullif(btrim(r.row_json ->> 'Employee Id'), ''),
                 nullif(btrim(r.row_json ->> 'Employee ID'), ''))      AS employee_id,
        integration.try_date(r.row_json ->> 'Work Date')            AS work_date,
        integration.try_time(r.row_json ->> 'Punch In Time')        AS punch_in,
        integration.try_time(r.row_json ->> 'Punch Out Time')       AS punch_out,
        integration.try_numeric(r.row_json ->> 'Regular Duration  (Hours)') AS regular_hours,
        integration.try_numeric(r.row_json ->> 'OT1 Duration (Hours)')      AS overtime_hours,
        nullif(btrim(r.row_json ->> 'Jobs'), '')                       AS job_code,
        nullif(btrim(r.row_json ->> 'Jobs Name'), '')                  AS job_name,
        nullif(btrim(r.row_json ->> 'MachineSec'), '')                 AS section_code,
        nullif(btrim(r.row_json ->> 'Function'), '')                   AS function_code
    FROM row_ AS r
)
SELECT
    t.employee_id,
    t.last_name,
    t.first_name,
    nullif(btrim(coalesce(t.first_name, '') || ' ' || coalesce(t.last_name, '')), '') AS employee_name,
    t.work_date,
    t.punch_in,
    t.punch_out,
    (t.punch_in IS NOT NULL AND t.punch_out IS NULL)                  AS is_open,
    t.regular_hours,
    t.overtime_hours,
    -- A punch's hours are its regular plus overtime duration. Paylocity reports 0 for
    -- a lunch gap and for a punch with no Out. No regular duration at all means the column
    -- was not read (a renamed header), which is "unknown", not "0 hours worked": NULL, so
    -- checks/temp_punches.sql counts it instead of the hours quietly reading as nothing.
    CASE WHEN t.regular_hours IS NULL THEN NULL
         ELSE t.regular_hours + coalesce(t.overtime_hours, 0) END AS hours,
    t.job_code,
    integration.job_number(t.job_code)                              AS job_number,
    t.job_name,
    t.section_code,
    integration.code_number(t.section_code)                         AS section_number,
    t.function_code,
    integration.code_number(t.function_code)                        AS function_number,
    t.file_id,
    t.sheet_row,
    t.remote_modified_utc                                               AS snapshot_utc
FROM typed AS t;

-- ── Job hours ───────────────────────────────────────────────────────────────

-- Which file is authoritative for which years of punches. The files overlap
-- (Job_Hours_2025 runs into the first days of 2026, the same punches
-- Current_Job_Hours carries), and a punch has no ID to de-duplicate on, so each
-- year has exactly one owning file. Same rule as the reports app's
-- paylocity-sources.ts. Next year's archive file is one new row here.
CREATE TABLE IF NOT EXISTS paylocity.job_hours_source (
    report_key text    PRIMARY KEY,
    from_year  integer,           -- NULL = open-ended into the past
    to_year    integer,           -- NULL = open-ended into the future
    notes     text,
    CHECK (from_year IS NULL OR to_year IS NULL OR from_year <= to_year)
);

-- How a report lays its punches out. 'job_hours' is the Job Hours report (one row per
-- employee, day, job and code, with Total Hours Worked). 'punch_detail' is Paylocity's
-- PunchDetail report: one row per clock-in/clock-out, durations instead of a total, and
-- names instead of an Employee Id (see paylocity.temp_punch).
ALTER TABLE paylocity.job_hours_source ADD COLUMN IF NOT EXISTS layout text NOT NULL DEFAULT 'job_hours'
    CHECK (layout IN ('job_hours', 'punch_detail'));

INSERT INTO paylocity.job_hours_source (report_key, from_year, to_year, layout, notes) VALUES
    ('current_job_hours', 2026, NULL, 'job_hours',    'Live file, replaced daily; owns the current year onward'),
    ('job_hours_2025',    2025, 2025, 'job_hours',    'Closed 2025 archive; its January 2026 rows duplicate current_job_hours and are dropped'),
    ('temp_punches',      2026, NULL, 'punch_detail', 'Temp and contractor punches (PunchDetail, group TEMPS). Additive: Paylocity''s Job Hours report does not carry these people')
ON CONFLICT (report_key) DO NOTHING;

-- Every punch from the latest version of each owning file, within its years.
-- Hours Through 20250131 is not here: it's lifetime totals by job and section,
-- with no dates or employees, so it isn't punch data.
--
-- Two layouts, one shape. The Job Hours files come first; the temp punches
-- (paylocity.temp_punch) are projected onto the same columns below, minus the
-- zero-hour rows (lunch gaps, open punches), which add nothing to a total and are
-- still visible in TempPunch itself. employee_name is NULL for the Job Hours files,
-- which carry an Employee Id instead.
CREATE OR REPLACE VIEW paylocity.job_hours AS
WITH punch AS (
    SELECT d.report_key, d.file_id, d.remote_modified_utc, d.sheet_row, d.row_json,
           integration.try_date(d.row_json ->> 'Work Date') AS work_date,
           s.from_year, s.to_year
    FROM raw_paylocity.data_row AS d
    JOIN raw_paylocity.latest_file AS l USING (file_id)
    JOIN paylocity.job_hours_source AS s ON s.report_key = d.report_key AND s.layout = 'job_hours'
)
SELECT
    nullif(btrim(p.row_json ->> 'Employee Id'), '')            AS employee_id,
    p.work_date,
    nullif(btrim(p.row_json ->> 'Jobs'), '')                   AS job_code,
    integration.job_number(p.row_json ->> 'Jobs')           AS job_number,
    nullif(btrim(p.row_json ->> 'Jobs Name'), '')              AS job_name,
    nullif(btrim(p.row_json ->> 'MachineSec'), '')             AS section_code,
    integration.code_number(p.row_json ->> 'MachineSec')    AS section_number,
    nullif(btrim(p.row_json ->> 'Function'), '')               AS function_code,
    integration.code_number(p.row_json ->> 'Function')      AS function_number,
    integration.try_numeric(p.row_json ->> 'Total Hours Worked') AS hours,
    nullif(btrim(p.row_json ->> 'Travel'), '')                 AS travel,
    p.report_key                                               AS source_report,
    p.file_id,
    p.sheet_row,
    p.remote_modified_utc                                       AS snapshot_utc,
    NULL::text                                                  AS employee_name
FROM punch AS p
WHERE extract(year FROM p.work_date) >= coalesce(p.from_year, -1)
  AND extract(year FROM p.work_date) <= coalesce(p.to_year, 9999)
UNION ALL
SELECT
    t.employee_id, t.work_date, t.job_code, t.job_number, t.job_name,
    t.section_code, t.section_number, t.function_code, t.function_number,
    t.hours,
    NULL::text                                                  AS travel,
    'temp_punches'                                              AS source_report,
    t.file_id, t.sheet_row, t.snapshot_utc, t.employee_name
FROM paylocity.temp_punch AS t
JOIN paylocity.job_hours_source AS s ON s.report_key = 'temp_punches' AND s.layout = 'punch_detail'
WHERE t.hours IS NOT NULL AND t.hours <> 0
  AND extract(year FROM t.work_date) >= coalesce(s.from_year, -1)
  AND extract(year FROM t.work_date) <= coalesce(s.to_year, 9999);

-- ── Paid expenses ───────────────────────────────────────────────────────────

-- Each daily file is a rolling window (about ten weeks of paid dates), so the
-- full history is every file combined, with the overlap between consecutive
-- files removed. Expense lines have no ID, so a line is identified by its full
-- content plus how many times that identical line appears within one file: two
-- genuinely identical lines in one file are kept as two, while the same line
-- repeated across daily files counts once.
CREATE OR REPLACE VIEW paylocity.paid_expense AS
WITH line AS (
    SELECT d.file_id, d.remote_modified_utc, d.row_json,
           row_number() OVER (PARTITION BY d.file_id, d.row_json ORDER BY d.sheet_row) AS occurrence
    FROM raw_paylocity.data_row AS d
    WHERE d.report_key = 'paid_expenses_dsb'
),
distinct_line AS (
    SELECT DISTINCT ON (row_json, occurrence)
           row_json, occurrence, file_id, remote_modified_utc,
           min(remote_modified_utc) OVER (PARTITION BY row_json, occurrence) AS first_seen_utc
    FROM line
    ORDER BY row_json, occurrence, remote_modified_utc DESC, file_id DESC
)
SELECT
    integration.try_timestamp(l.row_json ->> 'Date Submitted')  AS submitted_at,
    integration.try_timestamp(l.row_json ->> 'Date Approved')   AS approved_at,
    integration.try_date(l.row_json ->> 'Date Paid')            AS paid_date,
    nullif(btrim(l.row_json ->> 'Expense Report Status'), '')      AS status,
    nullif(btrim(l.row_json ->> 'Employee Id'), '')                AS employee_id,
    nullif(btrim(l.row_json ->> 'Preferred/First Name'), '')       AS first_name,
    nullif(btrim(l.row_json ->> 'Last Name'), '')                  AS last_name,
    nullif(btrim(l.row_json ->> 'Expense Report Job Code'), '')    AS job_code,
    integration.job_number(l.row_json ->> 'Expense Report Job Code') AS job_number,
    nullif(btrim(l.row_json ->> 'Section # Code'), '')             AS section_code,
    integration.code_number(l.row_json ->> 'Section # Code')    AS section_number,
    nullif(btrim(l.row_json ->> 'Function Code'), '')              AS function_code,
    integration.code_number(l.row_json ->> 'Function Code')     AS function_number,
    nullif(btrim(l.row_json ->> 'Expense Report Name'), '')        AS expense_report_name,
    nullif(btrim(l.row_json ->> 'Expense Title'), '')              AS expense_title,
    integration.try_numeric(l.row_json ->> 'Expense Amount')    AS amount,
    integration.try_date(l.row_json ->> 'Transaction Date')     AS transaction_date,
    nullif(btrim(l.row_json ->> 'Expense Comment(s)'), '')         AS comment,
    l.file_id                                                      AS last_seen_file_id,
    l.first_seen_utc,
    l.remote_modified_utc                                           AS last_seen_utc
FROM distinct_line AS l;

-- ── Hiring ──────────────────────────────────────────────────────────────────

-- Open positions in Paylocity Recruiting, from the latest file.
CREATE OR REPLACE VIEW paylocity.hiring_position AS
SELECT
    nullif(btrim(d.row_json ->> 'Job ID'), '')                     AS hiring_job_id,
    nullif(btrim(d.row_json ->> 'Job Title'), '')                  AS job_title,
    nullif(btrim(d.row_json ->> 'Hiring Department'), '')          AS hiring_department,
    nullif(btrim(d.row_json ->> 'Hiring Managers'), '')            AS hiring_managers,
    nullif(btrim(d.row_json ->> 'Team Members'), '')               AS team_members,
    nullif(btrim(d.row_json ->> 'Job Status'), '')                 AS job_status,
    nullif(nullif(btrim(d.row_json ->> 'Job Sub Status'), ''), 'None') AS job_sub_status,
    integration.try_timestamp(d.row_json ->> 'Job Published Date') AS published_at,
    d.file_id,
    d.remote_modified_utc                                           AS snapshot_utc
FROM raw_paylocity.data_row AS d
JOIN raw_paylocity.latest_file AS l USING (file_id)
WHERE d.report_key = 'hiring_report_auto_export';

-- ── Migration snapshot: hours before Paylocity ──────────────────────────────

-- Hours Through 20250131.xlsx: lifetime hours per job and section-function,
-- through 2025-01-31, from before the Paylocity punch feed. A crosstab, one row
-- per job and one column per code, so it's unpivoted here into one row per job
-- and code. Only the "All Job Data" sheet is read: its old sheet is a subset of
-- it (all 348 values identical, checked 2026-10-04), and reading both would count
-- 58,341 h twice. The codes ("10-211") are in the sheet's second header row, which
-- the loader stores as the first data row (SheetRow 2). Zero cells are dropped:
-- in this crosstab a zero means no hours booked, not a missing value.
CREATE OR REPLACE VIEW paylocity.job_hours_snapshot AS
WITH snapshot_file AS (
    SELECT file_id, remote_modified_utc
    FROM raw_paylocity.latest_file
    WHERE report_key = 'hours_through_20250131'
),
code AS (
    SELECT c.key AS column_name, btrim(c.value #>> '{}') AS code
    FROM raw_paylocity.file_row AS r
    JOIN snapshot_file AS f USING (file_id)
    CROSS JOIN LATERAL jsonb_each(r.row_json) AS c
    WHERE r.sheet_name = 'All Job Data' AND r.sheet_row = 2
),
cell AS (
    SELECT r.file_id, r.sheet_row, f.remote_modified_utc,
           nullif(btrim(r.row_json ->> 'Job#'), '')        AS job_code,
           nullif(btrim(r.row_json ->> 'Description'), '') AS job_name,
           c.key AS column_name, c.value #>> '{}' AS value
    FROM raw_paylocity.file_row AS r
    JOIN snapshot_file AS f USING (file_id)
    CROSS JOIN LATERAL jsonb_each(r.row_json) AS c
    WHERE r.sheet_name = 'All Job Data' AND r.sheet_row >= 3 AND r.row_kind = 'data'
)
SELECT
    cell.job_code,
    integration.job_number(cell.job_code)                    AS job_number,
    cell.job_name,
    code.code                                                  AS section_function_code,
    split_part(code.code, '-', 1)                              AS section_code,
    integration.code_number(split_part(code.code, '-', 1))  AS section_number,
    split_part(code.code, '-', 2)                              AS function_code,
    integration.code_number(split_part(code.code, '-', 2))  AS function_number,
    integration.try_numeric(cell.value)                     AS hours,
    date '2025-01-31'                                            AS through_date,
    cell.file_id,
    cell.sheet_row,
    cell.remote_modified_utc                                     AS snapshot_utc
FROM cell
JOIN code ON code.column_name = cell.column_name
WHERE code.code ~ '^[0-9]+-[0-9]+$'
  AND cell.job_code IS NOT NULL
  AND coalesce(integration.try_numeric(cell.value), 0) <> 0;
