import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// Service tokens for the tracker's API: how a caller that is not a signed-in person (a CI
// workflow, an AI connector, a script) proves who it is. Nothing here touches Next.js or the
// database, so the tests run it directly.
//
// Where tokens live. The server's .env holds TRACKER_API_TOKENS, a comma-separated list of
// `caller-name:sha256-of-the-token`. Only the hash is stored: reading .env does not give
// anyone a working token, and each caller has its own entry, so one can be withdrawn without
// disturbing the others. The token itself is shown once, by scripts/tracker/new-api-token.ts,
// and is kept by the caller (a GitHub Actions secret, a connector's own settings). Unset means
// no token is accepted at all.
//
// What a token may do. Read, and only on the paths listed in TOKEN_PATHS. It is not a person,
// so it has no project memberships: on those paths it reads every project, as ELT does. That
// is why the list is short and each path on it returns only what its callers need.

/** The API paths that accept a service token. Everything else needs a signed-in person. */
export const TOKEN_PATHS: readonly string[] = ["/api/tracker/search"];

const PREFIX = "sdctrk_";
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const HASH = /^[0-9a-f]{64}$/;

export interface TokenEntry {
  /** Who the token was issued to, e.g. "github-actions". Written to the server log on use. */
  caller: string;
  /** SHA-256 of the token, as lowercase hex. */
  hash: string;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** A new token and the line to add to TRACKER_API_TOKENS for it. */
export function newToken(caller: string): { token: string; entry: string } {
  if (!NAME.test(caller)) {
    throw new Error("A caller name is lowercase letters, digits and hyphens, up to 40 characters.");
  }
  const token = PREFIX + randomBytes(32).toString("base64url");
  return { token, entry: `${caller}:${sha256(token)}` };
}

/**
 * Reads TRACKER_API_TOKENS. An entry that is not `name:64-hex-characters` is left out, and so
 * is a second entry under a name already used, so a typing mistake can never widen access.
 */
export function parseTokenEntries(setting: string | undefined): TokenEntry[] {
  const entries: TokenEntry[] = [];
  for (const part of (setting ?? "").split(",")) {
    const [caller, hash, ...rest] = part.trim().split(":");
    if (!caller || !hash || rest.length > 0) continue;
    if (!NAME.test(caller) || !HASH.test(hash.toLowerCase())) continue;
    if (entries.some((e) => e.caller === caller)) continue;
    entries.push({ caller, hash: hash.toLowerCase() });
  }
  return entries;
}

/** The token in an `Authorization: Bearer ...` header, or null if the header is not one. */
export function bearerToken(authorization: string | null | undefined): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(authorization ?? "");
  return m ? m[1]! : null;
}

/** The caller a token belongs to, or null. Every entry is compared, in constant time. */
export function callerForToken(token: string, entries: TokenEntry[]): string | null {
  const presented = Buffer.from(sha256(token), "hex");
  let caller: string | null = null;
  for (const e of entries) {
    if (timingSafeEqual(presented, Buffer.from(e.hash, "hex"))) caller = e.caller;
  }
  return caller;
}

/** Whether a path is one a service token may be used on. */
export function acceptsServiceToken(pathname: string): boolean {
  return TOKEN_PATHS.includes(pathname.replace(/\/+$/, ""));
}

/**
 * For proxy.ts: a request with no browser session that should still reach its route handler,
 * because it carries a bearer token and is for a path that takes one. This does not check the
 * token. The route handler does (trackerApi in ./api.ts), and refuses it there if it is wrong.
 */
export function isServiceTokenRequest(method: string, pathname: string, authorization: string | null): boolean {
  return method === "GET" && acceptsServiceToken(pathname) && bearerToken(authorization) !== null;
}
