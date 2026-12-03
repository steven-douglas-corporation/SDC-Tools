"use client";

import Link from "next/link";
import { useState } from "react";
import type { ProjectListItem } from "../service/queries";
import { OPEN_STATES, STATE_LABEL, STATE_ORDER, hours, shortDate } from "./format";

// The portfolio board: every project is a card, laid out across columns by State (Planned,
// Active, On hold, …) — the whole-company counterpart to a single project's own task board.
// Optionally the projects are gathered into horizontal lanes by the department they are for,
// reusing the swimlane shape the project board has.
//
// It is a read-only view: a card links through to that project's own board. Moving a project
// between states is a lifecycle change with its own rules (a project cannot go active while it
// is still missing a justification, value or department), so that is left to the project page
// rather than a drag here.

/** How the board is split into horizontal lanes: not at all, or one lane per department. */
type LaneBy = "none" | "department";

/** The lane for projects with no department recorded. Kept last, after the real lanes. */
const NO_LANE = "__none__";

// The top border colour of each State column, so the columns read at a glance the way the
// project board's status columns do.
const STATE_TONE: Record<string, string> = {
  planned: "border-t-sdc-border",
  active: "border-t-sdc-blue",
  on_hold: "border-t-sdc-yellow",
  completed: "border-t-sdc-green",
  cancelled: "border-t-sdc-border",
};

/** Rank first (nulls last), then key, so a column reads in company-rank order like the list. */
function byRank(a: ProjectListItem, b: ProjectListItem): number {
  const ar = a.portfolioRank ?? Number.POSITIVE_INFINITY;
  const br = b.portfolioRank ?? Number.POSITIVE_INFINITY;
  return ar - br || a.key.localeCompare(b.key);
}

function ProjectCard({ p }: { p: ProjectListItem }) {
  // Late only when both a forecast and a target exist and the forecast lands past the target.
  const late = p.forecastFinish != null && p.targetDate != null && p.forecastFinish > p.targetDate;
  return (
    <li className="rounded-lg border border-sdc-border bg-white p-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <Link href={`/tracker/${p.key}`} className="font-mono text-xs font-semibold text-sdc-blue hover:underline">
          {p.key}
        </Link>
        {p.portfolioRank != null && (
          <span className="rounded bg-sdc-gray-100 px-1.5 py-0.5 text-micro font-semibold text-sdc-gray-600">
            #{p.portfolioRank}
          </span>
        )}
      </div>
      <Link href={`/tracker/${p.key}`} className="mt-0.5 block text-sm font-semibold text-sdc-navy hover:underline">
        {p.name}
      </Link>
      {p.forGroupName && <p className="mt-0.5 text-sdc-gray-600">{p.forGroupName}</p>}
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sdc-gray-600">
        {p.taskCount > 0 && (
          <span>
            {p.doneCount}/{p.taskCount} done
          </span>
        )}
        {p.remainingHours > 0 && <span>{hours(p.remainingHours)} left</span>}
        {p.forecastFinish && (
          <span className={late ? "font-semibold text-sdc-red-text" : ""}>Forecast {shortDate(p.forecastFinish)}</span>
        )}
      </div>
      {p.atRisk === true && <p className="mt-1 font-semibold text-sdc-red-text">At risk</p>}
    </li>
  );
}

export function PortfolioBoard({ projects }: { projects: ProjectListItem[] }) {
  const [laneBy, setLaneBy] = useState<LaneBy>("none");

  // The columns: the open states are always shown (an empty Planned column is still meaningful),
  // plus completed or cancelled only when a project actually sits there. Kept in STATE_ORDER.
  const present = new Set(projects.map((p) => p.state));
  const columns = STATE_ORDER.filter((s) => OPEN_STATES.includes(s) || present.has(s));

  const inState = (s: string) => projects.filter((p) => p.state === s).sort(byRank);

  const options: [LaneBy, string][] = [
    ["none", "None"],
    ["department", "Department"],
  ];

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-sdc-gray-600">Group by</span>
      <div className="flex overflow-hidden rounded-md border border-sdc-border text-sm">
        {options.map(([value, label], i) => (
          <button
            key={value}
            type="button"
            aria-pressed={laneBy === value}
            onClick={() => setLaneBy(value)}
            className={`px-3 py-1.5 ${i > 0 ? "border-l border-sdc-border" : ""} ${
              laneBy === value ? "bg-sdc-blue font-semibold text-white" : "bg-white text-sdc-navy hover:bg-sdc-gray-100"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );

  if (projects.length === 0) {
    return (
      <div className="space-y-4">
        {toolbar}
        <p className="text-sm text-sdc-gray-600">No projects to show.</p>
      </div>
    );
  }

  const columnHead = (s: string, count: number) => (
    <h2
      className={`flex items-center justify-between rounded-t-md border-t-4 px-2 py-1 text-sm font-semibold text-sdc-navy ${
        STATE_TONE[s] ?? "border-t-sdc-border"
      }`}
    >
      {STATE_LABEL[s] ?? s}
      <span className="text-xs font-normal text-sdc-gray-600">{count}</span>
    </h2>
  );

  // The flat board: one column per state.
  if (laneBy === "none") {
    return (
      <div className="space-y-4">
        {toolbar}
        <div className="flex gap-3 overflow-x-auto pb-2">
          {columns.map((s) => {
            const here = inState(s);
            return (
              <section
                key={s}
                aria-label={STATE_LABEL[s] ?? s}
                className="flex w-72 shrink-0 flex-col rounded-xl border border-t-4 border-sdc-border bg-background p-2"
              >
                {columnHead(s, here.length)}
                <ul className="mt-2 flex min-h-16 flex-1 flex-col gap-2">
                  {here.map((p) => (
                    <ProjectCard key={p.id} p={p} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      </div>
    );
  }

  // The grouped board: projects fall into a lane by the department they are for. The state
  // columns run across; each project appears once, in its state, inside its lane.
  const laneOrder: Array<number | null> = [];
  const seen = new Set<number | null>();
  for (const p of [...projects].sort(byRank)) {
    const id = p.forGroupId;
    if (!seen.has(id)) {
      seen.add(id);
      laneOrder.push(id);
    }
  }
  // Real departments first, then the catch-all for projects with none.
  const lanes = [...laneOrder.filter((id) => id != null), ...(seen.has(null) ? [null] : [])];
  const nameFor = (id: number | null) =>
    id == null ? "No department yet" : (projects.find((p) => p.forGroupId === id)?.forGroupName ?? "Department");
  const template = { gridTemplateColumns: `200px repeat(${columns.length}, 288px)` };

  return (
    <div className="space-y-4">
      {toolbar}
      <div className="overflow-x-auto pb-2">
        {/* The column titles, once across the top; the counts are the company totals for the state. */}
        <div className="grid gap-3" style={template}>
          <div />
          {columns.map((s) => (
            <div key={s}>{columnHead(s, inState(s).length)}</div>
          ))}
        </div>
        {lanes.map((id) => {
          const laneProjects = projects.filter((p) => p.forGroupId === id);
          const count = laneProjects.length;
          return (
            <div key={id ?? NO_LANE} className="mt-3 grid gap-3" style={template}>
              <div className="self-start rounded-xl border border-l-4 border-sdc-border border-l-sdc-blue bg-background p-2">
                <p className="text-sm font-semibold text-sdc-navy">{nameFor(id)}</p>
                <p className="mt-1 text-xs text-sdc-gray-600">
                  {count} {count === 1 ? "project" : "projects"}
                </p>
              </div>
              {columns.map((s) => {
                const cell = laneProjects.filter((p) => p.state === s).sort(byRank);
                return (
                  <section
                    key={s}
                    aria-label={`${nameFor(id)} · ${STATE_LABEL[s] ?? s}`}
                    className="rounded-xl border border-sdc-border bg-background p-2"
                  >
                    <ul className="flex min-h-16 flex-col gap-2">
                      {cell.map((p) => (
                        <ProjectCard key={p.id} p={p} />
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
