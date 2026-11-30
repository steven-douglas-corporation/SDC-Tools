// Pulls the shared Anthropic dev key from Azure Key Vault into apps/reports/.env, so a developer
// never copies a key by hand or commits one. Run it with: npm run dev:secrets
//
// It needs the Azure CLI (`az`) installed, `az login` done once, and your Entra account in the
// group that has "Key Vault Secrets User" on the secret. The key value is written only to the
// gitignored .env and is never printed. See docs/DEV-ASSISTANT-KEY.md for the one-time admin setup.
//
// Vault and secret names default to SDC's dev vault and can be overridden for another environment:
//   AZURE_KEYVAULT_NAME        (default: kv-sdc-dev)
//   ANTHROPIC_KEY_SECRET_NAME  (default: anthropic-dev-api-key)

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = join(appDir, ".env");
const examplePath = join(appDir, ".env.dev.example");

const VAULT = process.env.AZURE_KEYVAULT_NAME || "kv-sdc-dev";
const SECRET = process.env.ANTHROPIC_KEY_SECRET_NAME || "anthropic-dev-api-key";
// Azure resource names are letters, numbers and hyphens. Validate so the names can be used in a
// shell command safely (az is az.cmd on Windows, which needs shell resolution).
const NAME_RE = /^[A-Za-z0-9-]{1,127}$/;

function fail(message) {
  console.error(`\n[dev:secrets] ${message}\n`);
  process.exit(1);
}

if (!NAME_RE.test(VAULT)) fail(`Vault name "${VAULT}" is not a valid Azure name (letters, numbers, hyphens).`);
if (!NAME_RE.test(SECRET)) fail(`Secret name "${SECRET}" is not a valid Azure name (letters, numbers, hyphens).`);

function az(command) {
  return spawnSync(`az ${command}`, { shell: true, encoding: "utf8" });
}

function looksMissing(stderr) {
  const s = stderr.toLowerCase();
  return s.includes("not recognized") || s.includes("command not found") || s.includes("no such file");
}

// 1) Azure CLI present and signed in.
const who = az("account show --query user.name -o tsv");
if (who.status !== 0) {
  const stderr = who.stderr || "";
  if (looksMissing(stderr)) {
    fail("Azure CLI (az) is not installed. Install it from https://aka.ms/azcli, then run `az login`.");
  }
  const lower = stderr.toLowerCase();
  if (lower.includes("az login") || lower.includes("not logged in") || lower.includes("please run")) {
    fail("You are not signed in to Azure. Run `az login`, then run this again.");
  }
  fail(`Could not run the Azure CLI:\n${stderr || who.stdout || "unknown error"}`);
}
const user = (who.stdout || "").trim() || "your Azure account";

// 2) Read the secret. Do not echo its value anywhere.
const got = az(`keyvault secret show --vault-name ${VAULT} --name ${SECRET} --query value -o tsv`);
if (got.status !== 0) {
  const lower = (got.stderr || "").toLowerCase();
  if (lower.includes("forbidden") || lower.includes("does not have secrets get") || lower.includes("permission")) {
    fail(
      `Signed in as ${user}, but you cannot read "${SECRET}" in "${VAULT}".\n` +
        "Ask an admin to add you to the developers group that holds Key Vault Secrets User on it.",
    );
  }
  if (lower.includes("was not found") || lower.includes("notfound") || lower.includes("not found")) {
    fail(
      `"${SECRET}" or vault "${VAULT}" was not found. Check AZURE_KEYVAULT_NAME / ANTHROPIC_KEY_SECRET_NAME, ` +
        "or ask an admin whether the dev key is set up yet (docs/DEV-ASSISTANT-KEY.md).",
    );
  }
  fail(`Could not read the secret:\n${got.stderr || got.stdout || "unknown error"}`);
}
const key = (got.stdout || "").trim();
if (!key) fail("The secret came back empty. Ask an admin to check its value in Key Vault.");

// 3) Write ANTHROPIC_API_KEY into .env, creating it from the example the first time. .env is
//    gitignored, so the key stays on this machine.
if (!existsSync(envPath)) {
  if (existsSync(examplePath)) copyFileSync(examplePath, envPath);
  else writeFileSync(envPath, "");
}
let env = readFileSync(envPath, "utf8");
const line = `ANTHROPIC_API_KEY=${key}`;
if (/^ANTHROPIC_API_KEY=.*$/m.test(env)) {
  env = env.replace(/^ANTHROPIC_API_KEY=.*$/m, line);
} else {
  env = `${env.replace(/\s*$/, "")}\n\n# Pulled from Azure Key Vault by \`npm run dev:secrets\` — do not commit.\n${line}\n`;
}
writeFileSync(envPath, env);

console.log(`\n[dev:secrets] ANTHROPIC_API_KEY written to apps/reports/.env from ${VAULT}/${SECRET} (as ${user}).`);
console.log("[dev:secrets] Restart the dev server (npm run dev) so it picks up the key.\n");
