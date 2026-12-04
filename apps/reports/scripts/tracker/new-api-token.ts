// Makes a service token for the tracker's API (src/modules/tracker/api-token.ts).
//
//   npx tsx scripts/tracker/new-api-token.ts github-actions
//
// Prints the token once, for whoever will call the API, and the entry to add to
// TRACKER_API_TOKENS in the server's .env. Nothing is saved: the server only ever holds the hash.
import { newToken } from "../../src/modules/tracker/api-token";

const caller = process.argv[2];
if (!caller) {
  console.error("Say who the token is for, e.g.: npx tsx scripts/tracker/new-api-token.ts github-actions");
  process.exit(1);
}
try {
  const { token, entry } = newToken(caller);
  console.log(`Token for the caller (shown once, store it as a secret):\n  ${token}\n`);
  console.log(`Add to TRACKER_API_TOKENS in the server's .env (comma-separated), then restart the app:\n  ${entry}`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
