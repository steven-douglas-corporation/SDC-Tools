import { notFound } from "next/navigation";
import { PAGE_SHELL } from "@/components/ui/classnames";
import { PageTitle } from "@/components/ui/Typography";
import { EmptyState } from "@/components/ui/EmptyState";
import { requirePagePermission } from "@/lib/require-permission";
import { schedulerExperimentalEnabled } from "@/modules/scheduler/experimental";
import { schedulerReadPool } from "@/modules/scheduler/db";
import { getSchedulerSchemaStatus, schemaStatusDetail } from "@/modules/scheduler/service/schema-status";

// Wraps every Scheduler page. Three checks, in this order:
//   1. SCHEDULER_EXPERIMENTAL=1, or the module does not exist: a 404 for everyone, ELT included.
//   2. scheduler:view.
//   3. The database has every table and column the module needs. If not, say so here instead
//      of letting each page fail on whichever column it reads, and render no page, so nothing
//      is saved against a database that is behind. Not set up at all is the page's to say.
export default async function SchedulerLayout({ children }: { children: React.ReactNode }) {
  if (!schedulerExperimentalEnabled()) notFound();
  await requirePagePermission("scheduler:view");

  const status = await getSchedulerSchemaStatus(schedulerReadPool());
  if (status.state === "ok" || status.state === "unconfigured") return children;

  return (
    <div className={PAGE_SHELL}>
      <PageTitle className="mb-4">Experimental Scheduler</PageTitle>
      <EmptyState
        tone="warning"
        title={status.state === "missing" ? "The Scheduler database is behind this app" : "The Scheduler database cannot be reached"}
        message={`Nothing is lost, and nothing is wrong with your account. ${schemaStatusDetail(status)}`}
      />
    </div>
  );
}
