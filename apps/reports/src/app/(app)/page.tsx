import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { PAGE_SHELL, card } from "@/components/ui/classnames";
import { PageTitle } from "@/components/ui/Typography";
import { EmptyState } from "@/components/ui/EmptyState";
import { permittedRoutePaths } from "@/lib/pane-permissions";
import { getSchedulerBaseUrlForRequest } from "@/lib/scheduler-link";
import { withSchedulerSso } from "@/lib/scheduler-sso";
import { adminFor, toolsFor, type ToolId } from "@/lib/tools";

// The tools page: the site's bare address. One tile per tool the person has.
//
// Until 2026-11-19 this address was the Dashboard, which is now at /dashboard. Three things
// keep that move from being felt:
//
//   - A Dashboard link made before the move carries `m` (the month) or `tab`. It is sent on
//     to /dashboard with the same query, so bookmarks and old feedback links still open it.
//   - Someone with a single tool has nothing to choose between, so they go straight to it.
//     For a role with Reports alone that is the Dashboard, or the first report they hold:
//     the same place this address took them before.
//   - Saved tabs and split views that name "/" are read as the Dashboard (lib/split-view.ts).
//
// Every signed-in person may open this page. What it shows is decided by the same list the
// sidebar filters on, so a tile never leads to a page the role is refused.

const ICONS: Record<ToolId | "scheduler" | "admin", React.ReactNode> = {
  reports: (
    <>
      <line x1="4" y1="20" x2="4" y2="11" />
      <line x1="10" y1="20" x2="10" y2="5" />
      <line x1="16" y1="20" x2="16" y2="14" />
      <line x1="22" y1="20" x2="22" y2="8" />
    </>
  ),
  scheduler: (
    <>
      <line x1="4" y1="6" x2="14" y2="6" />
      <line x1="8" y1="12" x2="20" y2="12" />
      <line x1="5" y1="18" x2="15" y2="18" />
    </>
  ),
  admin: (
    <>
      <circle cx="13" cy="12" r="3.2" />
      <path
        d="M13 3.6v2.3M13 18.1v2.3M21.4 12h-2.3M6.9 12H4.6M18.9 6.1l-1.6 1.6M8.7 16.3l-1.6 1.6M18.9 17.9l-1.6-1.6M8.7 7.7 7.1 6.1"
        strokeLinecap="round"
      />
    </>
  ),
};

function TileIcon({ of }: { of: ToolId | "scheduler" | "admin" }) {
  return (
    <svg
      viewBox="0 0 26 24"
      width="26"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      className="text-sdc-blue"
      aria-hidden="true"
    >
      {ICONS[of]}
    </svg>
  );
}

const TILE = `${card("p-5")} flex h-full flex-col hover:border-sdc-blue focus-visible:border-sdc-blue`;

export default async function ToolsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  if (params.m !== undefined || params.tab !== undefined) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      for (const v of Array.isArray(value) ? value : [value]) if (v !== undefined) query.append(key, v);
    }
    redirect(`/dashboard?${query.toString()}`);
  }

  const session = await auth();
  const permitted = permittedRoutePaths(session?.user?.role ?? "ALL");
  const tools = toolsFor(permitted);
  const admin = adminFor(permitted);
  // One place to go and nothing to choose — skip the grid. An admin always has a choice (the
  // Admin tile beside their tool), so they keep the grid.
  if (tools.length === 1 && !admin) redirect(tools[0]!.href);

  // The Experimental Scheduler is a tool, but its tile is drawn after the old Project Scheduler's
  // so the two sit side by side. `permitted` has no /scheduler path without the flag, so this is
  // undefined in production, ELT included.
  const experimentalScheduler = tools.find((t) => t.id === "scheduler");
  const schedulerUrl = withSchedulerSso(
    `${await getSchedulerBaseUrlForRequest()}/?view=projects`,
    session?.user?.email,
  );

  return (
    <div className={PAGE_SHELL}>
      <PageTitle className="mb-1">Your tools</PageTitle>
      <p className="mb-5 text-sm text-sdc-gray-600">Pick one to open it. Its menu appears in the sidebar.</p>
      {tools.length === 0 && !admin ? (
        <EmptyState
          title="Nothing is switched on for your account yet"
          message="Ask an administrator to give your role access to the pages you need."
        />
      ) : (
        <ul className="grid max-w-4xl gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tools.filter((t) => t.id !== "scheduler").map((t) => (
            <li key={t.id}>
              <Link href={t.href} className={TILE}>
                <TileIcon of={t.id} />
                <span className="mt-3 block text-base font-semibold text-sdc-navy">{t.label}</span>
                <span className="mt-0.5 block text-sm text-sdc-gray-600">{t.description}</span>
              </Link>
            </li>
          ))}
          {schedulerUrl && (
            <li>
              {/* A different app on another port, so a plain link in a new tab: the same
                  choice the sidebar's own Project Scheduler link makes outside the shell. */}
              <a href={schedulerUrl} target="_blank" rel="noopener noreferrer" className={TILE}>
                <TileIcon of="scheduler" />
                <span className="mt-3 block text-base font-semibold text-sdc-navy">Project Scheduler</span>
                <span className="mt-0.5 block text-sm text-sdc-gray-600">A separate app. Opens in a new tab.</span>
              </a>
            </li>
          )}
          {/* The Scheduler being rebuilt inside this app (docs/scheduler/SPEC.md section 6), beside
              the one it replaces. Needs SCHEDULER_EXPERIMENTAL=1 on the server AND scheduler:view
              (see experimentalScheduler above), so production never shows it, ELT included. */}
          {experimentalScheduler && (
            <li>
              <Link href={experimentalScheduler.href} className={TILE}>
                <TileIcon of="scheduler" />
                <span className="mt-3 block text-base font-semibold text-sdc-navy">{experimentalScheduler.label}</span>
                <span className="mt-0.5 block text-sm text-sdc-gray-600">{experimentalScheduler.description}</span>
              </Link>
            </li>
          )}
          {admin && (
            <li>
              <Link href={admin.href} className={TILE}>
                <TileIcon of="admin" />
                <span className="mt-3 block text-base font-semibold text-sdc-navy">{admin.label}</span>
                <span className="mt-0.5 block text-sm text-sdc-gray-600">{admin.description}</span>
              </Link>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
