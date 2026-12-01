import { notFound } from "next/navigation";
import { PAGE_SHELL } from "@/components/ui/classnames";
import { PageTitle } from "@/components/ui/Typography";
import { EmptyState } from "@/components/ui/EmptyState";
import { requirePagePermission } from "@/lib/require-permission";
import { plannedFor, schedulerTab } from "@/modules/scheduler/nav";

// One placeholder page for each Scheduler tab that is not built yet (modules/scheduler/nav.ts).
// A tab gets its own folder when it is built, which Next prefers over this one, and Setup already
// has its own. The layout has already checked the experimental flag, the permission and the schema.
export default async function SchedulerTabPage({ params }: { params: Promise<{ tab: string }> }) {
  await requirePagePermission("scheduler:view");
  const tab = schedulerTab((await params).tab);
  if (!tab) notFound();

  return (
    <div className={PAGE_SHELL}>
      <PageTitle className="mb-1">{tab.label}</PageTitle>
      <p className="mb-6 max-w-3xl text-sm text-sdc-gray-600">{tab.description}</p>
      <EmptyState className="max-w-3xl" title="Not built yet" message={plannedFor(tab)} />
    </div>
  );
}
