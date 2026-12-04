import { TOOLS } from "@/modules/totaleto-ai/service/tools";

// GET /api/ai/totaleto/tools — the list of Total ETO tools, for the extension to show
// Claude. Names and descriptions only, no data, so it needs no sign-in: the extension
// reads it when Claude starts, before anyone has been asked to sign in. Every call is
// checked on its own in ../call/route.ts.
export async function GET() {
  return Response.json({
    tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
  });
}
