import { hasPermission, type AppRole } from "@/lib/permissions";

// The Scheduler module is experimental (docs/scheduler/SPEC.md section 6). Two things must both
// hold before anyone sees it:
//
//   1. SCHEDULER_EXPERIMENTAL=1 in this server's environment. Local development only, until
//      decided otherwise. ELT holds every permission, so this flag, not the permission, is what
//      keeps the module out of production even once its code is merged.
//   2. The person holds scheduler:view.
//
// Pure (no Next, no database), so the rule is tested directly. The environment is a parameter
// for the tests; callers leave it out.

type Env = Record<string, string | undefined>;

export function schedulerExperimentalEnabled(env: Env = process.env): boolean {
  return env.SCHEDULER_EXPERIMENTAL === "1";
}

/** Whether to show the "Experimental Scheduler" tile on the tools page (`/`) to this role. */
export function showExperimentalSchedulerLink(role: AppRole | null | undefined, env: Env = process.env): boolean {
  return schedulerExperimentalEnabled(env) && hasPermission(role, "scheduler:view");
}
