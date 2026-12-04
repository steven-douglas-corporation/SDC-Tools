import "server-only";
import { prisma } from "@/lib/prisma";
import { isCompanyEmail } from "@/lib/company-email";
import { decideAccess, type AccessDecision } from "./service/access";
import { cachedKeyFetcher, EntraTokenError, peekKeyId, verifyEntraIdToken } from "./service/entra-id-token";
import { assertReadOnlyQuery, QueryRejectedError } from "./service/query-guard";
import {
  describeQueryFailure,
  restrictedLoginConfigured,
  runTotalEtoAiQuery,
  TotalEtoAiNotConfiguredError,
} from "./service/run";
import { buildToolQuery, findTool, refusalFor, ToolInputError, ToolRefusedError } from "./service/tools";

// The door for AI tool calls into Total ETO (ADR 0006: AI reaches data through the
// app's endpoints, under the asking person's permissions).
//
// These routes are outside the browser session (see the matcher in src/proxy.ts): the
// caller is the Total ETO extension running beside Claude on a person's PC, not a
// browser. Each request carries that person's Microsoft sign-in as a bearer token, and
// everything below is decided from it — never from anything else the request says.

export type Caller = { userId: number; email: string; role: string; access: AccessDecision };

export class CallerRefusedError extends Error {
  constructor(
    readonly status: 401 | 403,
    message: string,
  ) {
    super(message);
    this.name = "CallerRefusedError";
  }
}

function bearerToken(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
}

/** Who is asking, from their Microsoft sign-in and this app's own user table. */
export async function identifyCaller(request: Request): Promise<Caller> {
  const token = bearerToken(request);
  if (!token) throw new CallerRefusedError(401, "Sign in with your SDC Microsoft account to use the Total ETO tools.");

  let email: string;
  try {
    const claims = await verifyEntraIdToken(
      token,
      { tenantId: process.env.AZURE_TENANT_ID ?? "", clientId: process.env.AZURE_CLIENT_ID ?? "" },
      { fetchKeys: cachedKeyFetcher(peekKeyId(token)) },
    );
    email = claims.email;
  } catch (error) {
    if (error instanceof EntraTokenError) throw new CallerRefusedError(401, error.message);
    throw error;
  }
  if (!isCompanyEmail(email)) throw new CallerRefusedError(403, "Only SDC accounts can use the Total ETO tools.");

  // No account is created here. A person gets a Reports account the usual way, and an
  // account is what carries the role; an unknown address has no role to act under.
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, role: true, active: true } });
  if (!user) {
    throw new CallerRefusedError(403, `There is no SDC Reports account for ${email}. Open SDC Reports once to create it, then try again.`);
  }
  if (!user.active) throw new CallerRefusedError(403, "Your SDC Reports account is disabled.");

  return { userId: user.id, email, role: user.role, access: decideAccess(user.role, restrictedLoginConfigured()) };
}

export type CallOutcome =
  | { status: 200; body: { ok: true; rows: Record<string, unknown>[]; rowCount: number; truncated: boolean } }
  | { status: 400 | 403 | 502 | 503; body: { ok: false; error: string } };

/** Runs one tool for one person. Every refusal is a sentence the person can act on. */
export async function callTool(caller: Caller, toolName: unknown, args: unknown): Promise<CallOutcome> {
  const startedAt = Date.now();
  const name = typeof toolName === "string" ? toolName : "";
  const finish = (outcome: CallOutcome, note: string): CallOutcome => {
    // One line per call: who, what, how it ended. Arguments are left out on purpose
    // (a free-form statement can quote customer names); the statement length is enough
    // to see a pattern.
    console.info(
      `[totaleto-ai] user=${caller.userId} role=${caller.role} login=${caller.access.login} tool=${name || "(none)"} ` +
        `status=${outcome.status} ${note} ms=${Date.now() - startedAt}`,
    );
    return outcome;
  };

  const tool = findTool(name);
  if (!tool) return finish({ status: 400, body: { ok: false, error: `Unknown tool "${name}".` } }, "unknown");

  try {
    let query;
    if (tool.requires === "adhoc") {
      const refusal = refusalFor(tool, caller.access);
      if (refusal) throw new ToolRefusedError(refusal);
      const statement = assertReadOnlyQuery((args as { sql?: unknown } | null)?.sql);
      query = { sql: statement, inputs: [] };
    } else {
      query = buildToolQuery(name, args, caller.access);
    }
    const result = await runTotalEtoAiQuery(caller.access.login, query);
    return finish({ status: 200, body: { ok: true, ...result } }, `rows=${result.rowCount} sqlChars=${query.sql.length}`);
  } catch (error) {
    if (error instanceof ToolRefusedError) return finish({ status: 403, body: { ok: false, error: error.message } }, "refused");
    if (error instanceof ToolInputError || error instanceof QueryRejectedError) {
      return finish({ status: 400, body: { ok: false, error: error.message } }, "bad-input");
    }
    if (error instanceof TotalEtoAiNotConfiguredError) {
      return finish({ status: 503, body: { ok: false, error: error.message } }, "not-configured");
    }
    const code = (error as { code?: unknown } | null)?.code;
    return finish({ status: 502, body: { ok: false, error: describeQueryFailure(error) } }, `db-error code=${String(code ?? "none")}`);
  }
}
