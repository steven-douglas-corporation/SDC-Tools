-- DataWarehouse (PostgreSQL): load tracking (integration) and the Paylocity raw layer
-- (raw_paylocity).
--
-- Run against the "DataWarehouse" database as its owner (dw_loader). Safe to
-- re-run: every object uses IF NOT EXISTS or CREATE OR REPLACE, and nothing is
-- dropped or deleted.
--
--   psql "host=localhost port=5432 dbname=DataWarehouse user=dw_loader" -v ON_ERROR_STOP=1 -f 01_schema.sql
--
-- Naming: schemas, tables, columns, functions, indexes and constraints are
-- lowercase with underscores (ADR 0006), never double-quoted
-- (integration.source_file.file_id). Only the database's own name keeps its
-- capitals ("DataWarehouse"): every connection string uses it. A database
-- built before the rename is converted once with rename_to_snake_case.sql.

CREATE SCHEMA IF NOT EXISTS integration;
CREATE SCHEMA IF NOT EXISTS raw_paylocity;

-- One row per run of a load job.
CREATE TABLE IF NOT EXISTS integration.batch (
    batch_id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    job_name      text        NOT NULL,
    started_at    timestamptz NOT NULL DEFAULT now(),
    finished_at   timestamptz,
    status       text        NOT NULL DEFAULT 'running'
                               CHECK (status IN ('running', 'succeeded', 'failed')),
    counts       jsonb,
    error_message text,
    run_by        text        NOT NULL DEFAULT current_user,
    host         text        NOT NULL DEFAULT coalesce(inet_client_addr()::text, 'local')
);

-- One row per report (a file name with its version stamp removed). New reports
-- are added the first time a file for them arrives.
CREATE TABLE IF NOT EXISTS integration.source_report (
    source      text        NOT NULL,
    report_key   text        NOT NULL,
    load_enabled boolean     NOT NULL DEFAULT true,
    header_row   integer     NOT NULL DEFAULT 1 CHECK (header_row >= 1),
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    notes       text,
    PRIMARY KEY (source, report_key)
);

-- One row per file version copied from a source, followed through
-- downloaded -> remote delete -> loaded -> archived -> purged.
CREATE TABLE IF NOT EXISTS integration.source_file (
    file_id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id           bigint      NOT NULL REFERENCES integration.batch (batch_id),
    source            text        NOT NULL,
    report_key         text        NOT NULL,
    remote_path        text        NOT NULL,
    remote_size        bigint      NOT NULL,
    remote_modified_utc timestamp   NOT NULL,          -- naive UTC, as the server reports it
    sha256            char(64)    NOT NULL,
    local_path         text        NOT NULL,          -- incoming, then archive
    status            text        NOT NULL
                        CHECK (status IN ('downloaded', 'loaded', 'duplicate', 'skipped', 'failed')),
    duplicate_of_file_id bigint      REFERENCES integration.source_file (file_id),
    rows_loaded        integer,
    error_message      text,
    downloaded_at      timestamptz NOT NULL DEFAULT now(),
    remote_deleted_at   timestamptz,
    loaded_at          timestamptz,
    archived_at        timestamptz,
    purged_at          timestamptz,
    FOREIGN KEY (source, report_key) REFERENCES integration.source_report (source, report_key)
);

CREATE INDEX IF NOT EXISTS ix_source_file_version
    ON integration.source_file (source, remote_path, remote_size, remote_modified_utc);
CREATE INDEX IF NOT EXISTS ix_source_file_sha256 ON integration.source_file (source, sha256);
CREATE INDEX IF NOT EXISTS ix_source_file_status
    ON integration.source_file (source, status, report_key, remote_modified_utc);

-- Every non-blank row of every sheet of every loaded Paylocity file. Rows above
-- the header are 'preamble' and the header itself is 'header' (JSON arrays, as
-- in the sheet); rows below are 'data' (JSON objects keyed by the sheet's own
-- header text, blank cells left out).
CREATE TABLE IF NOT EXISTS raw_paylocity.file_row (
    file_id    bigint  NOT NULL REFERENCES integration.source_file (file_id),
    sheet_name text    NOT NULL,
    sheet_row  integer NOT NULL,
    row_kind   text    NOT NULL CHECK (row_kind IN ('preamble', 'header', 'data')),
    row_json   jsonb   NOT NULL,
    PRIMARY KEY (file_id, sheet_name, sheet_row)
);

-- The newest loaded file of each Paylocity report.
CREATE OR REPLACE VIEW raw_paylocity.latest_file AS
SELECT report_key, file_id, remote_path, remote_modified_utc, rows_loaded, loaded_at
FROM (
    SELECT f.report_key, f.file_id, f.remote_path, f.remote_modified_utc, f.rows_loaded, f.loaded_at,
           row_number() OVER (PARTITION BY f.report_key
                              ORDER BY f.remote_modified_utc DESC, f.file_id DESC) AS newest
    FROM integration.source_file AS f
    WHERE f.source = 'paylocity' AND f.status = 'loaded'
) AS ranked
WHERE newest = 1;

-- Data rows joined to the file they came from: the start of typed staging,
-- e.g. row_json ->> 'Employee Id'.
CREATE OR REPLACE VIEW raw_paylocity.data_row AS
SELECT f.report_key, f.file_id, f.remote_path, f.remote_modified_utc,
       r.sheet_name, r.sheet_row, r.row_json
FROM raw_paylocity.file_row AS r
JOIN integration.source_file AS f ON f.file_id = r.file_id
WHERE r.row_kind = 'data';
