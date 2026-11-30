# Total ETO tools for Claude: the extension

A Claude Desktop extension that gives Claude read-only Total ETO data: projects, specs,
costing, purchase orders and receiving.

The extension is a forwarder. It holds **no SQL and no database login**. It signs the
person in with their SDC Microsoft account and passes each tool call to the Total ETO
service in SDC Reports, which decides what that person may see.

```
Claude Desktop ── stdio ──> this extension ── HTTP + Microsoft sign-in ──> SDC Reports ──> Total ETO
   (person's PC)              (person's PC)                              /api/ai/totaleto    (SQL Server)
```

The service is [`apps/reports/src/modules/totaleto-ai`](../../../apps/reports/src/modules/totaleto-ai/README.md).
That is where the tools, the SQL and the access rules live. Adding or changing a tool is
a change there; nobody has to reinstall the extension, because it reads the tool list
from the service each time Claude starts.

## What a person sees

Access follows the person's **SDC Reports role**:

| | ELT role | Everyone else |
| --- | --- | --- |
| Projects, specs, hours, labor and material cost, POs, receipts | Yes | Yes |
| Sales price, margin, customer invoicing | Yes | No |
| Free-form query (`query_sdc`) | Yes | Only once the restricted SQL login exists |

A person with no SDC Reports account is refused and told to open SDC Reports once.
`total_eto_access` tells a person who they are signed in as and what they may see.

## Signing in

On the first tool call a browser window opens for Microsoft sign-in, the same sign-in
the SDC Tools desktop app uses (same app registration, no new one). After that the
sign-in is remembered in the person's Windows profile
(`%APPDATA%\SDC\totaleto-extension\sign-in-cache.json`) and renewed silently.

That file is not a database credential, but whoever holds it can sign in to SDC's own
apps as that person until it expires. It is stored the way the desktop app stores its
own. Delete it to sign out.

## Build

The Reports address and the two Microsoft IDs are not in this repository. Supply them
when building, and they become the pre-filled install settings:

```powershell
$env:SDC_REPORTS_URL = "http://<reports-server>:4006"
$env:AZURE_TENANT_ID = "<tenant id>"
$env:AZURE_CLIENT_ID = "<client id>"
npm run stage
```

`stage` prints the two commands that finish the job (install dependencies into the
staged folder, then pack it into `../totaleto-sdc.dxt`). The staged folder and the packed
file are not committed.

## Install

An Owner uploads the packed file once (Claude Desktop: Settings → Extensions) so the
team can install it in one click, or a person installs it from the file. The three
settings arrive pre-filled.

**Remove the old version first.** Version 1 asked for a SQL login and password and kept
them on the PC. After everyone has moved to version 2, the password of the SQL login
that version 1 used should be changed, since copies of it remain on those PCs.

## Test

```powershell
npm install
npm test
```

To watch it talk to a running SDC Reports without Claude:

```powershell
$env:SDC_REPORTS_URL = "http://localhost:4006"
$env:AZURE_TENANT_ID = "<tenant id>"
$env:AZURE_CLIENT_ID = "<client id>"
node index.js
```

It waits on stdio with no output; that is correct for an MCP stdio server. Messages
about problems go to stderr, never stdout.

## Known limits

- **Traffic to SDC Reports is not encrypted** while Reports is served over plain HTTP
  inside the SDC network. The sign-in token and the query results cross the network in
  the clear. This is the same position as every other SDC app today and is closed by the
  HTTPS work in the platform plan (docs/PLATFORM-CONVERSION.md, F-11), not here.
- The extension needs to reach SDC Reports, so it works on the SDC network or VPN only.
