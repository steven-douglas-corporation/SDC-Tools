// THE single source of the application version.
//
// The number itself lives in package.json (the one place a version already had to
// be maintained) and is injected at build time by next.config.ts as
// NEXT_PUBLIC_APP_VERSION. Nothing else in the app may declare a version — that is
// the whole point of this file existing rather than a string in the sidebar.
//
// Why not import package.json here: this module is read by a CLIENT component (the
// sidebar), and importing package.json would bundle the entire dependency list into
// the browser payload. The build-time env var carries the one field that is wanted.
//
// The number in package.json is raised by hand, and in practice never was: every build said
// "1.0.0". So next.config.ts adds the commit the build was made from, "1.0.0+9e6c472", which
// is what tells one build from the next. Nobody has to remember to do anything. This is also
// what is stamped on records (change log, exports, refresh runs), so "which build wrote this?"
// has an answer; the longest column that holds it is 32 characters.
//
// The value is baked into the bundle at build time, so a running process keeps reporting the
// build it was made from — which is the correct behaviour for "what am I actually running".
export const APP_VERSION: string = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0-dev";

/** When this build was made, as an ISO time. Null outside a build (tests, scripts). */
export const APP_BUILT_AT: string | null = process.env.NEXT_PUBLIC_APP_BUILT_AT ?? null;

// What the UI shows. Kept here so every surface that displays it — the sidebar
// today, an About dialog or an audit record tomorrow — formats it identically.
export function appVersionLabel(): string {
  return `Version ${APP_VERSION}`;
}

// SDC's local time, named rather than taken from the machine, so the server and the browser
// write the same words (see lib/audit-time.ts).
const BUILT = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/**
 * What the sidebar shows: when the app was last updated, "Updated Dec 3, 9:34 PM". That is
 * the question people actually have ("is my change in yet?"), and a number that never moved
 * could not answer it. Falls back to the version when the build time is missing or unreadable.
 */
export function appBuildLabel(builtAt: string | null = APP_BUILT_AT): string {
  const at = builtAt ? new Date(builtAt) : null;
  if (!at || Number.isNaN(at.getTime())) return appVersionLabel();
  return `Updated ${BUILT.format(at)}`;
}
