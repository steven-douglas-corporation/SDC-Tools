-- DataWarehouse (PostgreSQL): is every load that should have run, run?
--
-- Run after 06_people.sql, as the database owner: signed in as yourself, start the
-- session with SET ROLE dw_loader; (see README "To apply"). Safe to re-run: tables
-- and columns are only added when missing, seed rows only inserted when missing,
-- and the view is CREATE OR REPLACE. reports_app can read everything here through
-- the default privileges in 05_access.sql.
--
--   psql "host=localhost port=5432 dbname=DataWarehouse user=dw_loader" -v ON_ERROR_STOP=1 -f 07_monitoring.sql
--
-- Why (2026-11-13): the daily Paylocity load stopped for three business days
-- (11/10-11/12) and nothing said so. The task stored Jon's Windows password; he
-- changed it on 11/9, so Task Scheduler could no longer start it. A task that
-- never starts writes no "failed" row anywhere: integration.batch simply had
-- no row for those days, the reports app kept showing hours through 11/6, and
-- people noticed before any system did, for the fourth or fifth time.
--
-- So the question this file answers is not "did a run fail?" but "is a run
-- MISSING?". That needs to know which jobs are expected and when, which is what
-- expected_job records. Adding a job to the monitoring is one row there.

-- ── Which jobs are expected, and by when ──────────────────────────────────────
--
-- job_name is the tag each job already writes into integration.batch.job_name
-- (paylocity_ingest.py: JOB_NAME). due_by is the local (Eastern) time by which a
-- successful run must have finished on every business day: the scheduled start
-- plus enough slack for a slow run, not the start time itself.
--
-- paylocity_ingest: Paylocity drops current_job_hours on the SFTP at 06:01 Eastern
-- (temp_punches at 05:05). Since 11/16 the task runs every hour at :30, so the 06:30
-- run takes that morning's file and 07:30 is a retry; due by 08:00 so the retry has
-- finished before anything alerts. A load must run AFTER 06:01: before it, it takes
-- the previous day's file and the hours are a day staler than they need to be, which
-- is what happened 11/1-11/16 when daylight saving moved the then once-a-day task
-- from 06:30 to 05:30 (see README, "The schedule").
-- The row is upserted, so this file stays the source of truth for it.
CREATE TABLE IF NOT EXISTS integration.expected_job (
    job_name     text    PRIMARY KEY,
    description text    NOT NULL,
    due_by       time    NOT NULL,
    enabled     boolean NOT NULL DEFAULT true,
    notes       text
);

INSERT INTO integration.expected_job (job_name, description, due_by, notes)
VALUES ('paylocity_ingest',
        'Paylocity load into the warehouse',
        '08:00',
        'Task Scheduler \DataWarehouse\Paylocity ingest on SERVER-APP1, every hour at :30, '
        'runs as SERVER-APP1\svc-datawarehouse. '
        'Output: D:\DataWarehouse\logs\paylocity_ingest.log.')
ON CONFLICT (job_name) DO UPDATE
   SET description = EXCLUDED.description,
       due_by       = EXCLUDED.due_by,
       notes       = EXCLUDED.notes;

-- ── Business days ─────────────────────────────────────────────────────────────
--
-- is_weekday alone would expect data for Thanksgiving and then report the day
-- after as stale (nobody punched on the holiday, so the hours legitimately stop
-- the day before). Mark company holidays here:
--
--   UPDATE dimension.date SET is_holiday = true, holiday_name = 'Thanksgiving'
--   WHERE date IN ('2026-11-26');
ALTER TABLE dimension.date ADD COLUMN IF NOT EXISTS is_holiday   boolean NOT NULL DEFAULT false;
ALTER TABLE dimension.date ADD COLUMN IF NOT EXISTS holiday_name text;

-- SDC paid holidays, from HR's "2026 Holidays" sheet. Add each new year's here.
UPDATE dimension.date AS d
   SET is_holiday = true, holiday_name = h.name
  FROM (VALUES
        (date '2026-01-01', 'New Year''s Day'),
        (date '2026-04-03', 'Easter (observed)'),
        (date '2026-05-25', 'Memorial Day'),
        (date '2026-07-03', 'Independence Weekend'),
        (date '2026-07-06', 'Independence Weekend'),
        (date '2026-09-07', 'Labor Day'),
        (date '2026-11-26', 'Thanksgiving Weekend'),
        (date '2026-11-27', 'Thanksgiving Weekend'),
        (date '2026-12-24', 'Christmas Holidays'),
        (date '2026-12-25', 'Christmas Holidays')) AS h (day, name)
 WHERE d.date = h.day;

-- ── One row per expected job: is it current? ─────────────────────────────────
--
--   due_since            the latest business-day deadline that has already passed
--                         (e.g. Monday 10:00 -> Monday 06:30; Saturday -> Friday 06:30)
--   expected_data_through the business day before due_since: a daily load that ran
--                         Monday morning carries data through Friday
--   is_overdue           no successful run on due_since's day before its deadline
--                         passed, i.e. none since that day's midnight. Not "since the
--                         deadline": the run is MEANT to finish before it, and the
--                         first version of this view, which asked for a success after
--                         the deadline, alerted on Monday 11/16 for a load that had
--                         succeeded an hour earlier. This is the case that went
--                         unnoticed for three days, because a run that never started
--                         leaves no row behind
--   last_run_*            the newest run whatever its outcome, so a failure shows its
--                         own error message
--
-- Clock: Eastern, explicitly, so the answer does not depend on the session or
-- server time zone.
CREATE OR REPLACE VIEW integration.job_health AS
WITH clock AS (
    SELECT (now() AT TIME ZONE 'America/New_York') AS local_now
),
jobs AS (
    SELECT j.*,
           c.local_now,
           (SELECT d.date + j.due_by
              FROM dimension.date d
             WHERE d.is_weekday AND NOT d.is_holiday
               AND d.date > c.local_now::date - 31
               AND d.date + j.due_by <= c.local_now
             ORDER BY d.date DESC
             LIMIT 1) AS due_since_local
      FROM integration.expected_job j
     CROSS JOIN clock c
     WHERE j.enabled
)
SELECT j.job_name,
       j.description,
       j.due_by,
       j.due_since_local AT TIME ZONE 'America/New_York'                AS due_since,
       (SELECT max(d.date)
          FROM dimension.date d
         WHERE d.is_weekday AND NOT d.is_holiday
           AND d.date < j.due_since_local::date
           AND d.date > j.due_since_local::date - 31)                  AS expected_data_through,
       last_run.started_at                                              AS last_run_at,
       last_run.status                                                 AS last_run_status,
       last_run.error_message                                           AS last_run_error,
       last_ok.finished_at                                              AS last_succeeded_at,
       (j.due_since_local IS NOT NULL
        AND (last_ok.finished_at IS NULL
             OR last_ok.finished_at < date_trunc('day', j.due_since_local) AT TIME ZONE 'America/New_York'))
                                                                         AS is_overdue,
       EXISTS (SELECT 1 FROM dimension.date d
                WHERE d.date = j.local_now::date
                  AND d.is_weekday AND NOT d.is_holiday)               AS today_is_business_day
  FROM jobs j
  LEFT JOIN LATERAL (
        SELECT b.started_at, b.status, b.error_message
          FROM integration.batch b
         WHERE b.job_name = j.job_name
         ORDER BY b.batch_id DESC
         LIMIT 1) last_run ON true
  LEFT JOIN LATERAL (
        SELECT max(b.finished_at) AS finished_at
          FROM integration.batch b
         WHERE b.job_name = j.job_name AND b.status = 'succeeded') last_ok ON true;

COMMENT ON VIEW integration.job_health IS
    'One row per enabled ExpectedJob: last run, last success, the latest business-day deadline '
    'and whether it was missed. Read hourly by the reports app (warehouse_load source).';
