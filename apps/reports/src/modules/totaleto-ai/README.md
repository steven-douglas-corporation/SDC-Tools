# Total ETO for AI tools

The service behind the Total ETO extension for Claude
([`tools/totaleto`](../../../../../tools/totaleto/CLAUDE.md)). It answers read-only
questions about Total ETO as the person who is asking, under their Reports role.

This is ADR 0006's AI access rule applied to Total ETO: an assistant reaches data
through this app's endpoints, under the asking person's permissions, and never holds a
database login of its own.

## Endpoints

All under `/api/ai/totaleto`, outside the browser session (see the matcher in
`src/proxy.ts`); the caller is the extension, not a browser.

| Route | Sign-in | What it does |
| --- | --- | --- |
| `GET /tools` | none | Tool names, descriptions and argument schemas. No data. |
| `GET /me` | required | Who the service thinks is asking and what they may see. |
| `POST /call` | required | Runs one tool: `{ "tool": "...", "arguments": { ... } }`. |

Sign-in is a Microsoft Entra ID token in `Authorization: Bearer ...`, issued to the SDC
Tools app registration, the same token the Scheduler accepts from the desktop shell.

## How a call is decided

1. **Who.** The token is verified (`service/entra-id-token.ts`): signature against
   Microsoft's published keys, tenant, application, expiry. Its email must be an SDC
   address with an active Reports account. No account is created here.
2. **What they may see.** `service/access.ts` turns the Reports role into three answers:
   restricted figures or not, free-form query or not, and which SQL login to use.
3. **The statement.** `service/tools.ts` builds a fixed, parameterized statement. For a
   person who may not see them, sales price, margin and customer invoicing are left out
   of the statement; the payment schedule tool is refused.
4. **The run.** `service/run.ts` executes it under the chosen login, in a transaction
   that is always rolled back, capped at 1000 rows.

Each call writes one line to the server log: user id, role, login, tool, outcome, time.
Arguments are not logged.

## The two SQL logins

| Setting in `.env` | Purpose |
| --- | --- |
| `TOTALETO_AI_USER` / `TOTALETO_AI_PASSWORD` | Full read-only login. Required. |
| `TOTALETO_AI_RESTRICTED_USER` / `TOTALETO_AI_RESTRICTED_PASSWORD` | Read-only login that SQL Server denies the restricted figures. Optional. |
| `TOTALETO_AI_DOMAIN` | Only if the logins are domain accounts. |
| `AZURE_TENANT_ID` / `AZURE_CLIENT_ID` | The SDC Tools app registration. Must match the desktop shell's. |

These are separate from `TOTALETO_DB_USER`, this app's own Total ETO account for its
refresh jobs, so that what Claude can read is limited by its own login.

Without the restricted login, non-ELT people get the fixed tools and no free-form query,
because nothing but this code would stand between a free-form query and the restricted
figures. Once it is set (`tools/totaleto/sql/restricted-login.sql`), every non-ELT call
runs under it and the free-form query opens to them.

## Not following the module template in two places

- **No database of its own**, so no `db.ts` and no migrations. It reads Total ETO only.
- **No entry in `lib/permissions.ts`.** Access is the ELT rule in `service/access.ts`,
  the same rule as the Scheduler's `moneyAccess.js`. If "who sees sales price" ever
  needs to be set per role by an admin, that is where a permission key would go.

## Tests

`tests/totaleto-ai-*.test.ts`. The one to keep green is "no fixed tool selects sales
price, margin or customer invoicing for a non-ELT person": it checks every tool, so a
new tool that leaks a restricted column fails it.
