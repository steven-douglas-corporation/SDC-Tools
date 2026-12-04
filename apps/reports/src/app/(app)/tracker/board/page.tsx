import { PAGE_SHELL } from "@/components/ui/classnames";
import { PageTitle } from "@/components/ui/Typography";
import { EmptyState } from "@/components/ui/EmptyState";
import { requirePagePermission } from "@/lib/require-permission";
import { trackerConfigured, trackerDb } from "@/modules/tracker/db";
import { trackerActor } from "@/modules/tracker/current-actor";
import { listProjects } from "@/modules/tracker/service/queries";
import { PortfolioBoard } from "@/modules/tracker/components/PortfolioBoard";
import { TrackerTabs } from "@/modules/tracker/components/TrackerTabs";

// The portfolio board: every project as a card, across columns by State. Thin like the other
// tracker pages (docs/MODULES.md) — it checks the app permission, works out who is asking, and
// hands the projects the person can see to the board component. The columns, lanes and ordering
// all live in src/modules/tracker.
export default async function TrackerBoardPage() {
  const session = await requirePagePermission("tracker:view");

  if (!trackerConfigured()) {
    return (
      <div className={PAGE_SHELL}>
        <PageTitle className="mb-4">Internal Projects</PageTitle>
        <EmptyState
          tone="warning"
          title="The Internal Projects is not set up on this server"
          message="It keeps its data in PostgreSQL, and TRACKER_DATABASE_URL is not set. Nothing is wrong with your account."
        />
      </div>
    );
  }

  const actor = await trackerActor(session);
  const projects = await listProjects(trackerDb, actor);

  return (
    <div className={PAGE_SHELL}>
      <PageTitle className="mb-1">Internal Projects</PageTitle>
      <TrackerTabs active="board" />
      <p className="mb-4 max-w-3xl text-sm text-sdc-gray-600">
        Every project as a card, in columns by <strong>State</strong>. Group by department to see each department&apos;s
        projects in its own lane. A card opens that project&apos;s own board.
      </p>
      <PortfolioBoard projects={projects} />
    </div>
  );
}
