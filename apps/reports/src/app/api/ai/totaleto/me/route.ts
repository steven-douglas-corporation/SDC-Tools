import { CallerRefusedError, identifyCaller } from "@/modules/totaleto-ai/api";

// GET /api/ai/totaleto/me — who this service thinks is asking, and what they may see.
// For the extension's status tool, so "why can't I see margin?" has an answer.
export async function GET(request: Request) {
  try {
    const caller = await identifyCaller(request);
    return Response.json({
      ok: true,
      email: caller.email,
      role: caller.role,
      seesSalesPriceAndMargin: caller.access.seesRestricted,
      mayRunFreeFormQuery: caller.access.mayRunAdHoc,
    });
  } catch (error) {
    if (error instanceof CallerRefusedError) {
      return Response.json({ ok: false, error: error.message }, { status: error.status });
    }
    console.error("[totaleto-ai] could not identify the caller:", error instanceof Error ? error.message : error);
    return Response.json({ ok: false, error: "The Total ETO service could not check your sign-in. Try again shortly." }, { status: 503 });
  }
}
