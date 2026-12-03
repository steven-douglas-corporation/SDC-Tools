-- DataWarehouse (PostgreSQL): one-time rename of every schema, table, column,
-- index, constraint and sequence from quoted mixed case ("Fact"."JobHours") to
-- lowercase with underscores (fact.job_hours), as ADR 0006 decided.
--
-- Run ONCE against a database built by the scripts as they were before the
-- rename, as the database owner (signed in as yourself: SET ROLE dw_loader;),
-- with the loader's scheduled task disabled. Run it and the scripts that
-- rebuild the views and functions in ONE transaction, so a failure anywhere
-- leaves the database exactly as it was:
--
--   psql "host=localhost port=5432 dbname=DataWarehouse user=dw_loader" -v ON_ERROR_STOP=1 -1 ^
--     -f rename_to_snake_case.sql -f 01_schema.sql -f 02_paylocity_staging.sql ^
--     -f 03_dimensions.sql -f 04_facts.sql -f 07_monitoring.sql
--
-- What it does, in order:
--   1. Drops every view and function in the warehouse schemas. They hold no
--      data, and 02 to 07 create them again under their new names.
--   2. Renames columns, constraints, indexes, sequences, tables and schemas.
--      Names are read from the database itself, so a table or column added by
--      hand is renamed too. Data, grants and default privileges are untouched:
--      Postgres tracks them by object, not by name.
--   3. Fixes the one place a name is stored as data.
--
-- A database that is already renamed has nothing in mixed case, so a second
-- run changes nothing. The database's own name ("DataWarehouse") is not
-- changed: every connection string depends on it.

DO $rename$
DECLARE
    schemas constant text[] := ARRAY['Integration', 'RawPaylocity', 'Paylocity', 'Dimension', 'Fact'];
    item    record;
    renamed int := 0;
BEGIN
    -- "JobHoursId" -> job_hours_id, "IX_JobHours_DateKey" -> ix_job_hours_date_key,
    -- "RemoteModifiedUtc" -> remote_modified_utc, "Sha256" -> sha256.
    CREATE FUNCTION pg_temp.snake(name text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
        SELECT lower(regexp_replace(regexp_replace(name,
                   '([a-z0-9])(?=[A-Z])', '\1_', 'g'),
                   '([A-Z])(?=[A-Z][a-z])', '\1_', 'g'))
    $f$;

    -- 1. Views, then functions. Views first: some call the functions. Views
    --    are built on one another, so dropping one can take others with it:
    --    hence names (not ids) and IF EXISTS.
    FOR item IN
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY (schemas) AND c.relkind = 'v'
    LOOP
        EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', item.schema_name, item.view_name);
    END LOOP;

    FOR item IN
        SELECT p.oid::regprocedure AS signature
        FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
        WHERE n.nspname = ANY (schemas) AND p.prokind = 'f'
    LOOP
        EXECUTE format('DROP FUNCTION %s', item.signature);
    END LOOP;

    -- 2a. Columns of tables, and the column labels indexes keep for themselves
    --     (renaming a table's column does not rename those).
    FOR item IN
        SELECT c.oid::regclass AS tbl, a.attname AS col
        FROM pg_attribute AS a
        JOIN pg_class AS c ON c.oid = a.attrelid
        JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY (schemas) AND c.relkind IN ('r', 'p', 'i', 'I')
          AND a.attnum > 0 AND NOT a.attisdropped
          AND a.attname <> pg_temp.snake(a.attname)
    LOOP
        EXECUTE format('ALTER TABLE %s RENAME COLUMN %I TO %I', item.tbl, item.col, pg_temp.snake(item.col));
        renamed := renamed + 1;
    END LOOP;

    -- 2b. Constraints (renaming a primary key or unique constraint renames its index).
    FOR item IN
        SELECT k.conrelid::regclass AS tbl, k.conname AS con
        FROM pg_constraint AS k JOIN pg_namespace AS n ON n.oid = k.connamespace
        WHERE n.nspname = ANY (schemas) AND k.conrelid <> 0
          AND k.conname <> pg_temp.snake(k.conname)
    LOOP
        EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', item.tbl, item.con, pg_temp.snake(item.con));
        renamed := renamed + 1;
    END LOOP;

    -- 2c. Remaining indexes, then sequences, then the tables themselves.
    FOR item IN
        SELECT c.oid::regclass AS name, c.relname AS rel, c.relkind AS kind
        FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY (schemas) AND c.relkind IN ('i', 'I', 'S', 'r', 'p')
          AND c.relname <> pg_temp.snake(c.relname)
        ORDER BY CASE c.relkind WHEN 'i' THEN 1 WHEN 'I' THEN 1 WHEN 'S' THEN 2 ELSE 3 END
    LOOP
        EXECUTE format('ALTER %s %s RENAME TO %I',
                       CASE WHEN item.kind IN ('i', 'I') THEN 'INDEX'
                            WHEN item.kind = 'S' THEN 'SEQUENCE'
                            ELSE 'TABLE' END,
                       item.name, pg_temp.snake(item.rel));
        renamed := renamed + 1;
    END LOOP;

    -- 2d. Schemas last, so every name above could be addressed as it was.
    FOR item IN
        SELECT n.nspname AS name FROM pg_namespace AS n WHERE n.nspname = ANY (schemas)
    LOOP
        EXECUTE format('ALTER SCHEMA %I RENAME TO %I', item.name, pg_temp.snake(item.name));
        renamed := renamed + 1;
    END LOOP;

    -- 3. The one name kept as data: which dimension a history row belongs to.
    IF to_regclass('integration.dimension_load') IS NOT NULL THEN
        UPDATE integration.dimension_load SET table_name = 'dimension.employee'
        WHERE table_name = 'Dimension.Employee';
    END IF;

    RAISE NOTICE 'rename_to_snake_case: % names changed', renamed;
END;
$rename$;
