// Microsoft sign-in for the Total ETO extension.
//
// The same sign-in the SDC Tools desktop shell uses (apps/shell/electron/auth.js): the
// same app registration, the same "openid profile email" scopes, a browser window on
// first use. What comes back is an ID token that says who the person is; the Total ETO
// service in SDC Reports checks it and decides what that person may see.
//
// The sign-in is remembered in a file in the person's own Windows profile, as the shell
// does, so Claude does not ask again every time it starts. That file lets its holder
// sign in as that person to SDC's own apps until it expires; it holds no SQL login and
// no password.

import { PublicClientApplication, LogLevel } from "@azure/msal-node";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SCOPES = ["openid", "profile", "email"];
const ALLOWED_DOMAIN = "sdcautomation.com";
/** Renew a little before the token actually expires, so a call never carries a dying one. */
const RENEW_MARGIN_S = 120;

function cacheFile() {
  const root = process.env.APPDATA || path.join(os.homedir(), ".config");
  return path.join(root, "SDC", "totaleto-extension", "sign-in-cache.json");
}

function openBrowser(url) {
  // No shell: the URL is passed as an argument, never interpolated into a command line.
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  spawn(command, args, { detached: true, stdio: "ignore" }).unref();
}

const page = (title, detail) =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head>` +
  `<body style="font-family:Segoe UI,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">` +
  `<div style="text-align:center"><h2>${title}</h2><p>${detail}</p></div></body></html>`;

export function createSignIn({ tenantId, clientId }) {
  if (!tenantId || !clientId) {
    throw new Error("Microsoft sign-in is not set up for this extension (tenant ID / client ID). Reinstall it with the values from IT.");
  }
  const file = cacheFile();
  const cachePlugin = {
    beforeCacheAccess: async (ctx) => {
      try {
        ctx.tokenCache.deserialize(fs.readFileSync(file, "utf8"));
      } catch {
        // no cache yet
      }
    },
    afterCacheAccess: async (ctx) => {
      if (!ctx.cacheHasChanged) return;
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, ctx.tokenCache.serialize(), { encoding: "utf8", mode: 0o600 });
      } catch {
        // a sign-in that cannot be remembered still works for this session
      }
    },
  };

  const pca = new PublicClientApplication({
    auth: { clientId, authority: `https://login.microsoftonline.com/${tenantId}` },
    cache: { cachePlugin },
    system: {
      loggerOptions: {
        // stderr only: stdout is the MCP channel and anything else written there breaks it.
        loggerCallback: (level, message) => {
          if (level === LogLevel.Error) console.error("[sign-in]", message);
        },
        logLevel: LogLevel.Error,
        piiLoggingEnabled: false,
      },
    },
  });

  const isSdc = (account) => Boolean(account?.username?.toLowerCase().endsWith(`@${ALLOWED_DOMAIN}`));
  const stillFresh = (result) => {
    const exp = result?.idTokenClaims?.exp;
    return typeof exp === "number" && exp - RENEW_MARGIN_S > Date.now() / 1000;
  };

  let inFlight = null;

  async function acquire(forceRefresh) {
    const accounts = await pca.getTokenCache().getAllAccounts();
    const account = accounts.find(isSdc) ?? null;
    if (account) {
      try {
        let result = await pca.acquireTokenSilent({ account, scopes: SCOPES, forceRefresh });
        // A cached ID token can be handed back after it has expired; renew it then.
        if (!stillFresh(result)) result = await pca.acquireTokenSilent({ account, scopes: SCOPES, forceRefresh: true });
        if (result?.idToken && stillFresh(result)) return result.idToken;
      } catch {
        // fall through to the browser
      }
    }

    const result = await pca.acquireTokenInteractive({
      scopes: SCOPES,
      openBrowser: async (url) => openBrowser(url),
      successTemplate: page("Signed in", "You can close this window and return to Claude."),
      errorTemplate: page("Sign-in failed", "{error}"),
    });
    if (!isSdc(result.account)) {
      await pca.getTokenCache().removeAccount(result.account);
      throw new Error(`Only @${ALLOWED_DOMAIN} accounts can use the Total ETO tools.`);
    }
    return result.idToken;
  }

  /** The person's current ID token, signing them in through the browser if needed. */
  async function getToken({ forceRefresh = false } = {}) {
    // One sign-in at a time: several tool calls arriving together must not each open a browser window.
    if (!inFlight) {
      inFlight = acquire(forceRefresh).finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  }

  async function signOut() {
    const accounts = await pca.getTokenCache().getAllAccounts();
    for (const account of accounts) await pca.getTokenCache().removeAccount(account);
  }

  return { getToken, signOut };
}
