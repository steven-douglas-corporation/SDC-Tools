// Crow's-foot ends for the lines on the Warehouse Model page's pictures (2026-12-04).
//
//   one    a bar across the line       ──┤
//   many   the line splits into three  ──<
//
// A line's two ends each get one, so "one to many" reads straight off the picture.
// The symbols take the colour of the line they sit on (context-stroke), and keep
// their size when a selected line is drawn thicker (userSpaceOnUse).

import type { Cardinality } from "@/lib/business-model";

export const CARDINALITY_SYMBOL: Record<Cardinality, string> = { one: "1", many: "*" };

const ONE = "M6.5,1.5 V10.5";
const MANY = "M3,6 L12,1.5 M3,6 L12,10.5";

/** The two markers, for an <svg>'s <defs>. `prefix` keeps ids apart when a page has two pictures. */
export function CardinalityDefs({ prefix }: { prefix: string }) {
  return (
    <>
      {(["one", "many"] as const).map((c) => (
        <marker
          key={c}
          id={`${prefix}-${c}`}
          viewBox="0 0 12 12"
          refX="12"
          refY="6"
          markerWidth="12"
          markerHeight="12"
          markerUnits="userSpaceOnUse"
          orient="auto-start-reverse"
        >
          <path d={c === "one" ? ONE : MANY} fill="none" stroke="context-stroke" strokeWidth="1.5" />
        </marker>
      ))}
    </>
  );
}

export const cardinalityMarker = (prefix: string, c: Cardinality): string => `url(#${prefix}-${c})`;

/** The key for the symbols: a short line ending in each. */
export function CardinalityKey() {
  const item = (c: Cardinality, label: string) => (
    <span className="inline-flex items-center gap-2">
      <svg width="30" height="12" aria-hidden="true">
        <path d="M0,6 H30" stroke="var(--sdc-navy)" strokeWidth="1.4" />
        <g transform="translate(18,0)">
          <path d={c === "one" ? ONE : MANY} fill="none" stroke="var(--sdc-navy)" strokeWidth="1.5" />
        </g>
      </svg>
      {label}
    </span>
  );
  return (
    <>
      {item("one", "One")}
      {item("many", "Many")}
    </>
  );
}
