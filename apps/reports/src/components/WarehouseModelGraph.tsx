"use client";

import { useState } from "react";
import {
  STATUS_LABEL,
  SUBJECT_AREA_LABEL,
  type ModelTable,
  type WarehouseModel,
} from "@/lib/warehouse-model-shape";
import { CardinalityDefs, CardinalityKey, cardinalityMarker } from "@/components/Cardinality";

// The logical model as a picture: facts on the outside, the dimensions they share in
// the middle, a line for every fact-to-dimension link. Cost and revenue facts sit on the
// left, every other fact on the right, so the two subject areas read as two sides of one
// set of dimensions. Selecting a box highlights what it connects to and describes it below;
// clicking off it (the empty part of the picture, or the same box again) shows everything.
//
// Each line's ends say how many rows are on that side: a crow's foot at the fact (many fact
// rows) and a bar at the dimension (one row), or a bar at both where the fact holds one row
// per dimension row. That comes from the warehouse too (catalog.fact_dimension_status).
//
// The key above the picture is drawn here, from the same colours and strokes as the boxes,
// so it cannot drift from them the way a separately written key did.
//
// Everything is laid out from the model the page was given: add a table to the design
// file and it appears here with no change to this component.

const WIDTH = 960;
const BOX_H = 34;
const FACT_W = 236;
const DIM_W = 180;
const ROW = 50;
const TOP = 44;

const LEFT_AREA = "cost_and_revenue";

type Side = "left" | "right" | "middle";
type Placed = { table: ModelTable; side: Side; x: number; y: number; w: number };

// One colour per side, taken from the app's own palette.
const SIDE_STROKE: Record<Side, string> = {
  left: "var(--sdc-yellow-text)",
  right: "var(--sdc-blue)",
  middle: "var(--sdc-navy)",
};
const SIDE_FILL: Record<Side, string> = {
  left: "var(--sdc-yellow-bg)",
  right: "var(--sdc-blue-light)",
  middle: "var(--sdc-gray-100)",
};

function layout(model: WarehouseModel): { placed: Map<string, Placed>; height: number } {
  const left = model.facts.filter((f) => f.subjectArea === LEFT_AREA);
  const right = model.facts.filter((f) => f.subjectArea !== LEFT_AREA);
  const rows = Math.max(left.length, right.length, model.dimensions.length, 1);
  const height = TOP + rows * ROW + 14;
  const placed = new Map<string, Placed>();
  const column = (tables: ModelTable[], side: Side, x: number, w: number) => {
    const step = (rows * ROW) / Math.max(tables.length, 1);
    tables.forEach((table, i) => placed.set(table.name, { table, side, x, w, y: TOP + step * i + (step - BOX_H) / 2 }));
  };
  column(left, "left", 16, FACT_W);
  column(model.dimensions, "middle", (WIDTH - DIM_W) / 2, DIM_W);
  column(right, "right", WIDTH - 16 - FACT_W, FACT_W);
  return { placed, height };
}

export function WarehouseModelGraph({ model }: { model: WarehouseModel }) {
  const { placed, height } = layout(model);
  const first = model.facts.find((f) => f.status === "built") ?? model.facts[0] ?? model.dimensions[0];
  const [picked, setPicked] = useState<string | null>(first?.name ?? null);
  // Picking the box that is already picked, clicking the empty part of the picture, or
  // pressing Escape clears the selection, and the whole model shows at full strength.
  const toggle = (name: string) => setPicked((now) => (now === name ? null : name));

  const linked = new Set<string>();
  if (picked) {
    linked.add(picked);
    for (const l of model.links) {
      if (l.fact === picked) linked.add(l.dimension);
      if (l.dimension === picked) linked.add(l.fact);
    }
  }
  const pickedTable = picked ? placed.get(picked) : undefined;

  return (
    <div className="flex flex-col gap-4">
      <GraphKey />
      <div className="overflow-x-auto rounded-md border border-sdc-border bg-white">
        {/* A click that lands on no box (the boxes stop their own clicks) clears the selection. */}
        <svg
          viewBox={`0 0 ${WIDTH} ${height}`}
          className="block h-auto w-full min-w-[900px]"
          role="group"
          aria-label="Facts linked to shared dimensions"
          onClick={() => setPicked(null)}
        >
          <defs>
            <CardinalityDefs prefix="dim" />
          </defs>
          <text x={16} y={24} className="fill-sdc-muted text-note font-semibold uppercase tracking-wider">
            {SUBJECT_AREA_LABEL[LEFT_AREA]} facts
          </text>
          <text x={WIDTH / 2} y={24} textAnchor="middle" className="fill-sdc-muted text-note font-semibold uppercase tracking-wider">
            Shared dimensions
          </text>
          <text x={WIDTH - 16} y={24} textAnchor="end" className="fill-sdc-muted text-note font-semibold uppercase tracking-wider">
            Labor and schedule facts
          </text>

          {model.links.map((l) => {
            const a = placed.get(l.fact);
            const b = placed.get(l.dimension);
            if (!a || !b) return null;
            const x1 = a.side === "left" ? a.x + a.w : a.x;
            const x2 = a.side === "left" ? b.x : b.x + b.w;
            const y1 = a.y + BOX_H / 2;
            const y2 = b.y + BOX_H / 2;
            const mid = (x1 + x2) / 2;
            const on = picked !== null && (l.fact === picked || l.dimension === picked);
            return (
              <path
                key={`${l.fact}>${l.dimension}`}
                d={`M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`}
                fill="none"
                stroke={SIDE_STROKE[a.side]}
                strokeWidth={on ? 2.2 : 1.4}
                strokeDasharray={l.link === "code" ? "3 4" : undefined}
                opacity={picked === null ? 0.55 : on ? 1 : 0.08}
                markerStart={cardinalityMarker("dim", l.oneToOne ? "one" : "many")}
                markerEnd={cardinalityMarker("dim", "one")}
              />
            );
          })}

          {[...placed.values()].map((p) => {
            const built = p.table.status === "built";
            return (
              <g
                key={p.table.name}
                role="button"
                tabIndex={0}
                aria-label={`${p.table.name}, ${STATUS_LABEL[p.table.status]}`}
                aria-pressed={picked === p.table.name}
                className="cursor-pointer outline-none [&:focus-visible>rect]:stroke-[3]"
                opacity={picked === null || linked.has(p.table.name) ? 1 : 0.3}
                onClick={(e) => {
                  e.stopPropagation();
                  toggle(p.table.name);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    toggle(p.table.name);
                  } else if (e.key === "Escape") {
                    setPicked(null);
                  }
                }}
              >
                <rect
                  x={p.x}
                  y={p.y}
                  width={p.w}
                  height={BOX_H}
                  rx={4}
                  fill={built ? SIDE_FILL[p.side] : "white"}
                  stroke={SIDE_STROKE[p.side]}
                  strokeWidth={built ? 2.5 : 1.5}
                  strokeDasharray={p.table.status === "proposed" ? "5 4" : undefined}
                />
                <text x={p.x + 12} y={p.y + BOX_H / 2 + 4.5} className="fill-sdc-navy font-mono text-xs font-medium">
                  {p.table.name}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {!pickedTable && (
        <p aria-live="polite" className="min-h-24 border-l-[3px] border-sdc-border py-1 pl-3.5 text-sm text-sdc-muted">
          Showing the whole model. Select a table to see what it connects to.
        </p>
      )}
      {pickedTable && (
        <dl
          aria-live="polite"
          className="grid min-h-24 grid-cols-[max-content_1fr] content-start gap-x-4 gap-y-1 border-l-[3px] py-1 pl-3.5 text-sm"
          style={{ borderColor: SIDE_STROKE[pickedTable.side] }}
        >
          <div className="col-span-2 font-mono text-base font-medium text-sdc-navy">{pickedTable.table.name}</div>
          <dt className="text-sdc-muted">Status</dt>
          <dd>{STATUS_LABEL[pickedTable.table.status]}</dd>
          {pickedTable.table.kind === "fact" ? (
            <>
              <dt className="text-sdc-muted">One row is</dt>
              <dd>{pickedTable.table.grain ?? "Not written yet"}</dd>
              <dt className="text-sdc-muted">Source</dt>
              <dd>{pickedTable.table.source ?? "Not written yet"}</dd>
              <dt className="text-sdc-muted">Dimensions</dt>
              <dd>
                {model.links
                  .filter((l) => l.fact === pickedTable.table.name)
                  .map((l) => l.dimension + (l.link === "code" ? " (code today)" : ""))
                  .join(", ")}
              </dd>
            </>
          ) : (
            <>
              <dt className="text-sdc-muted">What it is</dt>
              <dd>{pickedTable.table.description ?? "Not written yet"}</dd>
              <dt className="text-sdc-muted">Source</dt>
              <dd>{pickedTable.table.source ?? "Not written yet"}</dd>
              <dt className="text-sdc-muted">Used by</dt>
              <dd>
                {model.links
                  .filter((l) => l.dimension === pickedTable.table.name)
                  .map((l) => l.fact)
                  .join(", ") || "No fact yet"}
              </dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}

// The key. One swatch per kind of box, drawn exactly as the picture draws it.
function GraphKey() {
  const box = (side: Side, style: "built" | "planned" | "proposed") => (
    <svg width="30" height="16" aria-hidden="true">
      <rect
        x={1.5}
        y={1.5}
        width={27}
        height={13}
        rx={3}
        fill={style === "built" ? SIDE_FILL[side] : "white"}
        stroke={SIDE_STROKE[side]}
        strokeWidth={style === "built" ? 2.5 : 1.5}
        strokeDasharray={style === "proposed" ? "5 4" : undefined}
      />
    </svg>
  );
  const line = (dashed: boolean) => (
    <svg width="30" height="8" aria-hidden="true">
      <path d="M0,4 H30" stroke="var(--sdc-navy)" strokeWidth="1.5" strokeDasharray={dashed ? "3 4" : undefined} />
    </svg>
  );
  const item = "inline-flex items-center gap-2";
  const row = "flex flex-wrap items-center gap-x-5 gap-y-2";
  return (
    <div className="flex flex-col gap-2 text-xs text-sdc-muted">
      <div className={row}>
        <span className="font-semibold">Box colour</span>
        <span className={item}>{box("left", "built")}Cost and revenue fact</span>
        <span className={item}>{box("right", "built")}Labor and schedule fact</span>
        <span className={item}>{box("middle", "built")}Dimension</span>
      </div>
      <div className={row}>
        <span className="font-semibold">Box outline</span>
        <span className={item}>{box("middle", "built")}Built: filled, heavy outline</span>
        <span className={item}>{box("middle", "planned")}Planned (on the roadmap)</span>
        <span className={item}>{box("middle", "proposed")}Proposed (not agreed yet)</span>
      </div>
      <div className={row}>
        <span className="font-semibold">Line</span>
        <span className={item}>{line(false)}Keyed to the dimension</span>
        <span className={item}>{line(true)}Carries the code today</span>
        <CardinalityKey />
        <span>A crow&apos;s foot at the fact and a bar at the dimension: many fact rows to one dimension row.</span>
      </div>
    </div>
  );
}
