// Open POs' readiness bar (2026-12-03, by request: one colour, no traffic lights): readiness
// now, then a lighter tint of the same colour for what the POs in question add once they
// arrive. Project cards draw it through ListCard's `progress`; the PO panel draws it here.

export const READY_NOW_BAR = "bg-sdc-blue";
export const READY_THEN_BAR = "bg-sdc-blue/30";

/** "55% → 74%", or "55%" when nothing is added; "–" with no readiness. */
export function readinessText(now: number | null, after: number | null): string {
  if (now == null) return "–";
  return after != null && after > now ? `${now}% → ${after}%` : `${now}%`;
}

export function ReadinessBar({ now, after, title, className = "" }: { now: number | null; after: number | null; title?: string; className?: string }) {
  const n = Math.max(0, Math.min(100, now ?? 0));
  const a = after == null ? n : Math.max(n, Math.min(100, after));
  return (
    <div className={`flex items-center gap-2 ${className}`} title={title}>
      <div className="flex h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-sdc-gray-100">
        <div className={`h-full ${READY_NOW_BAR}`} style={{ width: `${n}%` }} />
        {a > n && <div className={`h-full ${READY_THEN_BAR}`} style={{ width: `${a - n}%` }} />}
      </div>
      <span className={`shrink-0 whitespace-nowrap text-right text-note font-semibold tabular-nums ${now == null ? "text-sdc-gray-400" : "text-sdc-navy"}`}>{readinessText(now, after)}</span>
    </div>
  );
}
