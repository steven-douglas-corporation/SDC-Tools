// The Scheduler module's tabs: the old Scheduler's sidebar (SDC_Scheduler/public/index.html), in
// the same order, one page each under /scheduler. The sidebar menu and the pages both read this
// list, so a label or a stage can only be written once.
//
// Left out: the old rail's "Reports" link (the tool launcher replaces it) and its Manual link.
//
// `group` is the heading the tab sits under in the sidebar. The groups keep the old order intact,
// and none shares a name with a Reports group: the sidebar saves a person's own link order per
// group name (lib/nav-order.ts), so a shared name would mix the two menus' orders.
//
// `stage` is when the tab is planned to be built (docs/scheduler/SPEC.md section 12). Null for
// Setup, which is built up as each part arrives.
//
// `icon` names one of the sidebar's own icons (SCHEDULER_ICONS in components/Sidebar.tsx). Pure
// data, so it is safe in a client component and in tests.

export type SchedulerIcon =
  | "timeline"
  | "star"
  | "clock"
  | "people"
  | "building"
  | "summary"
  | "money"
  | "checklist"
  | "wrench"
  | "box"
  | "make"
  | "document"
  | "chat"
  | "gear";

export interface SchedulerTab {
  id: string;
  label: string;
  href: string;
  group: string;
  /** One plain sentence: what the tab will do. */
  description: string;
  stage: number | null;
  icon: SchedulerIcon;
}

export const SCHEDULER_TABS: readonly SchedulerTab[] = [
  {
    id: "projects",
    label: "Projects",
    href: "/scheduler/projects",
    group: "Schedules",
    description: "Browse project schedules, sorted into active, sales and closed.",
    stage: 1,
    icon: "timeline",
  },
  {
    id: "favorites",
    label: "Favorites",
    href: "/scheduler/favorites",
    group: "Schedules",
    description: "Quick access to the schedules you have starred.",
    stage: 1,
    icon: "star",
  },
  {
    id: "recents",
    label: "Recents",
    href: "/scheduler/recents",
    group: "Schedules",
    description: "The schedules you opened most recently.",
    stage: 1,
    icon: "clock",
  },
  {
    id: "departments",
    label: "Departments",
    href: "/scheduler/departments",
    group: "Across projects",
    description:
      "A department's schedule: who has nothing to do, who has too much this week, and what is coming due.",
    stage: 4,
    icon: "people",
  },
  {
    id: "portal",
    label: "Portal",
    href: "/scheduler/portal",
    group: "Across projects",
    description:
      "Everything one customer can see about their projects: milestones, the promised and current FAT dates, what is done, what is running now and who is on it.",
    stage: 7,
    icon: "building",
  },
  {
    id: "execution-summary",
    label: "Execution Summary",
    href: "/scheduler/execution-summary",
    group: "Across projects",
    description:
      "Each active project's goal for the week: what we committed to, what we hit, what we missed and why, and what we are waiting on.",
    stage: 4,
    icon: "summary",
  },
  {
    id: "invoicing",
    label: "Invoicing",
    href: "/scheduler/invoicing",
    group: "Across projects",
    description:
      "Invoices past due, ready to send, sent and paid across every project, with the key milestones and the payment calendar.",
    stage: 5,
    icon: "money",
  },
  {
    id: "notes-and-actions",
    label: "Notes & Actions",
    href: "/scheduler/notes-and-actions",
    group: "Across projects",
    description: "One to-do list across every project, plus each project's starred key notes.",
    stage: 4,
    icon: "checklist",
  },
  {
    id: "service",
    label: "Service",
    href: "/scheduler/service",
    group: "Shop & service",
    description: "Customer service requests, the service log, internal work orders and service reports.",
    stage: 6,
    icon: "wrench",
  },
  {
    id: "shop-parts",
    label: "Shop Parts",
    href: "/scheduler/shop-parts",
    group: "Shop & service",
    description: "Parts in the SDC shop: their priority, finishing status and who owns them.",
    stage: 5,
    icon: "box",
  },
  {
    id: "mfg-tasks",
    label: "Mfg Tasks",
    href: "/scheduler/mfg-tasks",
    group: "Shop & service",
    description: "What the shop has to make, from Total ETO's in-house task list, ranked against the schedule's build dates.",
    stage: 5,
    icon: "make",
  },
  {
    id: "vendor-pos",
    label: "Vendor POs",
    href: "/scheduler/vendor-pos",
    group: "Shop & service",
    description: "POs sent to outside vendors: job, vendor, lead time, shipping and tracking, and status.",
    stage: 5,
    icon: "document",
  },
  {
    id: "ask",
    label: "Ask",
    href: "/scheduler/ask",
    group: "Assistant",
    description: "Ask the SDC assistant a question about projects and schedules.",
    stage: 6,
    icon: "chat",
  },
  {
    id: "setup",
    label: "Setup",
    href: "/scheduler/setup",
    group: "Settings",
    description: "Colors, defaults and estimate rules, and the module's connection status.",
    stage: null,
    icon: "gear",
  },
];

/** Where the module lands: Projects, as in the old app. */
export const SCHEDULER_HOME = SCHEDULER_TABS[0]!.href;

export function schedulerTab(id: string): SchedulerTab | undefined {
  return SCHEDULER_TABS.find((t) => t.id === id);
}

/** When a tab is planned, shown under "Not built yet" until it is built. */
export function plannedFor(tab: SchedulerTab): string {
  return tab.stage === null ? "Built up as each part arrives." : `Planned for stage ${tab.stage}.`;
}
