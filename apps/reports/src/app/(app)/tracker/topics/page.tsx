import { notFound } from "next/navigation";
import { PAGE_SHELL } from "@/components/ui/classnames";
import { PageTitle } from "@/components/ui/Typography";
import { requirePagePermission } from "@/lib/require-permission";
import { hasPermission } from "@/lib/permissions";
import { trackerConfigured, trackerDb } from "@/modules/tracker/db";
import { trackerActor } from "@/modules/tracker/current-actor";
import { listTopics, mayEditTopics } from "@/modules/tracker/service/topics";
import { Topics } from "@/modules/tracker/components/Topics";
import { TrackerTabs } from "@/modules/tracker/components/TrackerTabs";

// The company's list of topics. "TOPICS" is a reserved project key (service/projects.ts) so
// this page can never be shadowed by a project's board.
//
// Anyone who can open Internal Projects can read the list. Changing it is for those who may
// arrange the portfolio, and the service refuses anyone else whatever this page shows.
export default async function TrackerTopicsPage() {
  const session = await requirePagePermission("tracker:view");
  if (!trackerConfigured()) notFound();
  const actor = await trackerActor(session);
  const topics = await listTopics(trackerDb, { withRetired: true });
  const canEdit = hasPermission(session.user.role, "tracker:edit") && (await mayEditTopics(trackerDb, actor));

  return (
    <div className={PAGE_SHELL}>
      <PageTitle className="mb-1">Internal Projects</PageTitle>
      <TrackerTabs active="topics" />
      <p className="mb-2 max-w-3xl text-sm text-sdc-gray-600">
        A topic is the part of the business a project&apos;s work belongs to. Each project is given one on its Settings
        tab, and work is added up by topic: on Version History, the changes made to SDC Tools can be shown by topic.
      </p>
      <p className="mb-4 max-w-3xl text-sm text-sdc-gray-600">
        Rewording a topic changes it everywhere at once. A topic that is no longer wanted is retired, not deleted: what
        already has it keeps it, and it is no longer offered.
        {canEdit ? "" : " Only someone who may arrange the portfolio can change this list."}
      </p>
      <Topics topics={topics} canEdit={canEdit} />
    </div>
  );
}
