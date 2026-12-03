import "server-only";

import { trackerDb } from "../db";
import { getBoard, listProjects } from "../service/queries";
import { getPortfolioTimeline, getTimeline } from "../service/timeline";
import { getTaskDetail } from "../service/task-detail";
import { getCapacityOverview } from "../service/people";
import type { AssistantReads } from "./tools";

// The live wiring of the assistant's reads to the service layer. This is the only file in the
// assistant that touches the tracker's database, and it does so the same way the pages and the
// JSON routes do: through service functions, never raw SQL (docs/MODULES.md). Every call passes
// the `actor` straight through, so the person's own access decides what each read returns.

export const liveReads: AssistantReads = {
  listProjects: (actor) => listProjects(trackerDb, actor),
  getProjectBoard: (actor, projectKey) => getBoard(trackerDb, actor, projectKey),
  getProjectTimeline: (actor, projectKey) => getTimeline(trackerDb, actor, projectKey),
  getPortfolioTimeline: (actor) => getPortfolioTimeline(trackerDb, actor),
  getTaskDetail: (actor, projectKey, taskNumber) => getTaskDetail(trackerDb, actor, projectKey, taskNumber),
  getCapacityOverview: (actor) => getCapacityOverview(trackerDb, actor),
};
