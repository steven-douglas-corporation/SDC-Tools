import { notFound, redirect } from "next/navigation";
import { schedulerExperimentalEnabled } from "@/modules/scheduler/experimental";
import { SCHEDULER_HOME } from "@/modules/scheduler/nav";

// The module's bare address lands on Projects, as the old Scheduler does. The connection status
// that used to be here is on Setup now. The flag is checked here as well as in the layout, so
// without it this address is a 404 and never a redirect to one.
export default function SchedulerPage() {
  if (!schedulerExperimentalEnabled()) notFound();
  redirect(SCHEDULER_HOME);
}
