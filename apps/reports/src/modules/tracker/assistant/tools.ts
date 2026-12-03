import type Anthropic from "@anthropic-ai/sdk";
import type { Actor } from "../service/database";
import { TrackerError } from "../service/database";

// The assistant's tools: the ONLY things it can do. Each one maps to a read in the service layer,
// and nothing here writes. This file is deliberately free of the database and the Anthropic client
// so it can be unit-tested on its own — production wires the reads to `trackerDb` in ./reads.ts.
//
// Read-only is a property of this list, not a promise in the prompt: there is no create, update,
// status-change or delete tool to call, so the assistant cannot change anything even if asked to.

/**
 * The reads the assistant is allowed to make, each already bound to a database and run AS the
 * signed-in person. Because every call takes the `actor`, the service applies that person's own
 * project membership and role — the assistant can only ever see what the person could see on the
 * screens. The return values are handed to the model as JSON, so they must be serialisable.
 */
export interface AssistantReads {
  listProjects(actor: Actor): Promise<unknown>;
  getProjectBoard(actor: Actor, projectKey: string): Promise<unknown>;
  getProjectTimeline(actor: Actor, projectKey: string): Promise<unknown>;
  getPortfolioTimeline(actor: Actor): Promise<unknown>;
  getTaskDetail(actor: Actor, projectKey: string, taskNumber: number): Promise<unknown>;
  getCapacityOverview(actor: Actor): Promise<unknown>;
}

const PROJECT_KEY = {
  type: "string" as const,
  description: "A project key such as ACME-ROBOT, as shown on the project list. Case-insensitive.",
};

/** The tool definitions sent to the model. `strict` keeps the arguments schema-valid. */
export const ASSISTANT_TOOLS: Anthropic.Tool[] = [
  {
    name: "list_projects",
    description:
      "List the projects the person can see, in portfolio-rank order. Each has its state, owner, " +
      "target date, task and done counts, remaining hours, the forecast finish and P80 finish, " +
      "whether it is at risk (and why), and counts of unscheduled/unestimated/stale tasks. Use this " +
      "first when the person asks about 'my projects', the portfolio, what is at risk, or to find a " +
      "project's key before calling another tool.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: "get_project_board",
    description:
      "The full board for one project: every task with its status, kind, assignee, estimate and " +
      "remaining hours, plus the status columns and the hours rolled up by work kind. Use this for " +
      "questions about a project's tasks, statuses, workload or what is left.",
    input_schema: {
      type: "object",
      properties: { projectKey: PROJECT_KEY },
      required: ["projectKey"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "get_project_timeline",
    description:
      "One project's schedule: each card's forecast start and finish and how the cards nest and " +
      "depend on each other. Use this for 'when will … be done', ordering, or critical-path questions " +
      "within a single project.",
    input_schema: {
      type: "object",
      properties: { projectKey: PROJECT_KEY },
      required: ["projectKey"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "get_portfolio_timeline",
    description:
      "The whole portfolio as a schedule: one row per active project with its forecast start, and the " +
      "cross-project dependencies between them. Use this for questions about how projects line up " +
      "against each other or which project waits on which.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: "get_task_detail",
    description:
      "Everything about one card: description, assignee, estimate and remaining hours, the planned/" +
      "forecast/baseline/due dates, its checklist, comments, status history in words, and the cards it " +
      "waits on or blocks. Use this when the person asks about a specific task by its number.",
    input_schema: {
      type: "object",
      properties: {
        projectKey: PROJECT_KEY,
        taskNumber: {
          type: "integer",
          description: "The card number within the project (the 12 in ACME-ROBOT-12).",
          minimum: 1,
        },
      },
      required: ["projectKey", "taskNumber"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "get_capacity_overview",
    description:
      "The people side: each person's working hours per day, the global default, and booked time off " +
      "and holidays. Use this for questions about capacity, who is off, or why a forecast assumes the " +
      "hours it does.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    strict: true,
  },
];

/** The one-line status shown in the UI while a tool runs. */
export function toolStatusLabel(name: string): string {
  switch (name) {
    case "list_projects":
      return "Looking over the projects…";
    case "get_project_board":
      return "Reading the board…";
    case "get_project_timeline":
      return "Reading the timeline…";
    case "get_portfolio_timeline":
      return "Reading the portfolio timeline…";
    case "get_task_detail":
      return "Opening the card…";
    case "get_capacity_overview":
      return "Checking capacity…";
    default:
      return "Looking that up…";
  }
}

function asString(input: Record<string, unknown>, field: string): string {
  const value = input[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new TrackerError("invalid", `The assistant asked for a ${field} but gave none.`);
  }
  return value.trim();
}

function asInteger(input: Record<string, unknown>, field: string): number {
  const value = input[field];
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new TrackerError("invalid", `The assistant asked for a ${field} that is not a card number.`);
  }
  return n;
}

/**
 * Run one tool the model asked for, as `actor`. Bad arguments and unknown names raise a
 * TrackerError the caller turns into a tool error the model can read and recover from — never a
 * crash. The model never reaches the database except through one of these six reads.
 */
export async function runAssistantTool(
  reads: AssistantReads,
  actor: Actor,
  name: string,
  rawInput: unknown,
): Promise<unknown> {
  const input = (rawInput && typeof rawInput === "object" ? rawInput : {}) as Record<string, unknown>;
  switch (name) {
    case "list_projects":
      return reads.listProjects(actor);
    case "get_project_board":
      return reads.getProjectBoard(actor, asString(input, "projectKey"));
    case "get_project_timeline":
      return reads.getProjectTimeline(actor, asString(input, "projectKey"));
    case "get_portfolio_timeline":
      return reads.getPortfolioTimeline(actor);
    case "get_task_detail":
      return reads.getTaskDetail(actor, asString(input, "projectKey"), asInteger(input, "taskNumber"));
    case "get_capacity_overview":
      return reads.getCapacityOverview(actor);
    default:
      throw new TrackerError("invalid", `The assistant asked for a tool that does not exist: ${name}.`);
  }
}
