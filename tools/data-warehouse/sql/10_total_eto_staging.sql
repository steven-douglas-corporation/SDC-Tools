-- DataWarehouse (PostgreSQL): staging for Total ETO (the silver layer for that source).
--
-- Run as dw_loader, any time after 01_schema.sql. Safe to re-run: everything is
-- CREATE OR REPLACE. The dimension and fact loads (03, 04) call these.
--
-- Staging is one source, cleaned and typed, still in that source's own terms: no
-- warehouse keys, nothing mixed in from another source. Paylocity's staging is the
-- views in the paylocity schema. Total ETO's is the FUNCTIONS in this file, used
-- like views:   SELECT * FROM total_eto.project();
--
-- Functions and not views, on purpose. A view over a raw_total_eto table would
-- stop the hourly copy from replacing that table when Total ETO changes its shape
-- (the copy drops and recreates it, and never with CASCADE). A function reads the
-- table by name each time it runs, so the copy stays free to replace it.
--
-- Not granted to the Reports app: like raw_total_eto, it is behind the model.

CREATE SCHEMA IF NOT EXISTS total_eto;

-- ── Project ─────────────────────────────────────────────────────────────────
-- One row per Total ETO project: the job number and who the job is for. This is
-- the one place the warehouse reads "which customer is this job for"; every fact
-- with a job takes its customer_key from here.
CREATE OR REPLACE FUNCTION total_eto.project()
RETURNS TABLE (job_number bigint, company_id integer, description text, status text)
LANGUAGE plpgsql STABLE AS $$
BEGIN
    RETURN QUERY
    SELECT p.project_id::bigint, p.company_id, nullif(btrim(p.p_description), ''), nullif(btrim(p.p_status), '')
    FROM raw_total_eto.tbl_projects AS p;
END;
$$;

-- ── Job event ───────────────────────────────────────────────────────────────
-- Every dated event Total ETO holds for a job, one row per job, spec, event and
-- version, in Total ETO's terms:
--
--   version 'Actual'    something that happened. Where it happens many times
--                       (BOM releases, receipts, shipments) the row is the FIRST,
--                       and 'last_...' events give the latest.
--   version 'Planned'   the budget date typed on the spec
--   version 'Revised'   the revised date typed on the spec
--
-- spec_number is NULL when the event belongs to the whole job (the sales order).
-- source_table names the raw table the date came from, for the lineage.
CREATE OR REPLACE FUNCTION total_eto.job_event()
RETURNS TABLE (job_number bigint, spec_number numeric, event_code text, version text,
               event_date date, source_table text)
LANGUAGE plpgsql STABLE AS $$
BEGIN
    RETURN QUERY
    -- The sales order's date: when the job was sold.
    SELECT so.project_id::bigint, NULL::numeric, 'sales_order', 'Actual', so.sales_date::date,
           'raw_total_eto.tbl_sales_order'
    FROM raw_total_eto.tbl_sales_order AS so
    WHERE so.sales_date IS NOT NULL

    UNION ALL  -- Engineering released the BOM: first and last release per spec.
    SELECT b.project_id::bigint, b.spec_id::numeric, e.code, 'Actual', e.d, 'raw_total_eto.tbl_bom_release_history'
    FROM (SELECT h.project_id, h.spec_id, h.type,
                 min(h.released_date_time)::date AS first_date, max(h.released_date_time)::date AS last_date
          FROM raw_total_eto.tbl_bom_release_history AS h
          WHERE h.released_date_time IS NOT NULL
          GROUP BY h.project_id, h.spec_id, h.type) AS b
    CROSS JOIN LATERAL (VALUES
        (CASE b.type WHEN 'Release' THEN 'bom_release' WHEN 'Prerelease' THEN 'bom_prerelease' END, b.first_date),
        (CASE b.type WHEN 'Release' THEN 'last_bom_release' END, b.last_date)) AS e (code, d)
    WHERE e.code IS NOT NULL

    UNION ALL  -- Purchase orders placed and parts received, per spec.
    SELECT d.project_id::bigint, d.spec_id::numeric, 'purchase_order', 'Actual', min(h.purchase_date)::date,
           'raw_total_eto.tbl_purchase_order_header'
    FROM raw_total_eto.tbl_purchase_order_details AS d
    JOIN raw_total_eto.tbl_purchase_order_header AS h ON h.purchase_order_id = d.purchase_order_id
    WHERE h.purchase_date IS NOT NULL
    GROUP BY d.project_id, d.spec_id

    UNION ALL
    SELECT d.project_id::bigint, d.spec_id::numeric, 'parts_received', 'Actual', min(r.date)::date,
           'raw_total_eto.tbl_receiver_log'
    FROM raw_total_eto.tbl_receiver_log AS r
    JOIN raw_total_eto.tbl_purchase_order_details AS d ON d.purchase_detail_id = r.purchase_detail_id
    WHERE r.date IS NOT NULL
    GROUP BY d.project_id, d.spec_id

    UNION ALL  -- Packing slips shipped: first and last per spec.
    SELECT s.project_id::bigint, s.spec_id::numeric, e.code, 'Actual', e.d, 'raw_total_eto.tbl_packing_slip_header'
    FROM (SELECT d.project_id, d.spec_id, min(h.shipped_date)::date AS first_date, max(h.shipped_date)::date AS last_date
          FROM raw_total_eto.tbl_packing_slip_detail AS d
          JOIN raw_total_eto.tbl_packing_slip_header AS h ON h.packing_slip_id = d.packing_slip_id
          WHERE h.shipped_date IS NOT NULL AND d.project_id IS NOT NULL
          GROUP BY d.project_id, d.spec_id) AS s
    CROSS JOIN LATERAL (VALUES ('shipped', s.first_date), ('last_shipped', s.last_date)) AS e (code, d)

    UNION ALL  -- The dates typed on the spec. Mostly empty today; carried so they count when filled.
    SELECT s.project_id::bigint, s.spec_id::numeric, e.code, e.version, e.d::date, 'raw_total_eto.tbl_spec'
    FROM raw_total_eto.tbl_spec AS s
    CROSS JOIN LATERAL (VALUES
        ('engineering_pre_release', 'Planned', s.budget_eng_pre_release),
        ('engineering_release',     'Planned', s.budget_eng_release),
        ('engineering_release',     'Revised', s.revised_eng_release),
        ('manufacturing_release',   'Planned', s.budget_mfg_release),
        ('manufacturing_release',   'Revised', s.revised_mfg_release),
        ('manufacturing_begin',     'Actual',  s.mfg_begin),
        ('accounting_release',      'Planned', s.budget_acc_release),
        ('shipping_release',        'Planned', s.budget_ship_release),
        ('closing_release',         'Planned', s.budget_closing_release),
        ('final_billing_complete',  'Actual',  s.s_final_billing_complete)) AS e (code, version, d)
    WHERE e.d IS NOT NULL;
END;
$$;
