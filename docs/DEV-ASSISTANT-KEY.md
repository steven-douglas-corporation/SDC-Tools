# The tracker assistant's Anthropic key (shared dev key)

The Internal Projects assistant answers by calling Claude's API, which needs an API key. The call
runs only on the server (`apps/reports/src/modules/tracker/assistant/chat.ts`) and the key is read
from `ANTHROPIC_API_KEY`; it never reaches the browser. Without the key the panel simply does not
appear.

We use **one shared dev key**, not anyone's personal key, stored in **Azure Key Vault** and handed
out by identity — so "any SDC developer" maps to "anyone in the developers group." Nothing secret
ever goes in the repo: `.env` is gitignored, and the committed `.env.dev.example` holds only a
commented placeholder.

## For a developer: get the key onto your machine

One command, after a one-time `az login`:

```powershell
az login              # once per machine; opens a browser to sign in with your SDC account
npm run dev:secrets   # from apps/reports — pulls the key from Key Vault into your .env
npm run dev           # restart so it picks up the key
```

`npm run dev:secrets` (`apps/reports/scripts/dev-secrets.mjs`) reads the secret from Key Vault and
writes `ANTHROPIC_API_KEY` into `apps/reports/.env`. It never prints the key. If it says you lack
access, you are not in the developers group yet — ask an admin (below). The vault and secret names
default to SDC's dev vault and can be overridden with `AZURE_KEYVAULT_NAME` and
`ANTHROPIC_KEY_SECRET_NAME` for another environment.

Then open <http://localhost:4006/tracker>, sign in, and the **Ask the assistant** button appears.

## For an admin: one-time setup

1. **Anthropic Console** — create a dedicated **Dev workspace** with a **monthly spend limit**
   (e.g. $50–100) so a shared key cannot run up a surprise bill, then create one **API key** in it.
   This is the only step that mints the key.
2. **Azure Key Vault** — in SDC's tenant, in a vault such as `kv-sdc-dev`, add a secret named
   `anthropic-dev-api-key` with that key as its value.
3. **Access by group** — grant the Entra developers group the **Key Vault Secrets User** role on
   that secret (or the vault). Membership in the group is what lets a developer run
   `npm run dev:secrets`; removing someone from the group removes their access.
4. **CI (optional)** — for GitHub Actions, do **not** store the key as a GitHub secret. Let the
   workflow authenticate to Azure with **Entra workload-identity federation (OIDC)** and read the
   same secret from Key Vault at run time, so there is one source of truth and nothing secret in
   GitHub.

## Rotating the key

Create a new key in the Anthropic Dev workspace, update the Key Vault secret's value, and delete the
old Anthropic key. Developers re-run `npm run dev:secrets` to pick up the new value; the server
environment is updated the same way it was first set. Because the key lives only in Key Vault and in
each machine's gitignored `.env`, there is nothing to scrub from the repo.

## On a deployed server

Set `ANTHROPIC_API_KEY` once in that server's environment (ideally pulled from the same Key Vault).
The panel then appears for anyone with `tracker:view`, answering as them — no per-user setup.
