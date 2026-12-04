// THE single source of the application version inside this app.
//
// The number is the SDC app's one version, "3.0.57+9e6c472": the VERSION file at the top of
// the repository, how many changes have reached master since it was last edited, and the
// commit the build was made from. scripts/app-version.js (repository root) works it out and
// next.config.ts bakes it in at build time as NEXT_PUBLIC_APP_VERSION. Nobody raises a number
// by hand, and nothing else in the app may declare a version.
//
// The whole value is what is stamped on records (change log, exports, refresh runs), so
// "which build wrote this?" has an answer; the longest column that holds it is 32 characters.
//
// It is baked into the bundle, so a running process keeps reporting the build it was made
// from, which is the correct behaviour for "what am I actually running".
export const APP_VERSION: string = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0-dev";

/** When this build was made, as an ISO time. Null outside a build (tests, scripts). */
export const APP_BUILT_AT: string | null = process.env.NEXT_PUBLIC_APP_BUILT_AT ?? null;

// What the UI shows. Kept here so every surface that displays it — the sidebar
// today, an About dialog or an audit record tomorrow — formats it identically.
export function appVersionLabel(): string {
  return `Version ${APP_VERSION}`;
}

/** The part people read and quote: "3.0.57", without the commit after the plus sign. */
export function shortVersion(version: string = APP_VERSION): string {
  return version.split("+")[0]!;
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
 * What the sidebar shows: the version and when the app was last updated,
 * "Version 3.0.57 · Dec 3, 9:34 PM". The time answers the question people actually have
 * ("is my change in yet?"); the number is what they quote. Just the version when the build
 * time is missing or unreadable.
 */
export function appBuildLabel(builtAt: string | null = APP_BUILT_AT, version: string = APP_VERSION): string {
  const label = `Version ${shortVersion(version)}`;
  const at = builtAt ? new Date(builtAt) : null;
  if (!at || Number.isNaN(at.getTime())) return label;
  return `${label} · ${BUILT.format(at)}`;
}
