// The Scheduler module is experimental (docs/scheduler/SPEC.md section 6). Two things must both
// hold before anyone sees it:
//
//   1. SCHEDULER_EXPERIMENTAL=1 in this server's environment. Local development only, until
//      decided otherwise. ELT holds every permission, so this flag, not the permission, is what
//      keeps the module out of production even once its code is merged.
//   2. The person holds scheduler:view.
//
// The permission is the ordinary route rule: /scheduler is a row of ROUTE_PERMISSIONS. The flag
// is applied once, to the list of pages a person may open (the layout's visibleHrefs and
// permittedRoutePaths), with hideSchedulerUnlessEnabled below. Everything that offers the module
// (the tool in lib/tools.ts, its sidebar menu, the launcher, the tools-page tile) reads that list,
// so without the flag there is no /scheduler path in it and nothing can offer the module.
//
// Pure (no Next, no database), so the rule is tested directly. The environment is a parameter
// for the tests; callers leave it out.

type Env = Record<string, string | undefined>;

export function schedulerExperimentalEnabled(env: Env = process.env): boolean {
  return env.SCHEDULER_EXPERIMENTAL === "1";
}

const isSchedulerRoute = (path: string): boolean => path === "/scheduler" || path.startsWith("/scheduler/");

/** The pages a person may open, less every Scheduler page unless the flag is on. */
export function hideSchedulerUnlessEnabled(paths: string[], env: Env = process.env): string[] {
  return schedulerExperimentalEnabled(env) ? paths : paths.filter((p) => !isSchedulerRoute(p));
}
