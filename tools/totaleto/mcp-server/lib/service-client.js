// Talks to the Total ETO service in SDC Reports on behalf of the signed-in person.
//
// No SQL and no database credentials live here: this file only forwards a tool call,
// with the person's Microsoft sign-in attached, and hands back what the service says.
// `fetchImpl` and `getToken` are passed in so the tests can run without a network.

const CALL_TIMEOUT_MS = 90_000;
const CATALOG_TIMEOUT_MS = 10_000;

export function normalizeBaseUrl(raw) {
  const value = String(raw ?? "").trim().replace(/\/+$/, "");
  if (!value) throw new Error("The SDC Reports address is not set. Reinstall the extension and enter it.");
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`"${value}" is not a web address. It should look like http://<reports-server>:4006`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("The SDC Reports address must start with http:// or https://");
  }
  return value;
}

export function createServiceClient({ baseUrl, getToken, fetchImpl = fetch }) {
  const base = normalizeBaseUrl(baseUrl);

  async function readJson(response) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  /** The tool list. Needs no sign-in, so Claude can show the tools before anyone is asked. */
  async function listTools() {
    const response = await fetchImpl(`${base}/api/ai/totaleto/tools`, { signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS) });
    const body = await readJson(response);
    if (!response.ok || !body || !Array.isArray(body.tools)) {
      throw new Error(`SDC Reports at ${base} did not return the Total ETO tool list (HTTP ${response.status}).`);
    }
    return body.tools;
  }

  async function authorized(path, init, { forceSignIn = false } = {}) {
    const token = await getToken({ forceRefresh: forceSignIn });
    return fetchImpl(`${base}${path}`, {
      ...init,
      headers: { ...(init?.headers ?? {}), authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  }

  /**
   * Runs one tool. Returns { ok: true, rows, rowCount, truncated } or { ok: false, error }.
   * A 401 means the sign-in was not accepted (usually expired), so it is renewed once and
   * the call repeated; a second 401 is reported as it stands.
   */
  async function callTool(name, args) {
    const init = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tool: name, arguments: args ?? {} }),
    };
    let response = await authorized("/api/ai/totaleto/call", init);
    if (response.status === 401) response = await authorized("/api/ai/totaleto/call", init, { forceSignIn: true });
    const body = await readJson(response);
    if (body && typeof body.ok === "boolean") return body;
    return { ok: false, error: `SDC Reports returned an unexpected answer (HTTP ${response.status}).` };
  }

  /** Who the service says is signed in, and what they may see. */
  async function whoAmI() {
    let response = await authorized("/api/ai/totaleto/me", { method: "GET" });
    if (response.status === 401) response = await authorized("/api/ai/totaleto/me", { method: "GET" }, { forceSignIn: true });
    const body = await readJson(response);
    if (body && typeof body.ok === "boolean") return body;
    return { ok: false, error: `SDC Reports returned an unexpected answer (HTTP ${response.status}).` };
  }

  return { listTools, callTool, whoAmI };
}
