import type { NextRequest } from "next/server";
import { trackerApi } from "@/modules/tracker/api";
import { trackerDb } from "@/modules/tracker/db";
import { searchCards } from "@/modules/tracker/service/search";

// GET /api/tracker/search?q=label+printer — cards by their words, across the projects the
// caller may see. Each card comes back with its key, title, kind, status, project and dates.
//
//   q         words to find in the title, the description or the card key (every word must match)
//   project   a project key, e.g. DRAW
//   status    open, todo, in_progress, blocked, done or cancelled
//   kind      epic, feature, story, task, bug, issue or milestone
//   archived  exclude (the default), include or only
//   limit     how many cards at most: 25 unless said, up to 100
//
// This is the one tracker route that also answers a service token (see modules/tracker/api-token.ts).
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const limit = p.get("limit");
  return trackerApi(
    (actor) =>
      searchCards(trackerDb, actor, {
        q: p.get("q"),
        project: p.get("project"),
        status: p.get("status"),
        kind: p.get("kind"),
        archived: p.get("archived"),
        // Anything that is not a whole number is passed on as one the service will refuse.
        limit: limit == null || limit.trim() === "" ? null : /^\d+$/.test(limit.trim()) ? Number(limit) : NaN,
      }),
    req,
  );
}
