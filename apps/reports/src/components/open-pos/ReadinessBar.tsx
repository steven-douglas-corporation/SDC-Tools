// Open POs' readiness bar (2026-12-03, by request: one colour, no traffic lights): readiness
// now, then a lighter tint of the same colour for what the POs in question add once they
// arrive. Project cards draw it through ListCard's `progress`; the PO panel draws it here.

export const READY_NOW_BAR = "bg-sdc-blue";
// The brand's light blue, opaque (2026-12-03, by request: a 30% tint over the grey track was
// too faint to see what the POs add).
export const READY_THEN_BAR = "bg-sdc-blue-100";

/** "55% → 74%", or "55%" when nothing is added; "–" with no readiness. */
export function readinessText(now: number | null, after: number | null): string {
  if (now == null) return "–";
  return after != null && after > now ? `${now}% → ${after}%` : `${now}%`;
}

export function ReadinessBar({ now, after, title, className = "", tall = false }: { now: number | null; after: number | null; title?: string; className?: string; tall?: boolean }) {
  const n = Math.max(0, Math.min(100, now ?? 0));
  const a = after == null ? n : Math.max(n, Math.min(100, after));
  return (
    <div className={`flex items-center gap-2 ${className}`} title={title}>
      <div className={`flex ${tall ? "h-2.5" : "h-1.5"} min-w-0 flex-1 overflow-hidden rounded-full bg-sdc-gray-100`}>
        <div className={`h-full ${READY_NOW_BAR}`} style={{ width: `${n}%` }} />
        {a > n && <div className={`h-full ${READY_THEN_BAR}`} style={{ width: `${a - n}%` }} />}
      </div>
      <span className={`shrink-0 whitespace-nowrap text-right text-note font-semibold tabular-nums ${now == null ? "text-sdc-gray-400" : "text-sdc-navy"}`}>{readinessText(now, after)}</span>
    </div>
  );
}
