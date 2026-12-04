-- DataWarehouse (PostgreSQL): the catalog. The model as designed, held as
-- data, so one place says what every fact and dimension is, built or not.
--
-- Run after 07_monitoring.sql, as the database owner (signed in as yourself:
-- SET ROLE dw_loader;). Safe to re-run: tables are only created when missing
-- and the views are CREATE OR REPLACE. Then run 05_access.sql again (as an
-- admin) so reports_app can read the new schema.
--
-- The design is written in catalog/model.toml and reviewed in pull requests.
-- catalog/load_catalog.py copies it into the two tables here. Nothing else
-- writes them, and the database never changes the design: the views below
-- compare the design with what exists and report the difference.
--
-- This is the first slice of ROADMAP Phase 4. Columns, measures and
-- descriptions mirrored to COMMENT ON come later, in the same schema.

CREATE SCHEMA IF NOT EXISTS catalog;

-- One row per fact or dimension in the design.
CREATE TABLE IF NOT EXISTS catalog.model_table (
    table_name    text PRIMARY KEY,          -- with its schema: 'fact.job_hours'
    kind          text        NOT NULL CHECK (kind IN ('fact', 'dimension')),
    subject_area  text,                      -- facts only: 'cost_and_revenue', 'labor_and_schedule'
    design_status text        NOT NULL CHECK (design_status IN ('roadmap', 'proposed')),
    grain         text,                      -- facts: what one row is
    description   text,                      -- dimensions: what it holds
    source        text,
    sort_order    integer     NOT NULL,      -- the order in model.toml
    loaded_at     timestamptz NOT NULL DEFAULT now()
);

-- The bus matrix: one row per fact and dimension it uses.
CREATE TABLE IF NOT EXISTS catalog.fact_dimension (
    fact_name      text NOT NULL REFERENCES catalog.model_table (table_name) ON DELETE CASCADE,
    dimension_name text NOT NULL REFERENCES catalog.model_table (table_name) ON DELETE CASCADE,
    link           text NOT NULL CHECK (link IN ('key', 'code')),   -- 'code': carries the source code until the dimension is built
    PRIMARY KEY (fact_name, dimension_name)
);

-- The design beside the database: every designed table and whether it exists,
-- plus any table in the model schemas that the design does not mention.
--   status  'built'        designed and exists
--           'planned'      on the roadmap, not built
--           'proposed'     suggested, not built
--           'not_in_design' exists in dimension or fact, missing from model.toml
CREATE OR REPLACE VIEW catalog.model_status AS
WITH live AS (
    SELECT n.nspname || '.' || c.relname AS table_name, n.nspname AS schema_name
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('dimension', 'fact') AND c.relkind IN ('r', 'p', 'v', 'm')
)
SELECT m.table_name, m.kind, m.subject_area,
       CASE WHEN l.table_name IS NOT NULL THEN 'built'
            WHEN m.design_status = 'roadmap' THEN 'planned'
            ELSE 'proposed' END AS status,
       m.design_status, m.grain, m.description, m.source, m.sort_order
FROM catalog.model_table AS m
LEFT JOIN live AS l USING (table_name)
UNION ALL
SELECT l.table_name, l.schema_name, NULL, 'not_in_design', NULL, NULL, NULL, NULL, NULL
FROM live AS l
WHERE NOT EXISTS (SELECT 1 FROM catalog.model_table AS m WHERE m.table_name = l.table_name);

-- The bus matrix beside the database. is_enforced: both tables exist and the
-- fact has a foreign key to the dimension. A 'key' link between two built
-- tables that is not enforced is drift worth looking at.
--
-- is_one_to_one (2026-12-04): the fact holds at most ONE row per row of the
-- dimension, because the key column it points with is unique on its own (the
-- primary key or a whole-table unique index). fact.job_summary to dimension.job
-- is the case today. Every other link is many fact rows to one dimension row.
-- Read from the database, like is_enforced, so it cannot be typed wrong.
CREATE OR REPLACE VIEW catalog.fact_dimension_status AS
SELECT fd.fact_name, fd.dimension_name, fd.link,
       EXISTS (
           SELECT 1
           FROM pg_constraint AS k
           WHERE k.contype = 'f'
             AND k.conrelid  = to_regclass(fd.fact_name)
             AND k.confrelid = to_regclass(fd.dimension_name)
       ) AS is_enforced,
       EXISTS (
           SELECT 1
           FROM pg_constraint AS k
           JOIN pg_index AS i ON i.indrelid = k.conrelid
           WHERE k.contype = 'f'
             AND k.conrelid  = to_regclass(fd.fact_name)
             AND k.confrelid = to_regclass(fd.dimension_name)
             AND array_length(k.conkey, 1) = 1
             AND i.indisunique AND i.indpred IS NULL
             AND i.indnkeyatts = 1 AND i.indkey[0] = k.conkey[1]
       ) AS is_one_to_one
FROM catalog.fact_dimension AS fd;
