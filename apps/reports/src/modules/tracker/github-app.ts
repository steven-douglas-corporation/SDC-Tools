import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";

// Signing in to GitHub as the tracker's own GitHub App, so what the job writes on pull requests
// is written by the app and not by whichever person's sign-in happened to be on the server.
//
// A GitHub App has no password. It holds a private key (a .pem file kept on the server, readable
// only by administrators and the system account). Each run signs a short note with that key
// saying "I am app N" (a JWT, good for a few minutes), and trades it for a pass that works for
// one hour on the repositories the app is installed on. Nothing long-lived leaves the server.
//
// Settings (.env):
//   TRACKER_GITHUB_APP_ID        the app's ID, a number. Not a secret.
//   TRACKER_GITHUB_APP_KEY_FILE  the path of its private key file.
// With either missing, the job uses the `gh` sign-in of whoever runs it, as it did before.

const API = "https://api.github.com";
const TIMEOUT_MS = 30_000;

const base64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");

/**
 * The signed note that says which app is asking. GitHub accepts one for at most ten minutes;
 * this is good for nine, and dated a minute back so a server clock running slightly fast does
 * not make it "issued in the future".
 */
export function appJwt(appId: string, privateKeyPem: string, now: Date = new Date()): string {
  const seconds = Math.floor(now.getTime() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(JSON.stringify({ iat: seconds - 60, exp: seconds + 9 * 60, iss: appId }));
  const signature = createSign("RSA-SHA256").update(`${header}.${claims}`).sign(privateKeyPem);
  return `${header}.${claims}.${base64url(signature)}`;
}

/** The app's settings, or null when the job should use the sign-in of whoever runs it. */
export function appSettings(
  env: Record<string, string | undefined> = process.env,
): { appId: string; keyFile: string } | null {
  const appId = env.TRACKER_GITHUB_APP_ID?.trim();
  const keyFile = env.TRACKER_GITHUB_APP_KEY_FILE?.trim();
  if (!appId && !keyFile) return null;
  if (!appId || !/^\d+$/.test(appId) || !keyFile) {
    throw new Error("TRACKER_GITHUB_APP_ID (a number) and TRACKER_GITHUB_APP_KEY_FILE must both be set, or neither.");
  }
  return { appId, keyFile };
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

async function call(fetcher: Fetch, method: string, path: string, jwt: string): Promise<Record<string, unknown>> {
  const response = await fetcher(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${jwt}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "sdc-tracker-link",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    // GitHub's own words, cut short. Never the request: it carries the signed note.
    const said = (await response.text().catch(() => "")).slice(0, 200);
    throw new Error(`GitHub answered ${response.status} to ${method} ${path}. ${said}`);
  }
  return (await response.json()) as Record<string, unknown>;
}

/**
 * A one-hour pass for the app on one repository ("owner/name"). Throws, in plain words, when
 * the key cannot be read, the app is not installed on the repository, or GitHub refuses.
 */
export async function installationToken(
  repository: string,
  settings: { appId: string; keyFile: string },
  fetcher: Fetch = fetch,
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: string }> {
  let pem: string;
  try {
    pem = readFileSync(settings.keyFile, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw new Error(
      `The GitHub App's key file could not be read (${code ?? "unknown"}). It is readable only by administrators and the system account, so the job must run as one of those.`,
    );
  }
  const jwt = appJwt(settings.appId, pem, now);
  const installation = await call(fetcher, "GET", `/repos/${repository}/installation`, jwt);
  const granted = await call(fetcher, "POST", `/app/installations/${installation.id}/access_tokens`, jwt);
  if (typeof granted.token !== "string" || !granted.token) throw new Error("GitHub gave no pass for the app.");
  return { token: granted.token, expiresAt: String(granted.expires_at ?? "") };
}
