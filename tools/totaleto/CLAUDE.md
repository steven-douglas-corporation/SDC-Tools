# Total ETO tools for Claude

Read-only Total ETO data for Claude: projects, specs, costing, purchase orders,
receiving. Two parts:

- **The extension** in `mcp-server/`, installed in Claude Desktop on each person's PC.
  It signs the person in with Microsoft and forwards tool calls. It holds no SQL and no
  database login. See [`mcp-server/README.md`](mcp-server/README.md).
- **The service** in SDC Reports, `apps/reports/src/modules/totaleto-ai/`. It checks the
  sign-in, looks up the person's Reports role, and runs the query under a SQL login
  matched to that role. The tools, the SQL and the access rules all live there.

`sql/restricted-login.sql` creates the SQL login that keeps sales price, margin and
customer invoicing from everyone outside the ELT role. A SQL Server administrator runs
it by hand; nothing in the apps does.

## Rules for changing this

- **A new tool goes in the service**, in `service/tools.ts`, with a test showing which
  columns a non-ELT person is sent. Do not add SQL to the extension.
- **Restricted figures are left out of the statement**, not blanked afterwards. Mark the
  column `{ restricted: ... }` in the tool's column list.
- **Sales price, margin and customer invoicing are ELT-only** (decided 2026-11-30).
  Labor, material and PO costs are not restricted. The same line should hold in the
  Scheduler and Reports; change it everywhere or nowhere.
- **Do not put the Reports address, tenant ID or client ID in this repository.** They
  are supplied when the extension is built.

## History

Version 1 of the extension connected to SQL Server directly, with a shared login whose
password was entered on each PC, and before that (to 2026-09-22) with a password
hardcoded in `index.js`. Anyone who had it could read every figure in Total ETO
whatever their role. Version 2 (2026-11-30) replaced that with the sign-in and the
service above. If a copy of version 1 turns up on a machine, remove it and tell whoever
owns the `TETO_ReadOnly` login that its password should be changed.

## Not to be confused with

`SDC_Scheduler/mcp/sdc-db-server.mjs` also reaches Total ETO, as a side feature of the
Scheduler's own tool server, behind one shared token and with no per-person check. It is
a separate thing and is not covered by the access rules here.
