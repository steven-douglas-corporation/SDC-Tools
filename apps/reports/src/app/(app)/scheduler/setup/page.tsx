import { PAGE_SHELL } from "@/components/ui/classnames";
import { PageTitle, SectionTitle } from "@/components/ui/Typography";
import { requirePagePermission } from "@/lib/require-permission";
import { schedulerReadPool, schedulerServiceConfigured } from "@/modules/scheduler/db";
import { schedulerActor } from "@/modules/scheduler/current-actor";
import { plannedFor, schedulerTab } from "@/modules/scheduler/nav";
import { getSchedulerSchemaStatus, schemaStatusDetail } from "@/modules/scheduler/service/schema-status";
import { legacyListenerStatus, type ListenerStatus } from "@/modules/scheduler/service/legacy-listener";

// The Scheduler module's Setup tab. The old app's Setup holds its system status, so the
// connections a developer needs to see on the side-by-side rig are here (docs/scheduler/SPEC.md,
// stage 0). Colors, defaults and estimate rules arrive with the parts that use them. The layout
// has already checked the experimental flag, the permission and the schema.

function oldAppLink(s: ListenerStatus): string {
  const last = s.lastEvent && s.lastEventAt ? ` Last change heard: ${s.lastEvent} at ${s.lastEventAt}.` : "";
  switch (s.mode) {
    case "socket":
      return `Listening to the old Scheduler at ${s.url}.${last}`;
    case "polling":
      return `The old Scheduler's socket is not connected, so the database is polled every few seconds.${s.lastPollError ? ` Last poll failed: ${s.lastPollError}` : ""}${last}`;
    case "off":
      return "Not listening: SCHEDULER_LEGACY_URL is not set.";
  }
}

export default async function SchedulerSetupPage() {
  const session = await requirePagePermission("scheduler:view");
  const tab = schedulerTab("setup")!;
  const schema = await getSchedulerSchemaStatus(schedulerReadPool());
  const actor = schema.state === "ok" ? await schedulerActor(session) : null;

  const rows: [string, string][] = [
    ["Database", schemaStatusDetail(schema)],
    ["Write login", schedulerServiceConfigured() ? "Set." : "SCHEDULER_SERVICE_DATABASE_URL is not set, so nothing can be saved."],
    ["Old app", oldAppLink(legacyListenerStatus())],
  ];
  if (actor) rows.push(["Your changes are recorded as", actor.name]);

  return (
    <div className={PAGE_SHELL}>
      <PageTitle className="mb-1">{tab.label}</PageTitle>
      <p className="mb-6 max-w-3xl text-sm text-sdc-gray-600">{tab.description}</p>
      <SectionTitle className="mb-3">Connection</SectionTitle>
      <dl className="grid max-w-3xl grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="font-semibold text-sdc-navy">{label}</dt>
            <dd className="text-sdc-gray-600">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-6 max-w-3xl text-sm text-sdc-gray-600">
        Colors, defaults and estimate rules are not built yet. {plannedFor(tab)}
      </p>
    </div>
  );
}
