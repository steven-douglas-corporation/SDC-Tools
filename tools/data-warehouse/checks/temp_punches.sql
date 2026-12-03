-- Checks for the temp punches feed ("Temp Punches.xls", report key temp_punches).
-- Read-only. In pgAdmin, run one statement at a time: select it, press F5.
--
-- The "expect" figures are a BASELINE for the file as of 2026-10-22 04:04 (FileId 428).
-- The file grows every day, so later numbers will be higher; what must not change is the
-- relationship between the numbers (fact = staging, no unparsed rows, no missing keys).

-- 1. The latest file, and how old it is. Alert when it is more than about 2 days old:
--    the load keeps serving the last file it loaded if the report stops arriving.
SELECT l.file_id, l.remote_path, l.remote_modified_utc, l.rows_loaded,
       (now() AT TIME ZONE 'utc') - l.remote_modified_utc AS age
FROM raw_paylocity.latest_file AS l
WHERE l.report_key = 'temp_punches';

-- 2. Header drift: keys the staging view reads that the latest file no longer has.
--    Expect NO rows. A row here means Paylocity renamed or dropped a column, and the
--    matching value is silently NULL in paylocity.temp_punch until the view is updated.
--    Note the double spaces in two of the names: they are in the file.
WITH expected (key) AS (
    VALUES ('Last Name'), ('Preferred / First Name'), ('Work Date'), ('Punch In Time'), ('Punch Out Time'),
           ('Regular Duration  (Hours)'), ('OT1 Duration (Hours)'), ('Jobs'), ('Jobs Name'), ('MachineSec'), ('Function')
),
seen AS (
    SELECT DISTINCT k.key
    FROM raw_paylocity.data_row AS d
    JOIN raw_paylocity.latest_file AS l USING (file_id)
    CROSS JOIN LATERAL jsonb_object_keys(d.row_json) AS k (key)
    WHERE d.report_key = 'temp_punches'
)
SELECT e.key AS missing_key FROM expected AS e LEFT JOIN seen AS s USING (key) WHERE s.key IS NULL;

-- 3. Columns in the file that nothing reads yet. Informational. When HR adds the Employee
--    Id column it shows up here as 'Employee Id' / 'Employee ID' (the view already reads both).
WITH known (key) AS (
    VALUES ('Last Name'), ('Preferred / First Name'), ('Work Date'), ('Punch In Time'), ('Punch Out Time'),
           ('Punch In Time (Rounded)'), ('Punch Out Time  (Rounded)'), ('Regular Duration  (Hours)'),
           ('OT1 Duration (Hours)'), ('Jobs'), ('Jobs Name'), ('Function'), ('Function Name'),
           ('MachineSec'), ('MachineSec Name')
)
SELECT DISTINCT k.key AS unread_key
FROM raw_paylocity.data_row AS d
JOIN raw_paylocity.latest_file AS l USING (file_id)
CROSS JOIN LATERAL jsonb_object_keys(d.row_json) AS k (key)
WHERE d.report_key = 'temp_punches' AND k.key NOT IN (SELECT key FROM known);

-- 4. Values the view could not read. Expect zeros in every column.
SELECT count(*)                                                AS rows,
       count(*) FILTER (WHERE work_date IS NULL)              AS no_date,
       count(*) FILTER (WHERE punch_in IS NULL)               AS no_punch_in,
       count(*) FILTER (WHERE hours IS NULL)                 AS no_hours,
       count(*) FILTER (WHERE employee_name IS NULL)          AS no_name
FROM paylocity.temp_punch;

-- 5. Staging and the fact agree. Expect equal pairs. (Baseline 2026-10-22: 679 rows, 2869.67 h.)
SELECT (SELECT count(*) FROM fact.job_hours WHERE source_report = 'temp_punches')               AS fact_rows,
       (SELECT count(*) FROM paylocity.temp_punch WHERE hours <> 0 AND work_date IS NOT NULL) AS staging_rows,
       (SELECT round(sum(hours), 2) FROM fact.job_hours WHERE source_report = 'temp_punches') AS fact_hours,
       (SELECT round(sum(hours), 2) FROM paylocity.temp_punch WHERE hours <> 0 AND work_date IS NOT NULL) AS staging_hours;

-- 6. Hours by month: what has a job and a phase, and what does not.
--    Baseline 2026-10-22: 06 40.00 | 07 444.32 | 08 584.89 | 09 880.59 + 57.85 | 10 685.92 + 176.10.
--    The "missing" column is the list HR fixes in Paylocity.
SELECT to_char(work_date, 'YYYY-MM') AS month,
       round(coalesce(sum(hours) FILTER (WHERE job_code IS NOT NULL AND section_code IS NOT NULL AND function_code IS NOT NULL), 0), 2) AS resolvable,
       round(coalesce(sum(hours) FILTER (WHERE job_code IS NULL OR section_code IS NULL OR function_code IS NULL), 0), 2)                AS missing_job_or_phase
FROM paylocity.temp_punch
GROUP BY 1 ORDER BY 1;

-- 7. Hours by person. Baseline 2026-10-22: 8 people, 2869.67 h in total.
SELECT employee_name, employee_id, round(sum(hours), 2) AS hours, min(work_date) AS first, max(work_date) AS last
FROM paylocity.temp_punch
GROUP BY 1, 2 ORDER BY 1;

-- 8. Punches with no Out (still open, or a missed punch). They carry 0 hours until Paylocity
--    closes them. Baseline 2026-10-22: 8.
SELECT employee_name, work_date, punch_in, job_code, function_code, sheet_row
FROM paylocity.temp_punch WHERE is_open ORDER BY work_date, employee_name;

-- 9. Rows with hours but no job, section or function: what the reports app lists under
--    Undefined Hours and on the Data Management tab. Person, day, times, what is missing.
SELECT employee_name, work_date, punch_in, punch_out, hours,
       CASE WHEN job_code IS NULL THEN 'no job' END AS no_job,
       CASE WHEN section_code IS NULL THEN 'no phase' END AS no_phase,
       CASE WHEN function_code IS NULL THEN 'no function' END AS no_function,
       sheet_row
FROM paylocity.temp_punch
WHERE hours <> 0 AND (job_code IS NULL OR section_code IS NULL OR function_code IS NULL)
ORDER BY employee_name, work_date, punch_in;

-- 10. Double-count watch. Someone in both the temp report and a Job Hours report on the same
--     day, matched by Employee Id. Expect NO rows. This can only find anything once the temp
--     report carries an Employee Id: until then employee_id is NULL and nothing matches.
SELECT t.employee_id, t.work_date, sum(t.hours) AS temp_hours, sum(o.hours) AS job_hours_hours
FROM fact.job_hours AS t
JOIN fact.job_hours AS o
  ON o.employee_id = t.employee_id AND o.work_date = t.work_date AND o.source_report <> 'temp_punches'
WHERE t.source_report = 'temp_punches' AND t.employee_id IS NOT NULL
GROUP BY 1, 2 ORDER BY 2, 1;
