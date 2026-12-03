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

## Identity federation (no stored key at all)

The shared Key Vault key above is the right fit for developer laptops. For **CI and the deployed
server** — non-interactive workloads that have a real machine identity — there is a stronger option:
**workload identity federation (WIF)**, where the workload proves who it is with a short-lived
identity token and Anthropic exchanges it for access. There is then no long-lived Anthropic key to
store, hand out or rotate anywhere.

Nothing in the app changes. `assistant/chat.ts` constructs `new Anthropic()` with no explicit key, so
the SDK resolves credentials from the environment: it uses `ANTHROPIC_API_KEY` if one is set, and
otherwise auto-detects WIF. Adopting federation is a config change, not a code change.

### How the SDK picks up WIF

The SDK auto-detects federation when **all** of these are set, then exchanges the token at
`/v1/oauth/token` and auto-refreshes it:

| Variable                       | What it is                                                                 |
| ------------------------------ | -------------------------------------------------------------------------- |
| `ANTHROPIC_FEDERATION_RULE_ID` | the federation rule you create (step 1 below)                              |
| `ANTHROPIC_ORGANIZATION_ID`    | SDC's Anthropic organization id                                            |
| `ANTHROPIC_IDENTITY_TOKEN_FILE`| path to the OIDC token file the platform writes (or `ANTHROPIC_IDENTITY_TOKEN` for the raw value) |
| `ANTHROPIC_WORKSPACE_ID`       | only if the rule spans more than one workspace; optional for a single-workspace rule |

Note: a set `ANTHROPIC_API_KEY` (or `ANTHROPIC_AUTH_TOKEN`, or `ANTHROPIC_PROFILE`) **outranks** WIF,
even when empty on some SDK versions. On a federated runner, leave all three unset.

### 1. Create the federation rule (admin, one-time)

This is the step that establishes trust, and it needs an **Admin API key** (`sk-ant-admin…`) or an
`org:admin` token — a normal workspace key is rejected. In the Anthropic Console (or via the Admin
API / `ant beta:organization`):

1. Register a **federation issuer** for GitHub's OIDC provider — issuer
   `https://token.actions.githubusercontent.com`.
2. Create a **federation rule** targeting a **service account**, and match on the repository claims —
   `repository = steven-douglas-corporation/SDC-Tools`, `repository_owner_id = 328777858`,
   `event_name = push` — which are exact and rename-immune.
   **Subject-claim gotcha:** SDC's GitHub org customizes the OIDC subject to embed numeric IDs, so a
   token's `sub` is `repo:steven-douglas-corporation@328777858/SDC-Tools@1368574859:ref:…`, not the
   default `repo:…/SDC-Tools:…`. The rule's **Subject prefix** must use that `@`-id format (or be
   broadened and backed by the claims above), or the token is rejected (a 401, shown as a subject
   mismatch in the Console's **Authentication events**).
3. Add the service account to the **Dev workspace** as `workspace:developer` (Service accounts →
   Workspaces) — a rule only grants a workspace the account is a member of, or requests 401.
4. Note the returned **rule id** and SDC's **organization id** — these become
   `ANTHROPIC_FEDERATION_RULE_ID` and `ANTHROPIC_ORGANIZATION_ID`.

### 2. GitHub Actions workflow (OIDC → Anthropic)

Give the job `id-token: write`, mint the OIDC token with **`audience: https://api.anthropic.com`**
(the fixed value Anthropic's token endpoint requires — no path, no trailing slash), write it to a
file, point the SDK at it, and leave `ANTHROPIC_API_KEY` unset. This block is verified end-to-end
(2026-12-02):

```yaml
permissions:
  id-token: write   # lets the job mint an OIDC token
  contents: read

jobs:
  assistant-check:
    runs-on: ubuntu-latest
    env:
      ANTHROPIC_ORGANIZATION_ID: ${{ vars.ANTHROPIC_ORGANIZATION_ID }}
      ANTHROPIC_FEDERATION_RULE_ID: ${{ vars.ANTHROPIC_FEDERATION_RULE_ID }}
      OIDC_AUDIENCE: https://api.anthropic.com   # fixed; Anthropic validates the token's aud against this
    steps:
      - uses: actions/checkout@v4
      - name: Mint Anthropic OIDC token
        run: |
          TOKEN_FILE="$RUNNER_TEMP/anthropic-oidc.jwt"
          curl -sS -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
            "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=$OIDC_AUDIENCE" \
            | jq -r '.value' > "$TOKEN_FILE"
          echo "ANTHROPIC_IDENTITY_TOKEN_FILE=$TOKEN_FILE" >> "$GITHUB_ENV"
      # No ANTHROPIC_API_KEY — the SDK uses WIF from the three vars above.
      - run: npm run <whatever exercises the assistant>
        working-directory: apps/reports
```

Notes learned wiring this up:

- Set `ANTHROPIC_ORGANIZATION_ID` and `ANTHROPIC_FEDERATION_RULE_ID` as repo/environment
  **variables** — they only name a rule and an org, so they are not secrets.
- Write `ANTHROPIC_IDENTITY_TOKEN_FILE` **in the step** via `$GITHUB_ENV`, not job-level `env`:
  `${{ runner.temp }}` is not available in job-level `env` and makes the workflow fail to parse.
- GitHub OIDC tokens are **single-use** (they carry `jti`), so mint a fresh one per run.

### 3. The deployed server

Two ways, pick one:

- **Key Vault (simplest):** keep `ANTHROPIC_API_KEY` set from Key Vault, as in the section above.
- **Federation:** if the host has a machine identity that can issue an OIDC token (e.g. an Azure
  managed identity / Entra federated token written to a file), register that issuer as a second
  federation rule and set the same three env vars instead of the key. Same zero-code-change story.

Start with the Key Vault shared key everywhere; move CI and the server to federation when you want to
retire the stored key.
