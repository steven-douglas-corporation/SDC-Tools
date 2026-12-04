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

-- The job, once dimension.job exists (03_dimensions.sql). The Paylocity codes stay
-- beside it: job_code is what Paylocity sent, job_key is what it resolved to by the
-- rules on dimension.job ('1037-02' -> job 1037, '2025 SERVICE' -> the named
-- category, 'Not Defined' -> -1).
ALTER TABLE fact.job_hours ADD COLUMN IF NOT EXISTS job_key bigint NOT NULL DEFAULT -1
    REFERENCES dimension.job (job_key);
CREATE INDEX IF NOT EXISTS ix_job_hours_job_key ON fact.job_hours (job_key);

-- Where the row came from. Every table in dimension and fact has these two columns:
--   data_source    the system: 'paylocity', 'total_eto', 'generated' ...
--   data_lineage   the path the row took through the warehouse to get here: a JSON
--                  array of steps in order, each step the list of tables used at
--                  that step, ending with this table (see 03_dimensions.sql)
-- source_report, source_file_id and source_sheet_row above go further for hours: the
-- exact file and row.
ALTER TABLE fact.job_hours ADD COLUMN IF NOT EXISTS data_source text NOT NULL DEFAULT 'paylocity';
ALTER TABLE fact.job_hours ADD COLUMN IF NOT EXISTS data_lineage jsonb NOT NULL
    DEFAULT '[["raw_paylocity.file_row"], ["paylocity.job_hours"], ["fact.job_hours"]]'::jsonb;

-- Who the job is for, carried on the fact so a customer filter reaches hours directly.
-- Every fact with a job has it, and they all take it from the same place: Total ETO's
-- project (total_eto.project(), 12_total_eto_staging.sql). dimension.job does not hold
-- the customer. -1 for a job with no customer (the jobs from before Total ETO).
ALTER TABLE fact.job_hours ADD COLUMN IF NOT EXISTS customer_key bigint NOT NULL DEFAULT -1
    REFERENCES dimension.customer (customer_key);
CREATE INDEX IF NOT EXISTS ix_job_hours_customer_key ON fact.job_hours (customer_key);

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
    n_rekeyed   int;
    n_no_job    int;
    years       int[];
BEGIN
    -- Each distinct Paylocity job cell resolved to a job once, not once per punch.
    CREATE TEMP TABLE job_code_key ON COMMIT DROP AS
    SELECT k.job_code, k.job_number, k.job_key, coalesce(jc.customer_key, -1) AS customer_key
    FROM (SELECT c.job_code, c.job_number, dimension.job_key_for_code(c.job_code, c.job_number) AS job_key
          FROM (SELECT job_code, job_number FROM paylocity.job_hours
                UNION SELECT job_code, job_number FROM paylocity.job_hours_snapshot
                UNION SELECT job_code, job_number FROM fact.job_hours) AS c) AS k
    LEFT JOIN dimension.job AS j ON j.job_key = k.job_key
    LEFT JOIN total_eto.project() AS tp ON tp.job_number = j.job_number
    LEFT JOIN dimension.customer  AS jc ON jc.company_id = tp.company_id;

    -- Punches: replace every year present in staging, for the punch sources only.
    SELECT array_agg(DISTINCT extract(year FROM work_date)::int ORDER BY extract(year FROM work_date)::int)
    INTO years
    FROM paylocity.job_hours WHERE work_date IS NOT NULL;

    DELETE FROM fact.job_hours
    WHERE work_year = ANY (years)
      AND source_report IN (SELECT report_key FROM paylocity.job_hours_source);
    GET DIAGNOSTICS n_deleted = ROW_COUNT;

    INSERT INTO fact.job_hours
        (date_key, employee_key, job_key, customer_key, employee_id, work_date, work_year, job_code, job_number,
         job_name, section_code, section_number, function_code, function_number, travel_code, travel_location,
         hours, source_report, source_file_id, source_sheet_row, employee_name)
    SELECT coalesce(dd.date_key, -1),
           coalesce(emp.employee_key, -1),
           coalesce(jk.job_key, -1),
           coalesce(jk.customer_key, -1),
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
    LEFT JOIN job_code_key AS jk ON jk.job_code IS NOT DISTINCT FROM h.job_code
                                AND jk.job_number IS NOT DISTINCT FROM h.job_number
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
        (date_key, employee_key, job_key, customer_key, employee_id, work_date, work_year, job_code, job_number,
         job_name, section_code, section_number, function_code, function_number, hours,
         source_report, source_file_id, source_sheet_row, data_lineage)
    SELECT to_char(s.through_date, 'YYYYMMDD')::int, -1, coalesce(jk.job_key, -1), coalesce(jk.customer_key, -1),
           NULL, s.through_date,
           extract(year FROM s.through_date)::int,
           s.job_code, s.job_number, s.job_name,
           s.section_code, s.section_number, s.function_code, s.function_number, s.hours,
           'hours_through_20250131', s.file_id, s.sheet_row,
           '[["raw_paylocity.file_row"], ["paylocity.job_hours_snapshot"], ["fact.job_hours"]]'::jsonb
    FROM paylocity.job_hours_snapshot AS s
    LEFT JOIN job_code_key AS jk ON jk.job_code IS NOT DISTINCT FROM s.job_code
                                AND jk.job_number IS NOT DISTINCT FROM s.job_number;
    GET DIAGNOSTICS n_snapshot = ROW_COUNT;

    -- Rows this run did not replace (a year no longer in staging) get the job and customer too.
    UPDATE fact.job_hours AS f
    SET job_key = jk.job_key, customer_key = jk.customer_key
    FROM job_code_key AS jk
    WHERE jk.job_code IS NOT DISTINCT FROM f.job_code AND jk.job_number IS NOT DISTINCT FROM f.job_number
      AND (f.job_key <> jk.job_key OR f.customer_key <> jk.customer_key);
    GET DIAGNOSTICS n_rekeyed = ROW_COUNT;
    DROP TABLE job_code_key;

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
    SELECT count(*) INTO n_no_job FROM fact.job_hours WHERE job_key = -1;

    RETURN jsonb_build_object('years_replaced', years, 'rows_removed', n_deleted, 'rows_loaded', n_inserted,
                              'snapshot_rows', n_snapshot, 'punches_superseded_by_snapshot', n_flagged,
                              'temp_punch_rows', n_temp, 'rows_rekeyed', n_rekeyed,
                              'rows_without_a_job', n_no_job);
END;
$$;

-- ── Part purchase ───────────────────────────────────────────────────────────
-- What parts and outside purchases cost a job, from Total ETO. Two kinds of row,
-- told apart by cost_type:
--
--   'PO line'     one purchase order line (tblPurchaseOrderDetails), with what has
--                 been received against it (tblReceiverLog) and what vendors have
--                 invoiced against it (tblAPDocumentDetails).
--   'Extra cost'  one vendor invoice line entered with NO purchase order line:
--                 freight, expedite fees, a credit. This is Total ETO's view
--                 vwCostingExtraCostsDetailed, which the copy does not carry (it
--                 copies tables). The rule here was checked against the view on
--                 2026-12-03: the same 656 lines, and every value equal.
--
-- Replaced whole on every refresh: the copy is Total ETO as it is now, so an edited
-- or deleted line is simply different next time.
--
-- Amounts are in US dollars: quantity x price x the currency rate.
--   ordered_amount    what a PO line was ordered for. NULL on an extra cost.
--   invoiced_amount   vendor invoices entered against the line, after discount.
--                     On a PO line, credits and debits (batch entry types 2 and 3)
--                     are left out, as Power BI and Total ETO's own costing do.
--   cost_amount       the cost to the job. SUM THIS for part cost.
--                     PO line: what has been invoiced, plus the part not invoiced
--                     yet at the PO price; Power BI's "Part Purchase"[Total Price],
--                     formula for formula.
--                     Extra cost: the invoice line's amount; a credit is negative.
--
-- date_key is the PO date on a PO line and the vendor invoice date on an extra
-- cost, as in Power BI.
--
-- NOT in this fact: part cost from before Total ETO (late 2024). Power BI takes it
-- from a column of the Planner workbook, one figure per job.
--
-- The spec (section), part and category are carried as the source's own values
-- until dimension.section and a part dimension exist.

CREATE TABLE IF NOT EXISTS fact.part_purchase (
    part_purchase_id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    cost_type               text        NOT NULL,        -- 'PO line' or 'Extra cost'
    date_key                integer     NOT NULL REFERENCES dimension.date (date_key),
    job_key                 bigint      NOT NULL REFERENCES dimension.job (job_key),
    vendor_key              bigint      NOT NULL REFERENCES dimension.vendor (vendor_key),
    customer_key            bigint      NOT NULL REFERENCES dimension.customer (customer_key),  -- who the job is for
    purchase_detail_id      bigint,                      -- Total ETO PurchaseDetailID; NULL on an extra cost
    ap_doc_detail_id        bigint,                      -- Total ETO APDocDetailID; NULL on a PO line
    purchase_order_number   integer,
    purchase_order_revision integer,
    vendor_invoice_number   text,                        -- Total ETO APDocNumber, on an extra cost
    purchase_date           date,
    required_date           date,
    job_number              bigint,                      -- Total ETO ProjectID, kept even when unmatched
    spec_number             numeric,                     -- Total ETO SpecID (10, 40, 70 ...)
    spec_name               text,
    item_id                 integer,
    part_number             text,
    part_description        text,
    manufacturer            text,
    part_category           text,                        -- on an extra cost: 'Extra Cost - Invoice' / '- Credit'
    unit_of_measure         text,
    ordered_quantity        numeric,
    unit_price              numeric,
    currency                text,
    currency_rate           numeric,
    ordered_amount          numeric,
    received_quantity       numeric     NOT NULL DEFAULT 0,
    last_received_date      date,
    invoiced_quantity       numeric     NOT NULL DEFAULT 0,
    invoiced_amount         numeric     NOT NULL DEFAULT 0,
    last_invoiced_date      date,
    cost_amount             numeric,
    payment_terms           text,                        -- the PO's own terms as typed; the invoice's on an extra cost
    data_source             text        NOT NULL DEFAULT 'total_eto',
    data_lineage            jsonb       NOT NULL,
    loaded_at               timestamptz NOT NULL DEFAULT now(),
    CHECK ((cost_type = 'PO line'    AND purchase_detail_id IS NOT NULL AND ap_doc_detail_id IS NULL) OR
           (cost_type = 'Extra cost' AND ap_doc_detail_id IS NOT NULL AND purchase_detail_id IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_part_purchase_po_line    ON fact.part_purchase (purchase_detail_id) WHERE cost_type = 'PO line';
CREATE UNIQUE INDEX IF NOT EXISTS ux_part_purchase_extra_cost ON fact.part_purchase (ap_doc_detail_id)   WHERE cost_type = 'Extra cost';
CREATE INDEX IF NOT EXISTS ix_part_purchase_date_key   ON fact.part_purchase (date_key);
CREATE INDEX IF NOT EXISTS ix_part_purchase_job_key    ON fact.part_purchase (job_key);
CREATE INDEX IF NOT EXISTS ix_part_purchase_vendor_key ON fact.part_purchase (vendor_key);
CREATE INDEX IF NOT EXISTS ix_part_purchase_customer_key ON fact.part_purchase (customer_key);
CREATE INDEX IF NOT EXISTS ix_part_purchase_po         ON fact.part_purchase (purchase_order_number);

CREATE OR REPLACE FUNCTION fact.load_part_purchase() RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    n_deleted int; n_lines int; n_extra int;
BEGIN
    DELETE FROM fact.part_purchase;
    GET DIAGNOSTICS n_deleted = ROW_COUNT;

    -- Purchase order lines.
    INSERT INTO fact.part_purchase
        (cost_type, purchase_detail_id, date_key, job_key, customer_key, vendor_key, purchase_order_number,
         purchase_order_revision,
         purchase_date, required_date, job_number, spec_number, spec_name, item_id, part_number,
         part_description, manufacturer, part_category, unit_of_measure, ordered_quantity, unit_price,
         currency, currency_rate, ordered_amount, received_quantity, last_received_date,
         invoiced_quantity, invoiced_amount, last_invoiced_date, cost_amount, payment_terms, data_lineage)
    WITH received AS (
        SELECT purchase_detail_id, sum(qty_received) AS quantity, max(date)::date AS last_date
        FROM raw_total_eto.tbl_receiver_log
        GROUP BY purchase_detail_id
    ), invoiced AS (
        SELECT d.purchase_detail_id,
               sum(d.ap_doc_qty) AS quantity,
               sum(d.ap_doc_qty * d.ap_doc_unit_price * (1 - coalesce(d.ap_doc_item_pct_disc, 0))
                   * coalesce(b.ap_doc_curr_rate, 1)) AS amount,
               max(b.ap_doc_date)::date AS last_date
        FROM raw_total_eto.tbl_ap_document_details AS d
        JOIN raw_total_eto.tbl_ap_batch_document AS b ON b.ap_doc_id = d.ap_doc_id
        WHERE b.batch_entry_type_id NOT IN (2, 3) AND d.purchase_detail_id IS NOT NULL
        GROUP BY d.purchase_detail_id
    ), line AS (
        SELECT d.*, h.purchase_rev, h.purchase_supplier_id, h.purchase_date, h.purchase_curr, h.purchase_terms,
               coalesce(h.purchase_curr_rate, 1) AS rate,
               r.quantity AS received_qty, r.last_date AS last_received,
               i.quantity AS invoiced_qty, i.amount AS invoiced_amt, i.last_date AS last_invoiced,
               -- Power BI's rule, unchanged: the quantity that will be paid for is the larger of
               -- ordered and received; what is not invoiced yet is costed at the PO price.
               CASE WHEN d.purchase_qty >= 0 THEN
                   CASE WHEN i.quantity > (CASE WHEN r.quantity >= d.purchase_qty THEN r.quantity ELSE d.purchase_qty END)
                        THEN 0
                        ELSE (CASE WHEN r.quantity >= d.purchase_qty THEN r.quantity ELSE d.purchase_qty END)
                             - coalesce(i.quantity, 0) END
               ELSE
                   CASE WHEN i.quantity < (CASE WHEN r.quantity >= d.purchase_qty THEN r.quantity ELSE d.purchase_qty END)
                        THEN 0
                        ELSE (CASE WHEN r.quantity <= d.purchase_qty THEN r.quantity ELSE d.purchase_qty END)
                             - coalesce(i.quantity, 0) END
               END AS open_qty
        FROM raw_total_eto.tbl_purchase_order_details AS d
        LEFT JOIN raw_total_eto.tbl_purchase_order_header AS h ON h.purchase_order_id = d.purchase_order_id
        LEFT JOIN received AS r ON r.purchase_detail_id = d.purchase_detail_id
        LEFT JOIN invoiced AS i ON i.purchase_detail_id = d.purchase_detail_id
    )
    SELECT 'PO line', l.purchase_detail_id,
           coalesce(dd.date_key, -1),
           coalesce(j.job_key, -1),
           coalesce(jc.customer_key, -1),
           coalesce(v.vendor_key, -1),
           l.purchase_order_id, l.purchase_rev,
           l.purchase_date::date, l.date_required::date,
           l.project_id, l.spec_id::numeric, nullif(btrim(s.s_description), ''),
           l.item_id, nullif(btrim(im.item_company_id), ''),
           nullif(btrim(coalesce(im.item_description, l.purchase_supplier_description)), ''),
           nullif(btrim(im.manufacturer), ''), nullif(btrim(cat.category_description), ''),
           nullif(btrim(l.purchase_uom), ''),
           l.purchase_qty, l.purchase_price, nullif(btrim(l.purchase_curr), ''), l.rate,
           round(l.purchase_qty * l.purchase_price * l.rate, 2),
           coalesce(l.received_qty, 0), l.last_received,
           coalesce(l.invoiced_qty, 0), round(coalesce(l.invoiced_amt, 0), 2), l.last_invoiced,
           round(l.open_qty * l.purchase_price * l.rate + coalesce(l.invoiced_amt, 0), 2),
           nullif(btrim(l.purchase_terms), ''),
           '[["raw_total_eto.tbl_purchase_order_details", "raw_total_eto.tbl_purchase_order_header", "raw_total_eto.tbl_receiver_log", "raw_total_eto.tbl_ap_document_details", "raw_total_eto.tbl_ap_batch_document"], ["fact.part_purchase"]]'::jsonb
    FROM line AS l
    LEFT JOIN dimension.date   AS dd ON dd.date = l.purchase_date::date
    LEFT JOIN dimension.job    AS j  ON j.job_number = l.project_id
    LEFT JOIN total_eto.project() AS tp ON tp.job_number = l.project_id
    LEFT JOIN dimension.customer  AS jc ON jc.company_id = tp.company_id
    LEFT JOIN dimension.vendor AS v  ON v.company_id = l.purchase_supplier_id
    LEFT JOIN raw_total_eto.tbl_spec AS s ON s.project_id = l.project_id AND s.spec_id = l.spec_id
    LEFT JOIN raw_total_eto.tbl_eng_item_master AS im ON im.item_id = l.item_id
    LEFT JOIN raw_total_eto.tlkp_item_master_categories AS cat ON cat.item_category = im.item_category;
    GET DIAGNOSTICS n_lines = ROW_COUNT;

    -- Extra costs: vendor invoice lines with no purchase order line. A credit (batch
    -- entry type 2) is a negative cost, as in Total ETO's view.
    INSERT INTO fact.part_purchase
        (cost_type, ap_doc_detail_id, date_key, job_key, customer_key, vendor_key, vendor_invoice_number,
         job_number, spec_number, spec_name, part_number, part_description, part_category,
         unit_price, currency, currency_rate, invoiced_quantity, invoiced_amount, last_invoiced_date,
         cost_amount, payment_terms, data_lineage)
    SELECT 'Extra cost', d.ap_doc_detail_id,
           coalesce(dd.date_key, -1),
           coalesce(j.job_key, -1),
           coalesce(jc.customer_key, -1),
           coalesce(v.vendor_key, -1),
           nullif(btrim(b.ap_doc_number), ''),
           d.project_id, d.spec_id::numeric, nullif(btrim(s.s_description), ''),
           nullif(btrim(d.purchase_supplier_item), ''), nullif(btrim(d.ap_doc_item_desc), ''),
           'Extra Cost - ' || coalesce(bt.batch_entry_type_desc, 'Unknown'),
           d.ap_doc_unit_price, nullif(btrim(b.curr_name), ''), coalesce(b.ap_doc_curr_rate, 1),
           x.sign * d.ap_doc_qty, round(x.sign * x.amount, 2), b.ap_doc_date::date,
           round(x.sign * x.amount, 2),
           nullif(btrim(t.terms_description), ''),
           '[["raw_total_eto.tbl_ap_document_details", "raw_total_eto.tbl_ap_batch_document"], ["fact.part_purchase"]]'::jsonb
    FROM raw_total_eto.tbl_ap_document_details AS d
    JOIN raw_total_eto.tbl_ap_batch_document AS b ON b.ap_doc_id = d.ap_doc_id
    CROSS JOIN LATERAL (
        SELECT CASE WHEN b.batch_entry_type_id = 2 THEN -1 ELSE 1 END AS sign,
               d.ap_doc_qty * d.ap_doc_unit_price * (1 - coalesce(d.ap_doc_item_pct_disc, 0))
                   * coalesce(b.ap_doc_curr_rate, 1) AS amount
    ) AS x
    LEFT JOIN raw_total_eto.tlkp_batch_entry_types AS bt ON bt.batch_entry_type_id = b.batch_entry_type_id
    LEFT JOIN raw_total_eto.tlkp_terms AS t ON t.terms_id = b.terms_id
    LEFT JOIN dimension.date   AS dd ON dd.date = b.ap_doc_date::date
    LEFT JOIN dimension.job    AS j  ON j.job_number = d.project_id
    LEFT JOIN total_eto.project() AS tp ON tp.job_number = d.project_id
    LEFT JOIN dimension.customer  AS jc ON jc.company_id = tp.company_id
    LEFT JOIN dimension.vendor AS v  ON v.company_id = b.company_id
    LEFT JOIN raw_total_eto.tbl_spec AS s ON s.project_id = d.project_id AND s.spec_id = d.spec_id
    WHERE d.purchase_detail_id IS NULL;
    GET DIAGNOSTICS n_extra = ROW_COUNT;

    RETURN jsonb_build_object('rows_removed', n_deleted, 'po_lines_loaded', n_lines, 'extra_costs_loaded', n_extra,
        'rows_without_a_job',    (SELECT count(*) FROM fact.part_purchase WHERE job_key = -1),
        'rows_without_a_vendor', (SELECT count(*) FROM fact.part_purchase WHERE vendor_key = -1));
END;
$$;

-- ── Invoice ─────────────────────────────────────────────────────────────────
-- Grain: one line of a customer invoice in Total ETO (tblARDocumentDetails). A line
-- is a billing term of a job (a milestone payment), a part on a parts order, or a
-- predefined charge such as freight. Invoices marked deleted in Total ETO are left
-- out. Replaced whole on every refresh.
--
-- amount is the line's amount as Total ETO holds it, before tax, in the invoice's
-- currency (every invoice so far is in US dollars at rate 1; currency and
-- currency_rate are carried so a foreign one is visible, not silently summed).

CREATE TABLE IF NOT EXISTS fact.invoice (
    invoice_line_id  bigint      PRIMARY KEY,            -- Total ETO ARDocDetailID
    date_key         integer     NOT NULL REFERENCES dimension.date (date_key),         -- the invoice date
    job_key          bigint      NOT NULL REFERENCES dimension.job (job_key),
    customer_key     bigint      NOT NULL REFERENCES dimension.customer (customer_key), -- who was billed (sold to);
                                                         -- on a few invoices not the job's own customer
    invoice_id       integer     NOT NULL,               -- Total ETO ARDocID
    invoice_number   integer,
    invoice_date     date,
    due_date         date,
    job_number       bigint,                             -- Total ETO project on the line, kept even when unmatched
    spec_number      numeric,                            -- Total ETO SpecID the line bills
    line_type        text,                               -- 'Billing term', 'Part', or the predefined charge ('Freight')
    description      text,
    quantity         numeric,
    unit_price       numeric,
    amount           numeric     NOT NULL,
    currency         text,
    currency_rate    numeric,
    is_exported      boolean,                            -- sent to accounting
    loaded_at        timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE fact.invoice ADD COLUMN IF NOT EXISTS data_source text NOT NULL DEFAULT 'total_eto';
ALTER TABLE fact.invoice ADD COLUMN IF NOT EXISTS data_lineage jsonb NOT NULL
    DEFAULT '[["raw_total_eto.tbl_ar_document_details", "raw_total_eto.tbl_ar_document_header"], ["fact.invoice"]]'::jsonb;

-- The invoice's payment terms (Total ETO TermsID) and their days. due_date is Total ETO's own.
ALTER TABLE fact.invoice ADD COLUMN IF NOT EXISTS payment_terms text;
ALTER TABLE fact.invoice ADD COLUMN IF NOT EXISTS payment_terms_days integer;

-- Two customers, on purpose. customer_key is who was BILLED (sold to). job_customer_key
-- is who the JOB is for, the same meaning customer_key has on hours and part purchases.
-- They are the same on nearly every invoice; filter on whichever question is being asked.
ALTER TABLE fact.invoice ADD COLUMN IF NOT EXISTS job_customer_key bigint NOT NULL DEFAULT -1
    REFERENCES dimension.customer (customer_key);
CREATE INDEX IF NOT EXISTS ix_invoice_job_customer_key ON fact.invoice (job_customer_key);

CREATE INDEX IF NOT EXISTS ix_invoice_date_key     ON fact.invoice (date_key);
CREATE INDEX IF NOT EXISTS ix_invoice_job_key      ON fact.invoice (job_key);
CREATE INDEX IF NOT EXISTS ix_invoice_customer_key ON fact.invoice (customer_key);
CREATE INDEX IF NOT EXISTS ix_invoice_invoice_id   ON fact.invoice (invoice_id);

CREATE OR REPLACE FUNCTION fact.load_invoice() RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    n_deleted int; n_inserted int;
BEGIN
    DELETE FROM fact.invoice;
    GET DIAGNOSTICS n_deleted = ROW_COUNT;

    INSERT INTO fact.invoice
        (invoice_line_id, date_key, job_key, customer_key, job_customer_key, invoice_id, invoice_number,
         invoice_date, due_date,
         job_number, spec_number, line_type, description, quantity, unit_price, amount, currency,
         currency_rate, is_exported, payment_terms, payment_terms_days)
    SELECT d.ar_doc_detail_id,
           coalesce(dd.date_key, -1),
           coalesce(j.job_key, -1),
           coalesce(c.customer_key, -1),
           coalesce(jc.customer_key, -1),
           h.ar_doc_id, h.ar_doc_invoice_number, h.ar_doc_date::date, h.ar_due_date::date,
           d.ar_doc_term_prj, d.ar_doc_machine::numeric,
           CASE WHEN d.ar_pre_id IS NOT NULL THEN coalesce(nullif(btrim(pre.ar_pre_description), ''), 'Predefined charge')
                WHEN d.ar_doc_item_id IS NOT NULL THEN 'Part'
                ELSE 'Billing term' END,
           nullif(btrim(d.ar_doc_description), ''),
           d.ar_doc_invoice_qty, d.ar_doc_price,
           round(coalesce(d.ar_doc_amount, 0), 2),
           nullif(btrim(h.curr_name), ''), h.ar_doc_curr_rate,
           h.ar_doc_exported,
           nullif(btrim(t.terms_description), ''), t.no_of_days
    FROM raw_total_eto.tbl_ar_document_details AS d
    JOIN raw_total_eto.tbl_ar_document_header AS h ON h.ar_doc_id = d.ar_doc_header_id
    LEFT JOIN raw_total_eto.tlkp_terms AS t ON t.terms_id = h.terms_id
    LEFT JOIN raw_total_eto.tlkp_ar_predefined_types AS pre ON pre.ar_pre_id = d.ar_pre_id
    LEFT JOIN dimension.date     AS dd ON dd.date = h.ar_doc_date::date
    LEFT JOIN dimension.job      AS j  ON j.job_number = d.ar_doc_term_prj
    LEFT JOIN dimension.customer AS c  ON c.company_id = h.ar_doc_sold_to
    LEFT JOIN total_eto.project() AS tp ON tp.job_number = d.ar_doc_term_prj
    LEFT JOIN dimension.customer  AS jc ON jc.company_id = tp.company_id
    WHERE NOT coalesce(h.ar_doc_deleted, false);
    GET DIAGNOSTICS n_inserted = ROW_COUNT;

    RETURN jsonb_build_object('rows_removed', n_deleted, 'rows_loaded', n_inserted,
        'rows_without_a_job',      (SELECT count(*) FROM fact.invoice WHERE job_key = -1),
        'rows_without_a_customer', (SELECT count(*) FROM fact.invoice WHERE customer_key = -1));
END;
$$;

-- ── Job milestone ───────────────────────────────────────────────────────────
-- Grain: one date for one milestone on one job and spec, in one version.
--
--   version 'Actual'    it happened. Worked out from what the systems recorded
--                       (dimension.milestone.description says how, per milestone).
--   version 'Planned'   the budget date typed on the Total ETO spec
--   version 'Revised'   the revised date typed on the Total ETO spec
--
-- spec_number is NULL when the date belongs to the whole job (the sales order,
-- hours). Planned and Revised dates are almost all empty in Total ETO today;
-- planned dates for a job mostly live in the Scheduler, which is not copied yet.
--
-- lifecycle_key is the stage the milestone starts (integration.lifecycle_rule),
-- and NULL on a milestone that is not a lifecycle milestone. customer_key is who
-- the job is for. Replaced whole on every refresh.

CREATE TABLE IF NOT EXISTS fact.job_milestone (
    job_milestone_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    date_key         integer     NOT NULL REFERENCES dimension.date (date_key),
    job_key          bigint      NOT NULL REFERENCES dimension.job (job_key),
    customer_key     bigint      NOT NULL REFERENCES dimension.customer (customer_key),
    milestone_key    bigint      NOT NULL REFERENCES dimension.milestone (milestone_key),
    lifecycle_key    bigint      REFERENCES dimension.lifecycle (lifecycle_key),
    version          text        NOT NULL CHECK (version IN ('Actual', 'Planned', 'Revised')),
    milestone_date   date        NOT NULL,
    job_number       bigint,
    spec_number      numeric,
    data_source      text        NOT NULL,
    data_lineage     jsonb       NOT NULL,
    loaded_at        timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_job_milestone_grain
    ON fact.job_milestone (job_key, coalesce(spec_number, -1), milestone_key, version);
CREATE INDEX IF NOT EXISTS ix_job_milestone_date_key      ON fact.job_milestone (date_key);
CREATE INDEX IF NOT EXISTS ix_job_milestone_customer_key  ON fact.job_milestone (customer_key);
CREATE INDEX IF NOT EXISTS ix_job_milestone_milestone_key ON fact.job_milestone (milestone_key);
CREATE INDEX IF NOT EXISTS ix_job_milestone_lifecycle_key ON fact.job_milestone (lifecycle_key);

CREATE OR REPLACE FUNCTION fact.load_job_milestone() RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    n_deleted int; n_inserted int; n_unmapped int;
BEGIN
    -- Every dated event, already keyed to the job: Total ETO's from staging, and the ones
    -- the warehouse's own facts give (hours from Paylocity, customer invoices).
    CREATE TEMP TABLE milestone_event ON COMMIT DROP AS
    SELECT j.job_key, e.job_number, e.spec_number,
           CASE e.event_code WHEN 'sales_order'    THEN 'sales_release'
                             WHEN 'bom_release'    THEN 'engineering_release'
                             WHEN 'bom_prerelease' THEN 'engineering_pre_release'
                             WHEN 'purchase_order' THEN 'first_purchase_order'
                             WHEN 'parts_received' THEN 'manufacturing_release'
                             WHEN 'shipped'        THEN 'shipping_release'
                             WHEN 'last_shipped'   THEN 'last_shipment'
                             ELSE e.event_code END AS milestone_code,
           e.version, e.event_date AS milestone_date, 'total_eto'::text AS data_source,
           jsonb_build_array(jsonb_build_array(e.source_table), jsonb_build_array('total_eto.job_event'),
                             jsonb_build_array('fact.job_milestone')) AS data_lineage
    FROM total_eto.job_event() AS e
    JOIN dimension.job AS j ON j.job_number = e.job_number

    UNION ALL
    SELECT h.job_key, j.job_number, NULL, x.code, 'Actual', x.d, 'paylocity',
           '[["fact.job_hours"], ["fact.job_milestone"]]'::jsonb
    FROM (SELECT f.job_key, min(f.work_date) AS first_date, max(f.work_date) AS last_date
          FROM fact.job_hours AS f
          WHERE f.job_key > 0 AND NOT f.superseded_by_snapshot AND f.source_report <> 'hours_through_20250131'
          GROUP BY f.job_key) AS h
    JOIN dimension.job AS j ON j.job_key = h.job_key
    CROSS JOIN LATERAL (VALUES ('first_hours', h.first_date), ('last_hours', h.last_date)) AS x (code, d)

    UNION ALL
    SELECT i.job_key, i.job_number, i.spec_number, x.code, 'Actual', x.d, 'total_eto',
           '[["fact.invoice"], ["fact.job_milestone"]]'::jsonb
    FROM (SELECT f.job_key, f.job_number, f.spec_number, min(f.invoice_date) AS first_date, max(f.invoice_date) AS last_date
          FROM fact.invoice AS f
          WHERE f.job_key > 0 AND f.invoice_date IS NOT NULL
          GROUP BY f.job_key, f.job_number, f.spec_number) AS i
    CROSS JOIN LATERAL (VALUES ('first_customer_invoice', i.first_date), ('last_customer_invoice', i.last_date)) AS x (code, d);

    SELECT count(*) INTO n_unmapped
    FROM milestone_event AS e
    WHERE NOT EXISTS (SELECT 1 FROM dimension.milestone AS m WHERE m.milestone_code = e.milestone_code);

    DELETE FROM fact.job_milestone;
    GET DIAGNOSTICS n_deleted = ROW_COUNT;

    INSERT INTO fact.job_milestone
        (date_key, job_key, customer_key, milestone_key, lifecycle_key, version, milestone_date,
         job_number, spec_number, data_source, data_lineage)
    SELECT coalesce(dd.date_key, -1), e.job_key, coalesce(c.customer_key, -1), m.milestone_key, l.lifecycle_key,
           e.version, e.milestone_date, e.job_number, e.spec_number, e.data_source, e.data_lineage
    FROM (SELECT DISTINCT ON (job_key, coalesce(spec_number, -1), milestone_code, version) *
          FROM milestone_event
          WHERE milestone_date IS NOT NULL
          ORDER BY job_key, coalesce(spec_number, -1), milestone_code, version, milestone_date) AS e
    JOIN dimension.milestone AS m ON m.milestone_code = e.milestone_code
    LEFT JOIN integration.lifecycle_rule AS r ON r.milestone_code = e.milestone_code
    LEFT JOIN dimension.lifecycle AS l ON l.total_eto_event_id = r.total_eto_event_id AND NOT l.is_deleted
    LEFT JOIN dimension.date AS dd ON dd.date = e.milestone_date
    LEFT JOIN total_eto.project() AS p ON p.job_number = e.job_number
    LEFT JOIN dimension.customer AS c ON c.company_id = p.company_id;
    GET DIAGNOSTICS n_inserted = ROW_COUNT;

    DROP TABLE milestone_event;
    RETURN jsonb_build_object('rows_removed', n_deleted, 'rows_loaded', n_inserted,
        'events_with_no_milestone', n_unmapped,
        'jobs', (SELECT count(DISTINCT job_key) FROM fact.job_milestone));
END;
$$;

-- ── Job summary ─────────────────────────────────────────────────────────────
-- One row per job: who it is for, what stage it is in, and its hours, part cost
-- and invoiced amount to date. This is the ONE place a job is paired with its
-- customer and its stage; dimension.job holds neither, so a customer or stage
-- filter has a single path, through a fact.
--
-- Rebuilt whole at the end of every refresh, from the facts loaded just before it
-- in the same transaction, so its totals equal theirs.
--
--   customer_key          who the job is for (Total ETO's project). -1 for a job
--                         with no customer: the jobs from before Total ETO.
--   lifecycle_key         the furthest stage whose milestone has an Actual date on
--                         any spec of the job. "Not started" when none has. -1,
--                         Unknown, for a job that is not in Total ETO: its stage
--                         cannot be worked out from what the warehouse holds.
--   <stage>_date          the first Actual date of that stage's milestone across
--                         the job's specs. One column per Total ETO stage; a new
--                         stage in Total ETO needs a new column here.
--   hours                 fact.job_hours, leaving out punches already inside the
--                         January 2025 snapshot (superseded_by_snapshot)
--   po_cost_amount        fact.part_purchase, cost_type 'PO line'
--   extra_cost_amount     fact.part_purchase, cost_type 'Extra cost'
--   part_cost_amount      the two together. Part cost from before Total ETO is
--                         not in the warehouse yet.
--   invoiced_amount       fact.invoice, before tax: everything invoiced on the
--                         job, whoever was billed
--
-- The Unknown job (key -1) has a row too, so the totals here equal the facts'.

CREATE TABLE IF NOT EXISTS fact.job_summary (
    job_key                    bigint      PRIMARY KEY REFERENCES dimension.job (job_key),
    customer_key               bigint      NOT NULL REFERENCES dimension.customer (customer_key),
    lifecycle_key              bigint      NOT NULL REFERENCES dimension.lifecycle (lifecycle_key),
    lifecycle_date             date,                    -- when the job entered its current stage
    sales_release_date         date,
    engineering_release_date   date,
    manufacturing_release_date date,
    shipping_release_date      date,
    hours                      numeric     NOT NULL DEFAULT 0,
    first_work_date            date,
    last_work_date             date,
    po_lines                   integer     NOT NULL DEFAULT 0,
    ordered_amount             numeric     NOT NULL DEFAULT 0,
    po_cost_amount             numeric     NOT NULL DEFAULT 0,
    extra_cost_amount          numeric     NOT NULL DEFAULT 0,
    part_cost_amount           numeric     NOT NULL DEFAULT 0,
    first_purchase_date        date,
    last_purchase_date         date,
    invoices                   integer     NOT NULL DEFAULT 0,
    invoiced_amount            numeric     NOT NULL DEFAULT 0,
    first_invoice_date         date,
    last_invoice_date          date,
    data_source                text        NOT NULL DEFAULT 'warehouse',   -- calculated here from the facts
    data_lineage               jsonb       NOT NULL DEFAULT
        '[["fact.job_hours", "fact.part_purchase", "fact.invoice", "fact.job_milestone", "dimension.job", "total_eto.project"], ["fact.job_summary"]]'::jsonb,
    loaded_at                  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_job_summary_customer_key  ON fact.job_summary (customer_key);
CREATE INDEX IF NOT EXISTS ix_job_summary_lifecycle_key ON fact.job_summary (lifecycle_key);

CREATE OR REPLACE FUNCTION fact.load_job_summary() RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    n_deleted int; n_inserted int;
BEGIN
    DELETE FROM fact.job_summary;
    GET DIAGNOSTICS n_deleted = ROW_COUNT;

    INSERT INTO fact.job_summary
        (job_key, customer_key, lifecycle_key, lifecycle_date, sales_release_date, engineering_release_date,
         manufacturing_release_date, shipping_release_date, hours, first_work_date, last_work_date, po_lines,
         ordered_amount, po_cost_amount, extra_cost_amount, part_cost_amount, first_purchase_date,
         last_purchase_date, invoices, invoiced_amount, first_invoice_date, last_invoice_date)
    WITH hours AS (
        SELECT job_key, sum(hours) AS hours, min(work_date) AS first_work_date, max(work_date) AS last_work_date
        FROM fact.job_hours
        WHERE NOT superseded_by_snapshot
        GROUP BY job_key
    ), purchases AS (
        SELECT job_key,
               count(*) FILTER (WHERE cost_type = 'PO line')                            AS po_lines,
               coalesce(sum(ordered_amount) FILTER (WHERE cost_type = 'PO line'), 0)    AS ordered_amount,
               coalesce(sum(cost_amount)    FILTER (WHERE cost_type = 'PO line'), 0)    AS po_cost_amount,
               coalesce(sum(cost_amount)    FILTER (WHERE cost_type = 'Extra cost'), 0) AS extra_cost_amount,
               min(purchase_date) AS first_purchase_date, max(purchase_date) AS last_purchase_date
        FROM fact.part_purchase
        GROUP BY job_key
    ), invoices AS (
        SELECT job_key, count(DISTINCT invoice_id) AS invoices, sum(amount) AS invoiced_amount,
               min(invoice_date) AS first_invoice_date, max(invoice_date) AS last_invoice_date
        FROM fact.invoice
        GROUP BY job_key
    ), stage AS (      -- the first Actual date of each stage's milestone, per job
        SELECT f.job_key, f.lifecycle_key, l.lifecycle_code, l.lifecycle_order, min(f.milestone_date) AS stage_date
        FROM fact.job_milestone AS f
        JOIN dimension.lifecycle AS l ON l.lifecycle_key = f.lifecycle_key
        WHERE f.version = 'Actual'
        GROUP BY f.job_key, f.lifecycle_key, l.lifecycle_code, l.lifecycle_order
    ), current_stage AS (
        SELECT DISTINCT ON (job_key) job_key, lifecycle_key, stage_date
        FROM stage
        ORDER BY job_key, lifecycle_order DESC
    ), stage_dates AS (
        SELECT job_key,
               min(stage_date) FILTER (WHERE lifecycle_code = 'sales_release')         AS sales_release_date,
               min(stage_date) FILTER (WHERE lifecycle_code = 'engineering_release')   AS engineering_release_date,
               min(stage_date) FILTER (WHERE lifecycle_code = 'manufacturing_release') AS manufacturing_release_date,
               min(stage_date) FILTER (WHERE lifecycle_code = 'shipping_release')      AS shipping_release_date
        FROM stage
        GROUP BY job_key
    )
    SELECT j.job_key,
           coalesce(c.customer_key, -1),
           CASE WHEN NOT j.in_total_eto THEN -1 ELSE coalesce(cs.lifecycle_key, 0) END,
           CASE WHEN j.in_total_eto THEN cs.stage_date END,
           sd.sales_release_date, sd.engineering_release_date, sd.manufacturing_release_date, sd.shipping_release_date,
           coalesce(h.hours, 0), h.first_work_date, h.last_work_date,
           coalesce(p.po_lines, 0), coalesce(p.ordered_amount, 0), coalesce(p.po_cost_amount, 0),
           coalesce(p.extra_cost_amount, 0), coalesce(p.po_cost_amount, 0) + coalesce(p.extra_cost_amount, 0),
           p.first_purchase_date, p.last_purchase_date,
           coalesce(i.invoices, 0), coalesce(i.invoiced_amount, 0), i.first_invoice_date, i.last_invoice_date
    FROM dimension.job AS j
    LEFT JOIN total_eto.project() AS tp ON tp.job_number = j.job_number
    LEFT JOIN dimension.customer  AS c  ON c.company_id = tp.company_id
    LEFT JOIN current_stage       AS cs ON cs.job_key = j.job_key
    LEFT JOIN stage_dates         AS sd ON sd.job_key = j.job_key
    LEFT JOIN hours               AS h  ON h.job_key = j.job_key
    LEFT JOIN purchases           AS p  ON p.job_key = j.job_key
    LEFT JOIN invoices            AS i  ON i.job_key = j.job_key;
    GET DIAGNOSTICS n_inserted = ROW_COUNT;

    RETURN jsonb_build_object('rows_removed', n_deleted, 'rows_loaded', n_inserted,
        'jobs_without_a_customer', (SELECT count(*) FROM fact.job_summary WHERE customer_key = -1 AND job_key > 0),
        'jobs_with_unknown_stage', (SELECT count(*) FROM fact.job_summary WHERE lifecycle_key = -1 AND job_key > 0));
END;
$$;

-- ── Refresh ─────────────────────────────────────────────────────────────────
-- Dimensions first, then facts (facts look up dimension keys). Called by the
-- loader at the end of each run, in one transaction.
--
-- The Paylocity side (employee, job hours) is all or nothing, as before: if it
-- fails, the refresh fails and the warehouse keeps its previous state.
--
-- Each Total ETO load runs in its own guarded block, so one of them failing
-- cannot stop the hours or any other load: that table keeps what it held, and
-- the reason comes back as {"error": "..."} under its name. The loader reports
-- those as a failed run (integration.batch, integration.job_health).
CREATE OR REPLACE FUNCTION integration.refresh_warehouse() RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    result jsonb := '{}';
    step   text;
    counts jsonb;
BEGIN
    result := result || jsonb_build_object('employee', dimension.load_employee());

    FOREACH step IN ARRAY ARRAY['dimension.load_customer', 'dimension.load_vendor', 'dimension.load_job',
                               'dimension.load_lifecycle'] LOOP
        BEGIN
            EXECUTE format('SELECT %s()', step) INTO counts;
        EXCEPTION WHEN OTHERS THEN
            counts := jsonb_build_object('error', SQLERRM);
        END;
        result := result || jsonb_build_object(replace(step, 'dimension.load_', ''), counts);
    END LOOP;

    result := result || jsonb_build_object('job_hours', fact.load_job_hours());

    FOREACH step IN ARRAY ARRAY['fact.load_part_purchase', 'fact.load_invoice', 'fact.load_job_milestone',
                               'fact.load_job_summary'] LOOP
        BEGIN
            EXECUTE format('SELECT %s()', step) INTO counts;
        EXCEPTION WHEN OTHERS THEN
            counts := jsonb_build_object('error', SQLERRM);
        END;
        result := result || jsonb_build_object(replace(step, 'fact.load_', ''), counts);
    END LOOP;

    RETURN result;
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
