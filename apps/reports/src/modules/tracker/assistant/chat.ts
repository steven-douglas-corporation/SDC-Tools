import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import type { Actor } from "../service/database";
import { TrackerError } from "../service/database";
import { ASSISTANT_TOOLS, runAssistantTool, toolStatusLabel, type AssistantReads } from "./tools";
import { liveReads } from "./reads";

// The assistant itself: it takes the conversation so far, asks Claude, lets Claude call the
// read-only tools (./tools.ts), and streams the answer back a piece at a time. It runs ONLY on the
// server — the Anthropic key never leaves this process, and the tools reach the database as the
// signed-in person, so RBAC is the same as everywhere else in the tracker.

const MODEL = "claude-opus-5-5";
const MAX_TOOL_ROUNDS = 8;
// How much of the back-and-forth the browser may send us to continue. Bounds cost and keeps a
// single chat from growing without limit; the tracker's own data is fetched fresh via tools.
const MAX_HISTORY = 20;

/** True when the app has an Anthropic key. The panel hides itself when this is false. */
export function assistantConfigured(): boolean {
  return !!process.env.ANTHROPIC_API_KEY?.trim();
}

/** One turn of the conversation as the browser sends it. */
export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}

/** What the stream emits, one object per line, for the browser to render. */
export type AssistantEvent =
  | { type: "text"; text: string }
  | { type: "tool"; label: string }
  | { type: "error"; message: string }
  | { type: "done" };

function systemPrompt(userName: string, context: string | null): string {
  const today = new Date().toISOString().slice(0, 10);
  return [
    `You are the assistant inside SDC's Internal Projects tracker. Today is ${today}. You are helping ${userName}.`,
    "",
    "You answer questions about this person's projects, tasks, statuses, schedules, forecasts and hours,",
    "using ONLY the tools provided. You cannot make or change anything — there are no tools for that — so",
    "if asked to create, edit, move or close something, say that this assistant is read-only and point them",
    "to the screen that does it.",
    "",
    "Ground every fact in a tool result. Never invent a project, a date, an hour figure or a status. When you",
    "give a number or a date, it must have come from a tool this turn. If a tool returns nothing, or an error",
    "like 'not found', say so plainly rather than guessing — the person may simply not have access to it, and",
    "that is not a failure to apologise for at length.",
    "",
    "Refer to things the way the tracker does: projects by their key (ACME-ROBOT), cards by key and number",
    "(ACME-ROBOT-12), and use its terms — forecast finish, P80, at risk, remaining hours. When you are not",
    "sure of a project's key, call list_projects first. Keep answers short and direct; lead with the answer.",
    "",
    "Everything here is confidential SDC project data. It stays in this conversation — never put it anywhere",
    "else, and there is nowhere else for you to put it.",
    context ? `\nThe person is currently looking at: ${context}.` : "",
  ].join("\n");
}

function toMessages(history: ChatTurn[]): Anthropic.MessageParam[] {
  return history
    .filter((t) => (t.role === "user" || t.role === "assistant") && t.text.trim() !== "")
    .slice(-MAX_HISTORY)
    .map((t) => ({ role: t.role, content: t.text }));
}

/**
 * Stream the assistant's reply to the conversation in `history`, as `actor`. Yields text as it is
 * written and a short status whenever it reads tracker data. `reads` is injectable for tests; in
 * production it is the live service-backed reads.
 */
export async function* streamAssistantReply(opts: {
  actor: Actor;
  userName: string;
  history: ChatTurn[];
  context?: string | null;
  reads?: AssistantReads;
  client?: Anthropic;
}): AsyncGenerator<AssistantEvent> {
  const reads = opts.reads ?? liveReads;
  const client = opts.client ?? new Anthropic();
  const system = systemPrompt(opts.userName, opts.context ?? null);
  const messages = toMessages(opts.history);
  if (messages.length === 0 || messages[messages.length - 1].role !== "user") {
    yield { type: "error", message: "Ask a question to get started." };
    yield { type: "done" };
    return;
  }

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const stream = client.messages.stream({
        model: MODEL,
        max_tokens: 8000,
        thinking: { type: "adaptive" },
        output_config: { effort: "medium" },
        system,
        tools: ASSISTANT_TOOLS,
        messages,
      });

      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          yield { type: "text", text: event.delta.text };
        }
      }

      const reply = await stream.finalMessage();
      // Push the whole reply back (text, thinking and tool-use blocks together) so the next request
      // carries the model's own reasoning and the calls it just made.
      messages.push({ role: "assistant", content: reply.content });

      if (reply.stop_reason !== "tool_use") return;

      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      for (const block of reply.content) {
        if (block.type !== "tool_use") continue;
        yield { type: "tool", label: toolStatusLabel(block.name) };
        try {
          const result = await runAssistantTool(reads, opts.actor, block.name, block.input);
          toolResults.push({
            type: "tool_result",
            tool_use_id: block.id,
            content: JSON.stringify(result ?? null),
          });
        } catch (e) {
          // A refusal the model can read and recover from (e.g. no access, bad key); not a crash.
          const message = e instanceof TrackerError ? e.message : "That lookup could not be completed.";
          toolResults.push({ type: "tool_result", tool_use_id: block.id, content: message, is_error: true });
        }
      }
      messages.push({ role: "user", content: toolResults });
    }
    yield { type: "error", message: "That took too many steps. Try asking something more specific." };
  } catch (e) {
    const message =
      e instanceof Anthropic.APIError
        ? "The assistant is unavailable right now. Please try again in a moment."
        : "Something went wrong answering that.";
    yield { type: "error", message };
  } finally {
    yield { type: "done" };
  }
}
