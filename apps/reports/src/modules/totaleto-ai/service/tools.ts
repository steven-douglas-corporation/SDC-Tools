// The Total ETO tools Claude can call, and the SQL each one runs.
//
// Pure: no database, no Next.js. Each tool turns its arguments into one fixed,
// parameterized statement, so `tsx --test` can check exactly which columns a given
// person is sent.
//
// ── What is restricted ───────────────────────────────────────────────────────────────
// Sales price, margin and customer invoicing are for the ELT role only (decided
// 2026-11-30). Invoicing goes with sales price because the invoiced amounts add up to
// it. Labor, material and purchase-order costs are not restricted: cost alone does not
// reveal the sales price, and Purchasing works in PO values.
//
// A restricted column is LEFT OUT of the statement for everyone else rather than
// blanked afterwards, so the figure never leaves SQL Server. A tool whose whole purpose
// is restricted (the payment schedule) is refused outright.

export type ToolAccess = {
  /** True for the ELT role: sales price, margin and customer invoicing are included. */
  seesRestricted: boolean;
  /** True when this person may run the free-form query tool. */
  mayRunAdHoc: boolean;
};

export type SqlInput = { name: string; type: "int" | "nvarchar"; value: number | string };
export type BuiltQuery = { sql: string; inputs: SqlInput[] };

export type ToolDefinition = {
  name: string;
  description: string;
  /** JSON Schema for the arguments, as the MCP tool list publishes it. */
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  /** "elt": refused for everyone else. "adhoc": needs ToolAccess.mayRunAdHoc. */
  requires?: "elt" | "adhoc";
};

export class ToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolInputError";
  }
}

export class ToolRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolRefusedError";
  }
}

type Args = Record<string, unknown>;

function optionalInt(args: Args, key: string): number | null {
  const v = args[key];
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 2_000_000_000) {
    throw new ToolInputError(`${key} must be a whole number.`);
  }
  return n;
}

function requiredInt(args: Args, key: string): number {
  const n = optionalInt(args, key);
  if (n === null) throw new ToolInputError(`${key} is required.`);
  return n;
}

function clampedInt(args: Args, key: string, fallback: number, min: number, max: number): number {
  const n = optionalInt(args, key);
  return Math.min(Math.max(min, n ?? fallback), max);
}

function optionalBool(args: Args, key: string, fallback: boolean): boolean {
  const v = args[key];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") throw new ToolInputError(`${key} must be true or false.`);
  return v;
}

/** Joins the column lines that apply, dropping the restricted ones for people who may not see them. */
function columns(access: ToolAccess, lines: Array<string | { restricted: string }>): string {
  return lines
    .filter((l) => typeof l === "string" || access.seesRestricted)
    .map((l) => (typeof l === "string" ? l : l.restricted))
    .join(",\n        ");
}

const PROJECT_STATUSES = ["Sold", "Proposal", "Quoted", "Dead", "Lost"] as const;

export const TOOLS: ToolDefinition[] = [
  {
    name: "list_active_projects",
    description:
      "List projects with customer, delivery date, sales person and manager. Defaults to active (Sold) projects, soonest delivery first.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: [...PROJECT_STATUSES], description: "Project status (default: Sold = active jobs)" },
        limit: { type: "number", description: "Max rows (default 100, max 500)" },
      },
    },
  },
  {
    name: "get_project_costing",
    description:
      "Actuals versus estimates for a project: labor hours, labor cost, materials and total cost. Sales price and margin are included for the ELT role only. Pass project_id for one job; omit it to compare active jobs.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "number", description: "The project/job ID (recommended)" },
        limit: { type: "number", description: "Max rows when no project_id is given (default 50, max 300)" },
      },
    },
  },
  {
    name: "get_project_specs",
    description:
      "The specs (sections/machines) on a project: description, engineer, build location, scheduled dates and percent complete. Sales price and invoiced-to-date are included for the ELT role only.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "number", description: "The project/job ID" },
        active_only: { type: "boolean", description: "Only active, non-archived specs (default true)" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "get_spec_costing",
    description:
      "Actual cost by spec for a project: labor hours and dollars, purchased materials, inventory pulls and total cost. Margin is included for the ELT role only.",
    inputSchema: {
      type: "object",
      properties: { project_id: { type: "number", description: "The project/job ID" } },
      required: ["project_id"],
    },
  },
  {
    name: "get_payment_schedule",
    description:
      "ELT role only. Customer invoicing and payment schedule: sales price, invoiced, to be invoiced and outstanding terms. Pass project_id for one job; omit it to see the jobs with the most outstanding.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "number", description: "The project/job ID (recommended)" },
        limit: { type: "number", description: "Max rows when no project_id is given (default 50, max 300)" },
      },
    },
    requires: "elt",
  },
  {
    name: "get_open_purchase_orders",
    description:
      "Open purchase orders: supplier, part, quantity ordered versus received, date required and outstanding value. Soonest due first.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "number", description: "Filter by project/job ID" },
        overdue_only: { type: "boolean", description: "Only POs whose date required has passed" },
        limit: { type: "number", description: "Max rows (default 200, max 1000)" },
      },
    },
  },
  {
    name: "get_receiver_log",
    description:
      "Recent purchase order receipts: what arrived, when, from which supplier and against which job and spec. Defaults to the last 14 days.",
    inputSchema: {
      type: "object",
      properties: {
        days: { type: "number", description: "How many days back (default 14, max 365)" },
        project_id: { type: "number", description: "Filter by project/job ID" },
        limit: { type: "number", description: "Max rows (default 200, max 1000)" },
      },
    },
  },
  {
    name: "get_unpaid_amounts",
    description:
      "Purchase orders the supplier has not yet fully invoiced: money still owed to suppliers. Largest outstanding first.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "number", description: "Filter by project/job ID" },
        limit: { type: "number", description: "Max rows (default 100, max 500)" },
      },
    },
  },
  {
    name: "query_sdc",
    description:
      "Run one read-only SQL SELECT/WITH statement against the Total ETO database. Use only when no other tool covers the need. Not available to every role.",
    inputSchema: {
      type: "object",
      properties: { sql: { type: "string", description: "The SELECT statement to run" } },
      required: ["sql"],
    },
    requires: "adhoc",
  },
];

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

export function findTool(name: string): ToolDefinition | null {
  return BY_NAME.get(name) ?? null;
}

/** Why this person may not call this tool, or null when they may. */
export function refusalFor(tool: ToolDefinition, access: ToolAccess): string | null {
  if (tool.requires === "elt" && !access.seesRestricted) {
    return `${tool.name} returns sales price and customer invoicing, which are limited to the ELT role.`;
  }
  if (tool.requires === "adhoc" && !access.mayRunAdHoc) {
    return (
      "The free-form query tool is limited to the ELT role for now. " +
      "Use the other Total ETO tools, or ask for a new one if they do not cover what you need."
    );
  }
  return null;
}

/**
 * The statement a fixed tool runs for this person. Throws ToolRefusedError when they may
 * not call it and ToolInputError when the arguments are wrong. query_sdc is not built
 * here: its statement comes from the caller and goes through query-guard.ts.
 */
export function buildToolQuery(name: string, rawArgs: unknown, access: ToolAccess): BuiltQuery {
  const tool = findTool(name);
  if (!tool || tool.requires === "adhoc") throw new ToolInputError(`Unknown tool "${name}".`);
  const refusal = refusalFor(tool, access);
  if (refusal) throw new ToolRefusedError(refusal);
  const args: Args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Args) : {};

  switch (name) {
    case "list_active_projects": {
      const status = args.status === undefined || args.status === null ? "Sold" : args.status;
      if (typeof status !== "string" || !(PROJECT_STATUSES as readonly string[]).includes(status)) {
        throw new ToolInputError(`status must be one of ${PROJECT_STATUSES.join(", ")}.`);
      }
      return {
        sql: `
      SELECT TOP (@top)
        P.ProjectID AS [Job ID],
        P.PDescription AS [Description],
        P.CName AS [Customer],
        P.CompanyCity AS [City],
        P.PStatus AS [Status],
        P.SalesPerson AS [Sales Person],
        P.Manager AS [Manager],
        CONVERT(date, P.PDelivery) AS [Delivery Date],
        P.PercentComplete AS [% Complete],
        P.PSaleCurr AS [Currency]
      FROM vwProjects P WITH(NOLOCK)
      WHERE P.PStatus = @status
      ORDER BY P.PDelivery ASC`,
        inputs: [
          { name: "top", type: "int", value: clampedInt(args, "limit", 100, 1, 500) },
          { name: "status", type: "nvarchar", value: status },
        ],
      };
    }

    case "get_project_costing": {
      const projectId = optionalInt(args, "project_id");
      const inputs: SqlInput[] = [{ name: "top", type: "int", value: projectId !== null ? 1 : clampedInt(args, "limit", 50, 1, 300) }];
      if (projectId !== null) inputs.push({ name: "projectId", type: "int", value: projectId });
      return {
        sql: `
      SELECT TOP (@top)
        ${columns(access, [
          "C.ProjectID AS [Job ID]",
          "C.PDescription AS [Description]",
          "C.CompanyCity AS [Customer City]",
          "C.EstEngHours AS [Est Eng Hrs]",
          "C.ActEngHours AS [Act Eng Hrs]",
          "C.EstMfgHours AS [Est Mfg Hrs]",
          "C.ActMfgHours AS [Act Mfg Hrs]",
          "C.EstAdminHours AS [Est Admin Hrs]",
          "C.ActAdminHours AS [Act Admin Hrs]",
          "C.EngEstimateExtended AS [Est Eng Labor $]",
          "C.ActEngLabor AS [Act Eng Labor $]",
          "C.MfgEstimateExtended AS [Est Mfg Labor $]",
          "C.ActMfgLabor AS [Act Mfg Labor $]",
          "C.EstTotalMaterials AS [Est Materials $]",
          "C.ActTotalMaterials AS [Act Materials $]",
          "C.ExtendedEstimate AS [Total Estimate $]",
          "C.ActTotalCost AS [Total Actual Cost $]",
          { restricted: "C.SalesPrice AS [Sales Price $]" },
          { restricted: "C.BudgetMargin AS [Budget Margin %]" },
          { restricted: "C.ActualMargin AS [Actual Margin %]" },
        ])}
      FROM vwProjectActualsVSEstimates C WITH(NOLOCK)
      WHERE C.ProjectID IN (SELECT ProjectID FROM tblProjects WITH(NOLOCK) WHERE PStatus = 'Sold')
        ${projectId !== null ? "AND C.ProjectID = @projectId" : ""}
      ORDER BY ${access.seesRestricted ? "C.ActualMargin ASC" : "C.ProjectID DESC"}`,
        inputs,
      };
    }

    case "get_project_specs": {
      const activeOnly = optionalBool(args, "active_only", true);
      return {
        sql: `
      SELECT
        ${columns(access, [
          "S.ProjectID AS [Job ID]",
          "S.SpecID AS [Spec ID]",
          "S.SDescription AS [Description]",
          "S.SQuantity AS [Qty]",
          "S.MachineTypeName AS [Machine Type]",
          "S.EngineerFullName AS [Engineer]",
          "S.BuildLocationDescription AS [Build Location]",
          "CONVERT(date, S.BudgetEngRelease) AS [Eng Release Date]",
          "CONVERT(date, S.BudgetMfgRelease) AS [Mfg Release Date]",
          "CONVERT(date, S.BudgetShipRelease) AS [Ship Date]",
          "S.PercentComplete AS [% Complete]",
          { restricted: "S.SalesPrice AS [Sales Price $]" },
          { restricted: "S.SAmountInvoicedtoDate AS [Invoiced to Date $]" },
          "S.SFinalBillingComplete AS [Billing Complete]",
        ])}
      FROM vwSpec S WITH(NOLOCK)
      WHERE S.ProjectID = @projectId
        ${activeOnly ? "AND S.SActive = 1 AND S.Archived = 0" : ""}
      ORDER BY S.SpecID ASC`,
        inputs: [{ name: "projectId", type: "int", value: requiredInt(args, "project_id") }],
      };
    }

    case "get_spec_costing":
      return {
        sql: `
      SELECT
        ${columns(access, [
          "C.ProjectID AS [Job ID]",
          "C.SpecID AS [Spec ID]",
          "S.SDescription AS [Spec Name]",
          "C.EngHours AS [Eng Hours]",
          "C.MFGHours AS [Mfg Hours]",
          "C.AdminHours AS [Admin Hours]",
          "C.TotalHours AS [Total Hours]",
          "C.EngLabor AS [Eng Labor $]",
          "C.MFGLabor AS [Mfg Labor $]",
          "C.AdminLabor AS [Admin Labor $]",
          "C.TotalLabor AS [Total Labor $]",
          "C.TotalPurchasedMaterials AS [Purchased Materials $]",
          "C.TotalInventoryPulls AS [Inventory Pulls $]",
          "C.TotalExtraCosts AS [Extra Costs $]",
          "C.TotalMaterials AS [Total Materials $]",
          "C.TotalCost AS [Total Cost $]",
          { restricted: "C.Margin AS [Margin %]" },
        ])}
      FROM vwCostingSummed_BySpecID C WITH(NOLOCK)
      LEFT JOIN vwSpec S WITH(NOLOCK) ON S.ProjectID = C.ProjectID AND S.SpecID = C.SpecID
      WHERE C.ProjectID = @projectId
      ORDER BY C.TotalCost DESC`,
        inputs: [{ name: "projectId", type: "int", value: requiredInt(args, "project_id") }],
      };

    case "get_payment_schedule": {
      const projectId = optionalInt(args, "project_id");
      const inputs: SqlInput[] = [{ name: "top", type: "int", value: projectId !== null ? 1 : clampedInt(args, "limit", 50, 1, 300) }];
      if (projectId !== null) inputs.push({ name: "projectId", type: "int", value: projectId });
      return {
        sql: `
      SELECT TOP (@top)
        PS.ProjectID AS [Job ID],
        P.PDescription AS [Description],
        P.CName AS [Customer],
        PS.PSaleCurr AS [Currency],
        PS.SalesPrice AS [Sales Price $],
        PS.ProjectEstimate AS [Total Estimate $],
        PS.Invoiced AS [Total Invoiced $],
        PS.ToBeInvoiced AS [To Be Invoiced $],
        PS.TermsTotal AS [Terms Total $],
        PS.OutstandingTermsAmount AS [Outstanding Terms $],
        PS.CreditNotesTotal AS [Credit Notes $]
      FROM vwPaymentSchedule PS WITH(NOLOCK)
      INNER JOIN vwProjects P WITH(NOLOCK) ON P.ProjectID = PS.ProjectID
      WHERE PS.ProjectID IN (SELECT ProjectID FROM tblProjects WITH(NOLOCK) WHERE PStatus = 'Sold')
        ${projectId !== null ? "AND PS.ProjectID = @projectId" : ""}
      ORDER BY PS.OutstandingTermsAmount DESC`,
        inputs,
      };
    }

    case "get_open_purchase_orders": {
      const projectId = optionalInt(args, "project_id");
      const overdueOnly = optionalBool(args, "overdue_only", false);
      const inputs: SqlInput[] = [{ name: "top", type: "int", value: clampedInt(args, "limit", 200, 1, 1000) }];
      if (projectId !== null) inputs.push({ name: "projectId", type: "int", value: projectId });
      return {
        sql: `
      SELECT TOP (@top)
        POD.PurchaseOrderID AS [PO Number],
        POH.CName AS [Supplier],
        POD.ProjectID AS [Job ID],
        POD.SpecID AS [Spec ID],
        POD.ItemCompanyID AS [Part Number],
        POD.PurchaseSupplierDescription AS [Supplier Description],
        POD.ItemDescription AS [Internal Description],
        POD.PurchaseQty AS [Qty Ordered],
        ISNULL(POD.Received, 0) AS [Qty Received],
        POD.PurchaseQty - ISNULL(POD.Received, 0) AS [Qty Outstanding],
        POD.PurchasePrice AS [Unit Price $],
        (POD.PurchaseQty - ISNULL(POD.Received, 0)) * POD.PurchasePrice AS [Outstanding Value $],
        CONVERT(date, POH.PurchaseDate) AS [PO Date],
        CONVERT(date, POD.DateRequired) AS [Date Required]
      FROM vwPurchaseOrderDetails POD WITH(NOLOCK)
      INNER JOIN vwPurchaseOrderHeader POH WITH(NOLOCK) ON POH.PurchaseOrderID = POD.PurchaseOrderID
      WHERE POH.PurchaseActive = 1
        AND POD.Archived = 0
        AND POD.PurchaseQty > ISNULL(POD.Received, 0)
        ${projectId !== null ? "AND POD.ProjectID = @projectId" : ""}
        ${overdueOnly ? "AND POD.DateRequired < GETDATE()" : ""}
      ORDER BY POD.DateRequired ASC`,
        inputs,
      };
    }

    case "get_receiver_log": {
      const projectId = optionalInt(args, "project_id");
      const inputs: SqlInput[] = [
        { name: "top", type: "int", value: clampedInt(args, "limit", 200, 1, 1000) },
        { name: "days", type: "int", value: clampedInt(args, "days", 14, 1, 365) },
      ];
      if (projectId !== null) inputs.push({ name: "projectId", type: "int", value: projectId });
      return {
        sql: `
      SELECT TOP (@top)
        RL.PurchaseOrderID AS [PO Number],
        RL.Supplier AS [Supplier],
        RL.ProjectID AS [Job ID],
        RL.SpecID AS [Spec ID],
        RL.ItemCompanyID AS [Part Number],
        RL.ItemDescription AS [Description],
        RL.QtyReceived AS [Qty Received],
        RL.PurchasePrice AS [Unit Price $],
        RL.QtyReceived * RL.PurchasePrice AS [Received Value $],
        CONVERT(date, RL.Date) AS [Received Date],
        RL.PackingSlipNumber AS [Packing Slip]
      FROM vwReceiverLog RL WITH(NOLOCK)
      WHERE RL.Date >= DATEADD(day, -@days, GETDATE())
        ${projectId !== null ? "AND RL.ProjectID = @projectId" : ""}
      ORDER BY RL.Date DESC`,
        inputs,
      };
    }

    case "get_unpaid_amounts": {
      const projectId = optionalInt(args, "project_id");
      const inputs: SqlInput[] = [{ name: "top", type: "int", value: clampedInt(args, "limit", 100, 1, 500) }];
      if (projectId !== null) inputs.push({ name: "projectId", type: "int", value: projectId });
      return {
        sql: `
      SELECT TOP (@top)
        P.ProjectID AS [Job ID],
        POD.SpecID AS [Spec ID],
        S.SDescription AS [Spec Name],
        tblEngItemMaster.ItemCompanyID AS [Part Number],
        tblEngItemMaster.ItemDescription AS [Description],
        SUPP.cname AS [Supplier],
        CAST(POH.PurchaseOrderID AS NVARCHAR(50)) AS [PO Number],
        POD.PurchaseQty AS [Quantity],
        POD.PurchasePrice AS [Unit Price $],
        POD.PurchaseQty * POD.PurchasePrice AS [Total PO Value $],
        ISNULL(INVOICED.TotalInvoicedAmount, 0) AS [Invoiced Amount $],
        (POD.PurchaseQty * POD.PurchasePrice) - ISNULL(INVOICED.TotalInvoicedAmount, 0) AS [Outstanding Amount $],
        CONVERT(date, POH.PurchaseDate) AS [Purchase Date]
      FROM tblPurchaseOrderHeader POH WITH(NOLOCK)
        INNER JOIN tblPurchaseOrderDetails POD WITH(NOLOCK) ON POH.PurchaseOrderID = POD.PurchaseOrderID
        LEFT JOIN tblSpec S WITH(NOLOCK) ON S.SpecID = POD.SpecID AND S.ProjectID = POD.ProjectID
        LEFT JOIN tblProjects P WITH(NOLOCK) ON S.ProjectID = P.ProjectID
        LEFT JOIN tblEngItemMaster WITH(NOLOCK) ON POD.ItemID = tblEngItemMaster.ItemID
        INNER JOIN udfCompanyRetrieveDisplayNames(DEFAULT) SUPP ON POH.PurchaseSupplierID = SUPP.CompanyID
        LEFT JOIN (
          SELECT APDD.PurchaseDetailID,
            SUM(APDocQty * APDocUnitPrice * (1 - APDocItemPctDisc) * APDocCurrRate) AS TotalInvoicedAmount
          FROM tblAPDocumentDetails APDD WITH(NOLOCK)
            INNER JOIN tblAPBatchDocument APBD WITH(NOLOCK) ON APBD.APDocID = APDD.APDocID
          WHERE BatchEntryTypeID NOT IN (2, 3) AND APDD.PurchaseDetailID IS NOT NULL
          GROUP BY APDD.PurchaseDetailID
        ) INVOICED ON POD.PurchaseDetailID = INVOICED.PurchaseDetailID
      WHERE (POD.PurchaseQty * POD.PurchasePrice) > ISNULL(INVOICED.TotalInvoicedAmount, 0)
        ${projectId !== null ? "AND P.ProjectID = @projectId" : ""}
      ORDER BY [Outstanding Amount $] DESC`,
        inputs,
      };
    }

    default:
      throw new ToolInputError(`Unknown tool "${name}".`);
  }
}
