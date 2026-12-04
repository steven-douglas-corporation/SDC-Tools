"use client";

import { useState } from "react";
import {
  COVERAGE_LABEL,
  DOMAINS,
  FEED_LABEL,
  JOB_FLOW,
  RELATIONSHIPS,
  SYSTEMS,
  builtCount,
  coverageOf,
  entityCoverage,
  type Coverage,
  type Entity,
  type SystemFeed,
  type SystemId,
} from "@/lib/business-model";
import { shortName, type WarehouseModel } from "@/lib/warehouse-model-shape";

// The business flow and the conceptual model, drawn above the dimensional model on the
// Warehouse Model page. What the business does is in lib/business-model.ts; whether a
// warehouse table is built is looked up in the model the page read from the catalog.
//
// Both work like the dimensional picture below them: select something to see its detail
// and what it connects to, select it again (or click off it) to see everything.

const COVERAGE_CLASS: Record<Coverage, string> = {
  built: "border-sdc-green-text bg-sdc-green-bg text-sdc-green-text",
  planned: "border-sdc-blue bg-white text-sdc-blue-dark",
  proposed: "border-dashed border-sdc-blue bg-white text-sdc-blue-dark",
  missing: "border-sdc-red-border bg-sdc-red-bg text-sdc-red-text",
};

const COVERAGE_STROKE: Record<Coverage, string> = {
  built: "var(--sdc-green-text)",
  planned: "var(--sdc-blue)",
  proposed: "var(--sdc-blue)",
  missing: "var(--sdc-red-text)",
};
const COVERAGE_FILL: Record<Coverage, string> = {
  built: "var(--sdc-green-bg)",
  planned: "white",
  proposed: "white",
  missing: "var(--sdc-red-bg)",
};

const FEED_DOT: Record<SystemFeed, string> = {
  copied: "bg-sdc-green-text",
  not_yet: "bg-sdc-yellow-text",
  outside: "bg-sdc-border",
};

const LABEL = "text-note font-semibold uppercase tracking-wider text-sdc-muted";
const CHIP = "inline-flex items-center rounded border px-1.5 py-0.5 text-xs";

function TableChip({ model, table }: { model: WarehouseModel; table: string }) {
  const coverage = coverageOf(model, table);
  return (
    <span className={`${CHIP} font-mono ${COVERAGE_CLASS[coverage]}`} title={`${table}: ${COVERAGE_LABEL[coverage]}`}>
      {shortName(table)}
      <span className="sr-only">, {COVERAGE_LABEL[coverage]}</span>
    </span>
  );
}

function TableChips({ model, tables }: { model: WarehouseModel; tables: string[] }) {
  if (tables.length === 0) return <span className={`${CHIP} ${COVERAGE_CLASS.missing}`}>No warehouse table in the design</span>;
  return (
    <span className="flex flex-wrap gap-1.5">
      {tables.map((t) => (
        <TableChip key={t} model={model} table={t} />
      ))}
    </span>
  );
}

function SystemChip({ id }: { id: SystemId }) {
  const s = SYSTEMS[id];
  return (
    <span className="inline-flex items-center gap-1.5 text-sm text-sdc-gray-600" title={`${s.name}: ${FEED_LABEL[s.feed]}`}>
      <i className={`inline-block h-2 w-2 flex-none rounded-full ${FEED_DOT[s.feed]}`} aria-hidden="true" />
      {s.name}
      <span className="sr-only">, {FEED_LABEL[s.feed]}</span>
    </span>
  );
}

export function BusinessLegend() {
  const dot = "inline-block h-2 w-2 rounded-full";
  return (
    <div className="flex flex-col gap-2 text-xs text-sdc-muted">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="font-semibold">Warehouse table</span>
        {(["built", "planned", "proposed", "missing"] as const).map((c) => (
          <span key={c} className={`${CHIP} font-mono ${COVERAGE_CLASS[c]}`}>
            {COVERAGE_LABEL[c]}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="font-semibold">System</span>
        {(["copied", "not_yet", "outside"] as const).map((f) => (
          <span key={f} className="inline-flex items-center gap-1.5">
            <i className={`${dot} ${FEED_DOT[f]}`} aria-hidden="true" />
            {FEED_LABEL[f]}
          </span>
        ))}
      </div>
    </div>
  );
}

// ── Business flow ────────────────────────────────────────────────────────────

/** The job's stages as one strip, left to right. Select a stage for its teams, systems, dates and tables. */
export function BusinessFlow({ model }: { model: WarehouseModel }) {
  const [picked, setPicked] = useState<number | null>(0);
  const stage = picked === null ? null : JOB_FLOW[picked];

  return (
    <div className="flex flex-col gap-4">
      <div className="overflow-x-auto rounded-md border border-sdc-border bg-white p-3" onClick={() => setPicked(null)}>
        <ol className="flex min-w-[1000px] items-stretch">
          {JOB_FLOW.map((s, i) => {
            const built = builtCount(model, s.tables);
            const on = picked === i;
            return (
              <li key={s.name} className="flex min-w-0 flex-1 items-stretch">
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={(e) => {
                    e.stopPropagation();
                    setPicked(on ? null : i);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setPicked(null);
                  }}
                  className={`flex min-w-0 flex-1 cursor-pointer flex-col gap-1.5 rounded-md border-2 px-2 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-sdc-blue ${
                    on ? "border-sdc-navy bg-sdc-blue-light" : "border-sdc-border bg-white hover:border-sdc-blue-100"
                  } ${picked !== null && !on ? "opacity-60" : ""}`}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="flex h-5 w-5 flex-none items-center justify-center rounded-full bg-sdc-navy text-note font-semibold text-white">
                      {i + 1}
                    </span>
                    {s.code && <span className="font-mono text-note text-sdc-muted">{s.code}</span>}
                  </span>
                  <span className="text-xs font-semibold leading-tight text-sdc-navy">{s.name}</span>
                  <span className="mt-auto flex flex-col gap-1">
                    <span className="flex h-1.5 overflow-hidden rounded-full bg-sdc-gray-100" aria-hidden="true">
                      <span className="bg-sdc-green-text" style={{ width: `${(built / s.tables.length) * 100}%` }} />
                    </span>
                    <span className="text-note text-sdc-muted">
                      {built} of {s.tables.length} tables built
                    </span>
                  </span>
                </button>
                {i < JOB_FLOW.length - 1 && (
                  <span className="flex w-5 flex-none items-center justify-center text-sdc-muted" aria-hidden="true">
                    →
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      </div>

      {!stage && (
        <p aria-live="polite" className="min-h-24 border-l-[3px] border-sdc-border py-1 pl-3.5 text-sm text-sdc-muted">
          Select a stage to see who does it, the systems it runs in, the dates that mark it and its warehouse tables.
        </p>
      )}
      {stage && (
        <div aria-live="polite" className="flex flex-col gap-3 border-l-[3px] border-sdc-navy py-1 pl-3.5">
          <div>
            <h3 className="text-base font-semibold text-sdc-navy">{stage.name}</h3>
            <p className="text-xs text-sdc-muted">
              {stage.starts} <span aria-hidden="true">→</span>
              <span className="sr-only">to</span> {stage.ends}
            </p>
          </div>
          <p className="max-w-3xl text-sm leading-snug text-sdc-gray-600">{stage.summary}</p>
          <div className="grid grid-cols-1 gap-x-8 gap-y-4 md:grid-cols-3">
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <div className={LABEL}>Who</div>
                <div className="text-sm text-sdc-gray-600">{stage.teams.join(", ")}</div>
              </div>
              <div className="flex flex-col gap-1">
                <div className={LABEL}>Systems</div>
                <div className="flex flex-col gap-0.5">
                  {stage.systems.map((id) => (
                    <SystemChip key={id} id={id} />
                  ))}
                </div>
              </div>
            </div>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <div className={LABEL}>Dates that mark it</div>
                <ul className="flex flex-col gap-1 text-sm text-sdc-gray-600">
                  {stage.dates.map((d) => (
                    <li key={d.name} className="flex gap-1.5">
                      <span className={`flex-none font-semibold ${d.inWarehouse ? "text-sdc-green-text" : "text-sdc-yellow-text"}`} aria-hidden="true">
                        {d.inWarehouse ? "●" : "○"}
                      </span>
                      <span>
                        {d.name}
                        <span className="text-sdc-muted">
                          {" "}
                          ({SYSTEMS[d.system].name}
                          {d.inWarehouse ? "" : ", not in the warehouse yet"})
                        </span>
                        {d.note && <span className="block text-xs text-sdc-muted">{d.note}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
              {stage.payment && (
                <div className="flex flex-col gap-1">
                  <div className={LABEL}>Payment milestone due</div>
                  <div className="text-sm text-sdc-gray-600">{stage.payment}</div>
                </div>
              )}
            </div>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <div className={LABEL}>Warehouse tables</div>
                <TableChips model={model} tables={stage.tables} />
              </div>
              {stage.openQuestion && (
                <div className="flex flex-col gap-1">
                  <div className={LABEL}>Open question</div>
                  <div className="text-sm text-sdc-gray-600">{stage.openQuestion}</div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Conceptual model ─────────────────────────────────────────────────────────

const WIDTH = 1040;
const COLS = 4;
const DOMAIN_W = 245;
const DOMAIN_GAP = 15;
const SIDE = (WIDTH - COLS * DOMAIN_W - (COLS - 1) * DOMAIN_GAP) / 2;
const HEAD = 30;
const BOX_H = 28;
const BOX_STEP = 37;
const BOX_W = 180;
const BOX_INSET = 14; // left of the box; the wider gap on its right carries links inside a domain
const ROW_GAP = 46;
const TOP = 6;

type Box = { entity: Entity; domain: string; col: number; x: number; y: number };

function placeEntities(): { boxes: Map<string, Box>; domainH: number; height: number } {
  const most = Math.max(...DOMAINS.map((d) => d.entities.length));
  const domainH = HEAD + most * BOX_STEP + 8;
  const rows = Math.ceil(DOMAINS.length / COLS);
  const boxes = new Map<string, Box>();
  DOMAINS.forEach((d, i) => {
    const col = i % COLS;
    const dx = SIDE + col * (DOMAIN_W + DOMAIN_GAP);
    const dy = TOP + Math.floor(i / COLS) * (domainH + ROW_GAP);
    d.entities.forEach((entity, j) => boxes.set(entity.name, { entity, domain: d.name, col, x: dx + BOX_INSET, y: dy + HEAD + j * BOX_STEP }));
  });
  return { boxes, domainH, height: TOP * 2 + rows * domainH + (rows - 1) * ROW_GAP };
}

/** A curve from one entity's box to another's, leaving and arriving on the sides that face each other. */
function linkPath(a: Box, b: Box): string {
  const ay = a.y + BOX_H / 2;
  const by = b.y + BOX_H / 2;
  if (a.col === b.col) {
    // Same column: loop out through the gutter on the right of the boxes.
    const x = a.x + BOX_W;
    const out = x + (a.domain === b.domain ? 26 : 40);
    return `M${x},${ay} C${out},${ay} ${out},${by} ${x},${by}`;
  }
  const x1 = b.col > a.col ? a.x + BOX_W : a.x;
  const x2 = b.col > a.col ? b.x : b.x + BOX_W;
  const mid = (x1 + x2) / 2;
  return `M${x1},${ay} C${mid},${ay} ${mid},${by} ${x2},${by}`;
}

/** The domains and entities as a picture, a line for every relationship, with the sentences below. */
export function ConceptualModel({ model }: { model: WarehouseModel }) {
  const { boxes, domainH, height } = placeEntities();
  const [picked, setPicked] = useState<string | null>(null);
  const toggle = (name: string) => setPicked((now) => (now === name ? null : name));

  const linked = new Set<string>();
  if (picked) {
    linked.add(picked);
    for (const r of RELATIONSHIPS) {
      if (r.from === picked) linked.add(r.to);
      if (r.to === picked) linked.add(r.from);
    }
  }
  const pickedBox = picked ? boxes.get(picked) : undefined;
  const sentences = picked ? RELATIONSHIPS.filter((r) => r.from === picked || r.to === picked) : RELATIONSHIPS;

  return (
    <div className="flex flex-col gap-4">
      <div className="overflow-x-auto rounded-md border border-sdc-border bg-white">
        <svg
          viewBox={`0 0 ${WIDTH} ${height}`}
          className="block h-auto w-full min-w-[940px]"
          role="group"
          aria-label="Business entities grouped by domain, linked by their relationships"
          onClick={() => setPicked(null)}
        >
          <defs>
            <marker id="rel-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0.5 L7,4 L0,7.5 z" fill="var(--sdc-navy)" />
            </marker>
          </defs>

          {DOMAINS.map((d, i) => {
            const x = SIDE + (i % COLS) * (DOMAIN_W + DOMAIN_GAP);
            const y = TOP + Math.floor(i / COLS) * (domainH + ROW_GAP);
            return (
              <g key={d.name}>
                <rect x={x} y={y} width={DOMAIN_W} height={domainH} rx={6} fill="var(--sdc-gray-50)" stroke="var(--sdc-border)" />
                <text x={x + BOX_INSET} y={y + 20} className="fill-sdc-navy text-xs font-semibold uppercase tracking-wider">
                  {d.name}
                </text>
              </g>
            );
          })}

          {RELATIONSHIPS.map((r) => {
            const a = boxes.get(r.from);
            const b = boxes.get(r.to);
            if (!a || !b) return null;
            const on = picked !== null && (r.from === picked || r.to === picked);
            return (
              <path
                key={`${r.from}>${r.verb}>${r.to}`}
                d={linkPath(a, b)}
                fill="none"
                stroke="var(--sdc-navy)"
                strokeWidth={on ? 2 : 1.2}
                opacity={picked === null ? 0.4 : on ? 1 : 0.06}
                markerEnd="url(#rel-arrow)"
              />
            );
          })}

          {[...boxes.values()].map((b) => {
            const coverage = entityCoverage(model, b.entity.tables);
            return (
              <g
                key={b.entity.name}
                role="button"
                tabIndex={0}
                aria-label={`${b.entity.name}, ${b.domain}, warehouse: ${COVERAGE_LABEL[coverage]}`}
                aria-pressed={picked === b.entity.name}
                className="cursor-pointer outline-none [&:focus-visible>rect]:stroke-[3]"
                opacity={picked === null || linked.has(b.entity.name) ? 1 : 0.3}
                onClick={(e) => {
                  e.stopPropagation();
                  toggle(b.entity.name);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    toggle(b.entity.name);
                  } else if (e.key === "Escape") {
                    setPicked(null);
                  }
                }}
              >
                <rect
                  x={b.x}
                  y={b.y}
                  width={BOX_W}
                  height={BOX_H}
                  rx={4}
                  fill={COVERAGE_FILL[coverage]}
                  stroke={COVERAGE_STROKE[coverage]}
                  strokeWidth={picked === b.entity.name ? 2.5 : 1.5}
                  strokeDasharray={coverage === "proposed" ? "5 4" : undefined}
                />
                <text x={b.x + 10} y={b.y + BOX_H / 2 + 4.5} className="fill-sdc-navy text-xs font-medium">
                  {b.entity.name}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {!pickedBox && (
        <p aria-live="polite" className="max-w-3xl border-l-[3px] border-sdc-border py-1 pl-3.5 text-sm text-sdc-muted">
          A box is coloured by its warehouse table: built, planned, or not in the design. An arrow reads in the direction of
          the sentence below. Select a box to see what it is and what it relates to.
        </p>
      )}
      {pickedBox && (
        <dl aria-live="polite" className="grid grid-cols-[max-content_1fr] content-start gap-x-4 gap-y-1.5 border-l-[3px] border-sdc-navy py-1 pl-3.5 text-sm">
          <div className="col-span-2 text-base font-semibold text-sdc-navy">{pickedBox.entity.name}</div>
          <dt className="text-sdc-muted">Domain</dt>
          <dd>{pickedBox.domain}</dd>
          <dt className="text-sdc-muted">What it is</dt>
          <dd>{pickedBox.entity.definition}</dd>
          <dt className="text-sdc-muted">Owned by</dt>
          <dd>
            <SystemChip id={pickedBox.entity.system} />
          </dd>
          <dt className="text-sdc-muted">In the warehouse</dt>
          <dd>
            <TableChips model={model} tables={pickedBox.entity.tables} />
          </dd>
        </dl>
      )}

      <div className="overflow-x-auto rounded-md border border-sdc-border bg-white">
        <table className="w-full border-collapse text-sm">
          <caption className="border-b border-sdc-border px-3 py-2 text-left text-note font-semibold uppercase tracking-wider text-sdc-blue-dark">
            {picked ? `How ${picked} relates` : "How they relate"}
          </caption>
          <tbody>
            {sentences.map((r) => (
              <tr key={`${r.from}>${r.verb}>${r.to}`} className="border-b border-sdc-border last:border-b-0">
                <th scope="row" className="w-1/4 whitespace-nowrap px-3 py-1.5 text-left font-semibold text-sdc-navy">
                  {r.from}
                </th>
                <td className="px-3 py-1.5 text-sdc-gray-600">{r.verb}</td>
                <td className="w-1/4 whitespace-nowrap px-3 py-1.5 font-semibold text-sdc-navy">{r.to}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
