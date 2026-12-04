// Sending a message: Teams first, email if Teams fails. Nothing here decides
// whether a message should exist; rules.ts does that.

import type { Message } from "./rules.ts";

export interface MailSettings {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  /** The shared mailbox the app is allowed to send as. */
  from: string;
  to: string[];
}

export interface Channels {
  /** Returns the Teams webhook for a source, or undefined when none is set. */
  teamsWebhookFor(source: string): string | undefined;
  mail?: MailSettings;
  fetch?: typeof fetch;
}

export type DeliveryResult =
  | { delivered: true; via: "teams" | "email"; teamsError?: string }
  | { delivered: false; teamsError: string; emailError: string };

const TIMEOUT_MS = 10_000;

const TONE = { opened: "Attention", reminder: "Warning", resolved: "Good" } as const;

/** An Adaptive Card, accepted by both Teams "Workflows" webhooks and classic incoming webhooks. */
export function teamsCard(m: Message): unknown {
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            { type: "TextBlock", text: m.title, weight: "Bolder", size: "Medium", color: TONE[m.kind], wrap: true },
            ...m.lines.map((text) => ({ type: "TextBlock", text, wrap: true, spacing: "Small" })),
            { type: "TextBlock", text: `Source: ${m.source}`, isSubtle: true, size: "Small", spacing: "Medium" },
          ],
        },
      },
    ],
  };
}

async function postTeams(url: string, m: Message, doFetch: typeof fetch): Promise<void> {
  const res = await doFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(teamsCard(m)),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Teams webhook answered HTTP ${res.status}`);
}

/** Sends one email through Microsoft Graph as the shared mailbox (app-only sign-in). */
export async function sendMail(mail: MailSettings, subject: string, lines: string[], doFetch: typeof fetch = fetch) {
  const tokenRes = await doFetch(
    `https://login.microsoftonline.com/${encodeURIComponent(mail.tenantId)}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: mail.clientId,
        client_secret: mail.clientSecret,
        scope: "https://graph.microsoft.com/.default",
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  if (!tokenRes.ok) throw new Error(`Microsoft sign-in answered HTTP ${tokenRes.status}`);
  const token = ((await tokenRes.json()) as { access_token?: string }).access_token;
  if (!token) throw new Error("Microsoft sign-in returned no token");

  const res = await doFetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mail.from)}/sendMail`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: {
        subject,
        body: { contentType: "Text", content: lines.join("\n\n") },
        toRecipients: mail.to.map((address) => ({ emailAddress: { address } })),
      },
      saveToSentItems: true,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Graph sendMail answered HTTP ${res.status}`);
}

function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Tries Teams, then email. Never throws. */
export async function deliver(m: Message, channels: Channels): Promise<DeliveryResult> {
  const doFetch = channels.fetch ?? fetch;
  let teamsError: string;
  const url = channels.teamsWebhookFor(m.source);
  if (!url) {
    teamsError = "no Teams webhook is set";
  } else {
    try {
      await postTeams(url, m, doFetch);
      return { delivered: true, via: "teams" };
    } catch (err) {
      teamsError = reason(err);
    }
  }

  if (!channels.mail) return { delivered: false, teamsError, emailError: "email is not set up" };
  try {
    const lines = [...m.lines, `Source: ${m.source}`, `Sent by email because the Teams post failed (${teamsError}).`];
    await sendMail(channels.mail, `[SDC Tools] ${m.title}`, lines, doFetch);
    return { delivered: true, via: "email", teamsError };
  } catch (err) {
    return { delivered: false, teamsError, emailError: reason(err) };
  }
}
