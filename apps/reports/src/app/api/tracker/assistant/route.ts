import { auth } from "@/lib/auth";
import { requireApiPermission } from "@/lib/require-permission";
import { trackerConfigured, trackerDb } from "@/modules/tracker/db";
import { trackerActor } from "@/modules/tracker/current-actor";
import { getSchemaStatus, schemaBehindDetail } from "@/modules/tracker/service/schema-status";
import { assistantConfigured, streamAssistantReply, type ChatTurn } from "@/modules/tracker/assistant/chat";

// POST /api/tracker/assistant — the chat. This is the same "second door" as the other tracker
// routes (docs/MODULES.md): it checks the signed-in person, runs AS them, and the assistant can
// only read what they are allowed to read. It answers as a stream of newline-delimited JSON events
// ({type:"text"|"tool"|"error"|"done"}) so the browser can show the reply as it is written.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseHistory(raw: unknown): ChatTurn[] {
  if (!Array.isArray(raw)) return [];
  const turns: ChatTurn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const role = (item as { role?: unknown }).role;
    const text = (item as { text?: unknown }).text;
    if ((role === "user" || role === "assistant") && typeof text === "string" && text.trim() !== "") {
      turns.push({ role, text: text.slice(0, 4000) });
    }
  }
  return turns;
}

export async function POST(req: Request): Promise<Response> {
  const session = await auth();
  const denied = requireApiPermission(session, "tracker:view");
  if (denied) return denied;

  if (!trackerConfigured() || !assistantConfigured()) {
    return Response.json({ error: "The assistant is not set up on this server." }, { status: 503 });
  }
  const schema = await getSchemaStatus(trackerDb);
  if (!schema.current) {
    return Response.json(
      { error: `The Project Tracker is waiting on a database update. ${schemaBehindDetail(schema)}` },
      { status: 503 },
    );
  }

  let body: { messages?: unknown; context?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "We couldn't read that request." }, { status: 400 });
  }

  const history = parseHistory(body.messages);
  const context = typeof body.context === "string" ? body.context.slice(0, 200) : null;
  if (history.length === 0 || history[history.length - 1].role !== "user") {
    return Response.json({ error: "Ask a question to get started." }, { status: 400 });
  }

  // requireApiPermission returned nothing, so there is a signed-in user.
  const actor = await trackerActor(session!);
  const userName = session!.user.name?.trim() || "there";

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of streamAssistantReply({ actor, userName, history, context })) {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        }
      } catch {
        controller.enqueue(encoder.encode(`${JSON.stringify({ type: "error", message: "Something went wrong." })}\n`));
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}
