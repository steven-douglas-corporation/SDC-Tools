import "server-only";

import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { requireApiPermission } from "@/lib/require-permission";
import { trackerConfigured, trackerDb } from "./db";
import { trackerActor } from "./current-actor";
import { acceptsServiceToken, bearerToken, callerForToken, parseTokenEntries } from "./api-token";
import { TrackerError, type Actor } from "./service/database";
import { getSchemaStatus, schemaBehindDetail } from "./service/schema-status";

// Shared by the tracker's route handlers (src/app/api/tracker). This is the second "door" in
// docs/MODULES.md: the same service functions the screens call, answered as JSON. Read-only.
//
// There are two kinds of caller:
//   - a signed-in person, through the browser session, under their own permissions;
//   - a service (a CI workflow, an AI connector, a script), through a bearer token. See
//     ./api-token.ts for where tokens are kept and what they may do. A route takes tokens only
//     if it hands its request to trackerApi AND its path is listed in TOKEN_PATHS there.

const STATUS: Record<string, number> = { not_found: 404, forbidden: 403, invalid: 400, conflict: 409 };

/**
 * Who a service token reads as. It is not a person, so it is on no project; it reads every
 * project, as ELT does. Person 0 does not exist: anything that tried to record a change
 * against it would be refused by the database.
 */
const SERVICE_ACTOR: Actor = { personId: 0, admin: true };

function refuse(error: string, status: number): Response {
  return NextResponse.json({ error }, { status });
}

/** Checks a bearer token. Returns the refusal, or null when the token is good. */
function checkServiceToken(req: NextRequest, token: string): Response | null {
  if (req.method !== "GET" || !acceptsServiceToken(req.nextUrl.pathname)) {
    return refuse("A service token cannot be used here. Sign in instead.", 403);
  }
  const entries = parseTokenEntries(process.env.TRACKER_API_TOKENS);
  if (entries.length === 0) return refuse("Service tokens are not set up on this server.", 503);
  const caller = callerForToken(token, entries);
  if (!caller) return refuse("That token is not recognised.", 401);
  // Who asked and for what, never the search words themselves: they can be confidential.
  console.info(`[tracker-api] ${caller} GET ${req.nextUrl.pathname}`);
  return null;
}

/**
 * Checks the caller, runs `read` as them, and turns the tracker's refusals into HTTP statuses.
 * Pass the request to let the route answer a service token as well as a signed-in person.
 */
export async function trackerApi<T>(read: (actor: Actor) => Promise<T>, req?: NextRequest): Promise<Response> {
  const token = req ? bearerToken(req.headers.get("authorization")) : null;
  const session = token ? null : await auth();
  const denied = token ? checkServiceToken(req!, token) : requireApiPermission(session, "tracker:view");
  if (denied) return denied;
  if (!trackerConfigured()) return refuse("The Internal Projects is not set up on this server.", 503);
  const schema = await getSchemaStatus(trackerDb);
  if (!schema.current) {
    return refuse(`The Internal Projects is waiting on a database update. ${schemaBehindDetail(schema)}`, 503);
  }
  try {
    // With no token, requireApiPermission returned nothing, so there is a signed-in user.
    return NextResponse.json(await read(token ? SERVICE_ACTOR : await trackerActor(session!)));
  } catch (e) {
    if (e instanceof TrackerError) return refuse(e.message, STATUS[e.code] ?? 400);
    throw e;
  }
}
