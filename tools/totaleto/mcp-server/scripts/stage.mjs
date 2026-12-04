// Prepares a folder to pack into the extension, with SDC's settings pre-filled.
//
// The Reports address and the two Microsoft IDs are not committed to this repository.
// They are read from the environment here and written as the install-time defaults, so
// the person installing clicks through without typing anything.
//
//   $env:SDC_REPORTS_URL = "http://<reports-server>:4006"
//   $env:AZURE_TENANT_ID = "<tenant id>"
//   $env:AZURE_CLIENT_ID = "<client id>"
//   npm run stage
//
// Then follow the two commands it prints.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "staged");

const settings = {
  reports_url: process.env.SDC_REPORTS_URL,
  azure_tenant_id: process.env.AZURE_TENANT_ID,
  azure_client_id: process.env.AZURE_CLIENT_ID,
};
const missing = Object.entries(settings).filter(([, v]) => !v).map(([k]) => k);
if (missing.length) {
  console.error(`Set SDC_REPORTS_URL, AZURE_TENANT_ID and AZURE_CLIENT_ID first (missing: ${missing.join(", ")}).`);
  process.exit(1);
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, "lib"), { recursive: true });
for (const file of ["index.js", "package.json", "package-lock.json"]) fs.copyFileSync(path.join(root, file), path.join(out, file));
for (const file of fs.readdirSync(path.join(root, "lib"))) fs.copyFileSync(path.join(root, "lib", file), path.join(out, "lib", file));

const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
for (const [key, value] of Object.entries(settings)) manifest.user_config[key].default = value;
fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

console.log(`Staged in ${out}. Now run:`);
console.log(`  npm install --omit=dev --prefix "${out}"`);
console.log(`  npx @anthropic-ai/dxt pack "${out}" "${path.join(root, "..", "totaleto-sdc.dxt")}"`);
