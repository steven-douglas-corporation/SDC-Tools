import { callTool, CallerRefusedError, identifyCaller } from "@/modules/totaleto-ai/api";

// POST /api/ai/totaleto/call — run one Total ETO tool as the signed-in person.
// Body: { "tool": "<name>", "arguments": { ... } }. Authorization: Bearer <Microsoft ID token>.
export async function POST(request: Request) {
  let caller;
  try {
    caller = await identifyCaller(request);
  } catch (error) {
    if (error instanceof CallerRefusedError) {
      return Response.json({ ok: false, error: error.message }, { status: error.status });
    }
    console.error("[totaleto-ai] could not identify the caller:", error instanceof Error ? error.message : error);
    return Response.json({ ok: false, error: "The Total ETO service could not check your sign-in. Try again shortly." }, { status: 503 });
  }

  let body: { tool?: unknown; arguments?: unknown };
  try {
    body = (await request.json()) as { tool?: unknown; arguments?: unknown };
  } catch {
    return Response.json({ ok: false, error: "The request body must be JSON." }, { status: 400 });
  }

  const outcome = await callTool(caller, body?.tool, body?.arguments);
  return Response.json(outcome.body, { status: outcome.status });
}
