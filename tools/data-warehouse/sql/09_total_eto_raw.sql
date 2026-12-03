-- DataWarehouse (PostgreSQL): the raw layer for Total ETO.
--
-- Run after 08_catalog.sql, as the database owner (signed in as yourself:
-- SET ROLE dw_loader;). Safe to re-run: everything is created only when missing.
--
-- raw_total_eto holds a copy of Total ETO's tables as they are in its SQL Server
-- database (SDC): one warehouse table per source table, same rows, same columns.
-- total_eto/total_eto_copy.py creates and refills those tables on every run; this
-- script only makes the schema, the record of what was copied and the health-check row.
--
-- Names follow ADR 0006: tblPurchaseOrderDetails.ProjectID becomes
-- raw_total_eto.tbl_purchase_order_details.project_id.
-- integration.copied_table holds the source name beside each warehouse name.
--
-- Access: the schema belongs to dw_loader and is NOT granted to reports_app by
-- 05_access.sql. It holds costing, vendor pricing and employee records, so apps
-- read the staging views and model tables built on top of it, not the raw copy.

CREATE SCHEMA IF NOT EXISTS raw_total_eto;

-- One row per source table the copy job knows about: what it is called here,
-- which columns came across (and which were left out), and how the last copy went.
CREATE TABLE IF NOT EXISTS integration.copied_table (
    source          text        NOT NULL,            -- 'total_eto'
    source_table    text        NOT NULL,            -- as in the source: 'tblPurchaseOrderDetails'
    table_name      text        NOT NULL,            -- here, with its schema: 'raw_total_eto.tbl_purchase_order_details'
    columns         jsonb       NOT NULL,            -- [{"source": "ProjectID", "name": "project_id", "source_type": "int", "type": "integer"}, ...]
    skipped_columns jsonb       NOT NULL DEFAULT '[]',  -- [{"source": "Password", "reason": "..."}]
    row_count       bigint,
    batch_id        bigint      REFERENCES integration.batch (batch_id),
    copied_at       timestamptz,                     -- last successful copy
    error_message   text,                            -- last attempt, when it failed; the table keeps its previous rows
    PRIMARY KEY (source, source_table)
);

-- Watched by integration.job_health like the Paylocity load: it runs in the same hourly
-- task (run_hourly.py), so a business day with no successful copy by 08:00 is overdue.
INSERT INTO integration.expected_job (job_name, description, due_by, notes)
VALUES ('total_eto_copy',
        'Total ETO copy into the warehouse''s raw layer',
        '08:00',
        'First step of run_hourly.py: Task Scheduler \DataWarehouse\Hourly load on SERVER-APP1, '
        'every hour at :30, runs as SERVER-APP1\svc-datawarehouse. '
        'Output: D:\DataWarehouse\logs\total_eto_copy.log.')
ON CONFLICT (job_name) DO UPDATE
   SET description = EXCLUDED.description,
       due_by      = EXCLUDED.due_by,
       notes       = EXCLUDED.notes;
