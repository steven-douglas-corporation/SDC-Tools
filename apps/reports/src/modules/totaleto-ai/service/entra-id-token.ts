import { createPublicKey, verify as verifySignature, type JsonWebKey } from "node:crypto";

// Checks a Microsoft Entra ID token: the proof of "who is asking" that the Total ETO
// extension sends with every request.
//
// The same check SDC_Scheduler/lib/entraVerify.js makes for the desktop shell's sign-in,
// against the same app registration (AZURE_TENANT_ID / AZURE_CLIENT_ID), so no second
// registration is needed. Written on node:crypto rather than a JWT library so this app
// takes no new dependency for one signature check.
//
// Pure apart from the key fetch, which is injected: `tsx --test` runs this directly.

export type EntraConfig = { tenantId: string; clientId: string };

export type EntraClaims = {
  /** The signed-in person's address, lowercased. */
  email: string;
  /** Entra's stable id for the person, for the request log. */
  oid: string | null;
  name: string | null;
};

export class EntraTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EntraTokenError";
  }
}

export type Jwk = JsonWebKey & { kid?: string };
export type JwksFetcher = (tenantId: string) => Promise<Jwk[]>;

/** Seconds of clock difference tolerated between this server and Microsoft. */
const CLOCK_SKEW_S = 120;
/** An ID token is a few kilobytes; anything far larger is not one. */
export const MAX_TOKEN_CHARS = 8192;

function decodePart(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new EntraTokenError("The sign-in token is not readable.");
  }
}

function validIssuers(tenantId: string): string[] {
  return [`https://login.microsoftonline.com/${tenantId}/v2.0`, `https://sts.windows.net/${tenantId}/`];
}

/**
 * Verifies the token and returns who it names. Throws EntraTokenError with a reason a
 * person can act on; nothing in the message quotes the token.
 */
export async function verifyEntraIdToken(
  token: string,
  config: EntraConfig,
  deps: { fetchKeys: JwksFetcher; now?: () => number },
): Promise<EntraClaims> {
  if (!config.tenantId || !config.clientId) {
    throw new EntraTokenError("Microsoft sign-in is not configured on this server (AZURE_TENANT_ID / AZURE_CLIENT_ID).");
  }
  if (typeof token !== "string" || !token || token.length > MAX_TOKEN_CHARS) {
    throw new EntraTokenError("Missing sign-in token.");
  }
  const parts = token.split(".");
  if (parts.length !== 3) throw new EntraTokenError("The sign-in token is not readable.");

  const header = decodePart(parts[0]) as { alg?: unknown; kid?: unknown };
  // RS256 only. Accepting whatever `alg` the token names is the classic way to let a
  // caller choose a check it can pass ("none", or HMAC with the public key as secret).
  if (header.alg !== "RS256") throw new EntraTokenError("The sign-in token uses an unexpected signature type.");
  if (typeof header.kid !== "string" || !header.kid) throw new EntraTokenError("The sign-in token names no signing key.");

  const keys = await deps.fetchKeys(config.tenantId);
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new EntraTokenError("The sign-in token was signed with a key Microsoft does not list for this tenant.");

  let signatureOk = false;
  try {
    signatureOk = verifySignature(
      "RSA-SHA256",
      Buffer.from(`${parts[0]}.${parts[1]}`),
      createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(parts[2], "base64url"),
    );
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) throw new EntraTokenError("The sign-in token's signature is not valid.");

  const claims = decodePart(parts[1]) as Record<string, unknown>;
  const now = Math.floor((deps.now ? deps.now() : Date.now()) / 1000);

  const audience = claims.aud;
  const audienceOk = Array.isArray(audience) ? audience.includes(config.clientId) : audience === config.clientId;
  if (!audienceOk) throw new EntraTokenError("The sign-in token was issued for a different application.");
  if (typeof claims.iss !== "string" || !validIssuers(config.tenantId).includes(claims.iss)) {
    throw new EntraTokenError("The sign-in token was not issued by SDC's Microsoft tenant.");
  }
  if (typeof claims.exp !== "number" || now > claims.exp + CLOCK_SKEW_S) {
    throw new EntraTokenError("The sign-in has expired. Sign in again.");
  }
  if (typeof claims.nbf === "number" && now < claims.nbf - CLOCK_SKEW_S) {
    throw new EntraTokenError("The sign-in token is not valid yet.");
  }

  const rawEmail = typeof claims.email === "string" && claims.email ? claims.email : claims.preferred_username;
  if (typeof rawEmail !== "string" || !rawEmail.trim()) {
    throw new EntraTokenError("The sign-in token carries no email address.");
  }
  return {
    email: rawEmail.trim().toLowerCase(),
    oid: typeof claims.oid === "string" ? claims.oid : null,
    name: typeof claims.name === "string" ? claims.name : null,
  };
}

// ── Microsoft's signing keys ────────────────────────────────────────────────────────

const KEYS_TTL_MS = 24 * 60 * 60 * 1000;
/** After a token names a key we do not hold, how long before we ask Microsoft again. */
const REFETCH_FLOOR_MS = 60 * 1000;

type KeyCache = { tenantId: string; keys: Jwk[]; fetchedAt: number };
const g = globalThis as unknown as { __totalEtoAiEntraKeys?: KeyCache };

/**
 * The tenant's published signing keys, cached for a day. Microsoft rotates them, so a
 * cache older than a minute is refreshed once when asked with `force` (a token named a
 * key we do not have) — bounded, so a stream of junk tokens cannot make this server
 * hammer Microsoft.
 */
export async function fetchEntraSigningKeys(tenantId: string, force = false): Promise<Jwk[]> {
  const cached = g.__totalEtoAiEntraKeys;
  const age = cached ? Date.now() - cached.fetchedAt : Infinity;
  if (cached && cached.tenantId === tenantId && age < (force ? REFETCH_FLOOR_MS : KEYS_TTL_MS)) return cached.keys;

  const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/discovery/v2.0/keys`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new EntraTokenError(`Could not read Microsoft's signing keys (HTTP ${response.status}).`);
  const body = (await response.json()) as { keys?: Jwk[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  g.__totalEtoAiEntraKeys = { tenantId, keys, fetchedAt: Date.now() };
  return keys;
}

/** The fetcher the routes use: cached keys first, one forced refresh if the key is unknown. */
export function cachedKeyFetcher(kid: string | null): JwksFetcher {
  return async (tenantId) => {
    const keys = await fetchEntraSigningKeys(tenantId);
    if (kid && !keys.some((k) => k.kid === kid)) return fetchEntraSigningKeys(tenantId, true);
    return keys;
  };
}

/** The `kid` a token names, without trusting anything else about it. Null when unreadable. */
export function peekKeyId(token: string): string | null {
  try {
    const header = JSON.parse(Buffer.from(String(token).split(".")[0] ?? "", "base64url").toString("utf8")) as { kid?: unknown };
    return typeof header.kid === "string" ? header.kid : null;
  } catch {
    return null;
  }
}
