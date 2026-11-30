/* ============================================================================
   Total ETO: the restricted read-only login for AI tools
   ============================================================================

   WHAT THIS IS FOR
   The Total ETO service in SDC Reports (apps/reports/src/modules/totaleto-ai)
   runs queries for Claude under one of two SQL logins:

     full        every table and view, read-only. Used for the ELT role.
     restricted  the same, EXCEPT sales price, margin and customer invoicing.
                 Used for everyone else.

   Until the restricted login exists, non-ELT people get the fixed tools only
   and no free-form query. Creating it is what opens the free-form query to
   them, because SQL Server then refuses the restricted figures itself, however
   the query is written.

   WHO RUNS IT
   A SQL Server administrator, on the Total ETO server, in SSMS. Nothing in the
   SDC apps runs this file. It changes logins and permissions only: no table,
   view or row in the Total ETO database is altered.

   HOW TO RUN IT
   Step 1 creates the login. Step 2 PRINTS the DENY statements; read them, then
   run the printed text. Step 3 lists what a name search cannot find and a
   person has to check. Step 4 proves it worked. Run the steps one at a time.

   AFTER A TOTAL ETO UPGRADE
   Re-run steps 2 to 4. An upgrade can add views, and a new view is readable by
   the restricted login until it is denied.
   ============================================================================ */


/* ── Step 1: the login, its database user, and a role to hang the denies on ─── */

USE [master];
GO
-- Choose a long random password and store it where SDC keeps server credentials.
-- It goes into apps/reports/.env on the app server as
-- TOTALETO_AI_RESTRICTED_USER / TOTALETO_AI_RESTRICTED_PASSWORD and nowhere else.
CREATE LOGIN [TETO_ReadOnly_Restricted]
  WITH PASSWORD = N'<<< replace before running >>>', CHECK_POLICY = ON, CHECK_EXPIRATION = OFF;
GO

USE [SDC];
GO
CREATE USER [TETO_ReadOnly_Restricted] FOR LOGIN [TETO_ReadOnly_Restricted];
ALTER ROLE [db_datareader] ADD MEMBER [TETO_ReadOnly_Restricted];

-- The denies go on a role, not on the user, so a second restricted login later
-- (or a per-person Windows login) only needs adding to the role.
CREATE ROLE [teto_ai_restricted];
ALTER ROLE [teto_ai_restricted] ADD MEMBER [TETO_ReadOnly_Restricted];
GO


/* ── Step 2: generate the DENY statements ─────────────────────────────────────
   A DENY always wins over db_datareader's GRANT, and a column-level DENY on a
   view is checked against the view itself, so it holds even though the view and
   its tables have the same owner.

   Columns are found BY NAME. Supplier-side objects (accounts payable, purchase
   orders, receiving) are left alone on purpose: what SDC pays suppliers is cost,
   and cost is not restricted.

   This PRINTS statements. Read them, then copy the output into a new query
   window and run it. */

USE [SDC];
GO
SET NOCOUNT ON;

DECLARE @deny TABLE (line nvarchar(600), category nvarchar(40), obj sysname, col sysname);

INSERT INTO @deny (line, category, obj, col)
SELECT
  N'DENY SELECT ON OBJECT::' + QUOTENAME(s.name) + N'.' + QUOTENAME(o.name)
    + N'(' + QUOTENAME(c.name) + N') TO [teto_ai_restricted];',
  CASE WHEN c.name LIKE '%SalesPrice%' OR c.name LIKE '%Margin%' THEN N'sales price / margin'
       ELSE N'customer invoicing / terms' END,
  o.name, c.name
FROM sys.columns c
JOIN sys.objects o ON o.object_id = c.object_id
JOIN sys.schemas s ON s.schema_id = o.schema_id
JOIN sys.types   t ON t.user_type_id = c.user_type_id
WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0
  AND t.name IN ('decimal', 'numeric', 'money', 'smallmoney', 'float', 'real')
  AND (   c.name LIKE '%SalesPrice%' OR c.name LIKE '%Margin%'
       OR c.name LIKE '%Invoice%'    OR c.name LIKE '%Terms%' OR c.name LIKE '%CreditNote%')
  -- supplier side: kept readable
  AND o.name NOT LIKE 'tblAP%' AND o.name NOT LIKE 'vwAP%'
  AND o.name NOT LIKE '%Purchase%' AND o.name NOT LIKE '%Receiver%'
  AND o.name NOT LIKE '%Supplier%' AND o.name NOT LIKE '%PurchasedMaterials%';

-- Review list first...
SELECT category, obj AS [object], col AS [column] FROM @deny ORDER BY category, obj, col;

-- ...then the statements to run. (Messages tab in SSMS.)
DECLARE @line nvarchar(600);
DECLARE lines CURSOR LOCAL FAST_FORWARD FOR SELECT line FROM @deny ORDER BY obj, col;
OPEN lines;
FETCH NEXT FROM lines INTO @line;
WHILE @@FETCH_STATUS = 0 BEGIN PRINT @line; FETCH NEXT FROM lines INTO @line; END
CLOSE lines; DEALLOCATE lines;
GO


/* ── Step 3: what a name search cannot find ───────────────────────────────────
   A view can carry a restricted figure under another name (for example a
   computed "Total" or "Balance"). SQL Server records which views READ a
   restricted column, but not which output column it ends up in, so these need a
   person to look at each view's definition and either deny the column that
   carries the figure or deny the whole view:

       DENY SELECT ON OBJECT::[dbo].[<view>] TO [teto_ai_restricted];

   Functions and procedures that read a restricted column are listed too. The
   restricted login cannot EXECUTE anything, but an inline table function can be
   SELECTed from; deny those the same way. */

USE [SDC];
GO
WITH restricted_columns AS (
  SELECT c.object_id, c.column_id
  FROM sys.columns c
  JOIN sys.objects o ON o.object_id = c.object_id
  WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0
    AND (   c.name LIKE '%SalesPrice%' OR c.name LIKE '%Margin%'
         OR c.name LIKE '%Invoice%'    OR c.name LIKE '%Terms%' OR c.name LIKE '%CreditNote%')
    AND o.name NOT LIKE 'tblAP%' AND o.name NOT LIKE 'vwAP%'
    AND o.name NOT LIKE '%Purchase%' AND o.name NOT LIKE '%Receiver%'
    AND o.name NOT LIKE '%Supplier%' AND o.name NOT LIKE '%PurchasedMaterials%'
)
SELECT DISTINCT
  reader.type_desc                         AS [kind],
  SCHEMA_NAME(reader.schema_id)            AS [schema],
  reader.name                              AS [reads a restricted column],
  OBJECT_NAME(d.referenced_id)             AS [from],
  COL_NAME(d.referenced_id, d.referenced_minor_id) AS [column read],
  CASE WHEN EXISTS (SELECT 1 FROM restricted_columns rc WHERE rc.object_id = reader.object_id)
       THEN 'has a denied column; check for others'
       ELSE 'NO denied column: review this one first' END AS [status]
FROM sys.sql_expression_dependencies d
JOIN restricted_columns r ON r.object_id = d.referenced_id AND r.column_id = d.referenced_minor_id
JOIN sys.objects reader   ON reader.object_id = d.referencing_id
ORDER BY [status] DESC, [kind], [reads a restricted column];
GO


/* ── Step 4: prove it ─────────────────────────────────────────────────────────
   Each statement in the first group must FAIL with error 230 ("The SELECT
   permission was denied on the column..."). Each in the second must succeed. */

USE [SDC];
GO
EXECUTE AS USER = 'TETO_ReadOnly_Restricted';

-- must fail
BEGIN TRY SELECT TOP (1) SalesPrice FROM dbo.tblSpec;                         PRINT 'WRONG: tblSpec.SalesPrice is readable'; END TRY BEGIN CATCH PRINT 'ok, denied: tblSpec.SalesPrice'; END CATCH
BEGIN TRY SELECT TOP (1) SalesPrice FROM dbo.vwProjectActualsVSEstimates;     PRINT 'WRONG: project sales price is readable'; END TRY BEGIN CATCH PRINT 'ok, denied: vwProjectActualsVSEstimates.SalesPrice'; END CATCH
BEGIN TRY SELECT TOP (1) ActualMargin FROM dbo.vwProjectActualsVSEstimates;   PRINT 'WRONG: margin is readable'; END TRY BEGIN CATCH PRINT 'ok, denied: vwProjectActualsVSEstimates.ActualMargin'; END CATCH
BEGIN TRY SELECT TOP (1) * FROM dbo.vwPaymentSchedule;                        PRINT 'WRONG: payment schedule is readable in full'; END TRY BEGIN CATCH PRINT 'ok, denied: vwPaymentSchedule (select *)'; END CATCH

-- must succeed
BEGIN TRY SELECT TOP (1) ProjectID, ActTotalCost, ActEngHours FROM dbo.vwProjectActualsVSEstimates; PRINT 'ok, readable: project hours and cost'; END TRY BEGIN CATCH PRINT 'WRONG: hours and cost are blocked: ' + ERROR_MESSAGE(); END CATCH
BEGIN TRY SELECT TOP (1) PurchaseOrderID, PurchasePrice FROM dbo.tblPurchaseOrderDetails;           PRINT 'ok, readable: purchase order prices'; END TRY BEGIN CATCH PRINT 'WRONG: PO prices are blocked: ' + ERROR_MESSAGE(); END CATCH

REVERT;
GO


/* ── To undo everything ───────────────────────────────────────────────────────
   USE [SDC];
   ALTER ROLE [teto_ai_restricted] DROP MEMBER [TETO_ReadOnly_Restricted];
   DROP ROLE [teto_ai_restricted];        -- its denies go with it
   DROP USER [TETO_ReadOnly_Restricted];
   USE [master];
   DROP LOGIN [TETO_ReadOnly_Restricted];
   ───────────────────────────────────────────────────────────────────────────── */
