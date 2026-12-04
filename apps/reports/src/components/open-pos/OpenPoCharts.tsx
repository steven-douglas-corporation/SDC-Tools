"use client";

import { useState } from "react";
import { fmtDate } from "@/lib/po-detail";
import type { ReadinessStep } from "@/lib/open-pos-assemblies";
import type { DeliveryMix } from "@/lib/open-pos-rules";

// ── The card panel's pictures (2026-12-04, by request) ─────────────────────────────────────
//
// Two small SVG charts for Open POs' card panel, drawn here rather than with a chart library
// (the app has none): readiness over time, a step line, and the card's deliveries still to come
// as a pie. Marks follow the dataviz guide: a 2px line, ≥8px markers, recessive grid, a 2px
// surface gap between slices, every slice named in a legend with its count, and a hover note
// on each mark.

const DAY = 86_400_000;
const dayNum = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / DAY;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// The brand blue, as the readiness bars; the overdue jump in the status red.
const LINE = "#1574c4";
const OVERDUE = "#c0392b";
const GRID = "#ececec";

/**
 * Readiness over time: a step from today's figure up through each day a delivery is expected,
 * to where the open POs leave it. The overdue lines' jump at today is dashed red.
 */
export function ReadinessStepChart({ steps, today, withUndated }: { steps: readonly ReadinessStep[]; today: string; withUndated: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640;
  const H = 190;
  const m = { l: 34, r: 14, t: 12, b: 24 };
  const t0 = dayNum(today);
  const last = dayNum(steps[steps.length - 1].date);
  // At least four weeks across, and a week past the last step so it reads as a level.
  const t1 = Math.max(t0 + 28, last + 7);
  const x = (d: string) => m.l + ((dayNum(d) - t0) / (t1 - t0)) * (W - m.l - m.r);
  const y = (p: number) => m.t + (1 - p / 100) * (H - m.t - m.b);
  const xEnd = W - m.r;

  // The step path: across at the old figure, then up to the new one.
  let d = `M ${x(steps[0].date)} ${y(steps[0].pct)}`;
  for (let i = 1; i < steps.length; i++) d += ` H ${x(steps[i].date)} V ${y(steps[i].pct)}`;
  d += ` H ${xEnd}`;
  const area = `${d} V ${y(0)} H ${x(steps[0].date)} Z`;
  const overdue = steps.find((s) => s.overdue);
  const end = steps[steps.length - 1];

  // Month ticks inside the range.
  const ticks: { x: number; label: string }[] = [];
  const start = new Date(t0 * DAY);
  for (let k = 1; k < 24; k++) {
    const dt = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + k, 1));
    const n = dt.getTime() / DAY;
    if (n >= t1) break;
    ticks.push({ x: m.l + ((n - t0) / (t1 - t0)) * (W - m.l - m.r), label: MONTHS[dt.getUTCMonth()] });
  }

  // A hover band per step: from its day to the next step's (the last to the end).
  const bands = steps.map((s, i) => {
    const from = i === 0 ? m.l : x(s.date);
    const to = i + 1 < steps.length ? x(steps[i + 1].date) : xEnd;
    return { from, to: Math.max(to, from + 6) };
  });
  const tip = (i: number) => {
    const s = steps[i];
    const gain = i > 0 ? s.pct - steps[i - 1].pct : 0;
    if (i === 0) return `Today: ${s.pct}% in hand`;
    if (s.overdue) return `Late lines, if they came today: ${s.pct}% (+${gain})`;
    return `${fmtDate(s.date)}: ${s.pct}% (+${gain}) once that day's deliveries arrive`;
  };

  return (
    <figure className="flex flex-col gap-1">
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" role="img" aria-label={`Readiness from ${steps[0].pct}% today to ${end.pct}% once the open POs arrive`}>
          {[0, 25, 50, 75, 100].map((p) => (
            <g key={p}>
              <line x1={m.l} x2={xEnd} y1={y(p)} y2={y(p)} stroke={GRID} strokeWidth={1} />
              {p % 50 === 0 && (
                <text x={m.l - 6} y={y(p) + 3.5} textAnchor="end" className="fill-sdc-gray-400 text-micro">
                  {p}%
                </text>
              )}
            </g>
          ))}
          {ticks.map((t) => (
            <text key={t.x} x={t.x} y={H - 6} textAnchor="middle" className="fill-sdc-gray-400 text-micro">
              {t.label}
            </text>
          ))}
          <text x={m.l} y={H - 6} textAnchor="start" className="fill-sdc-gray-400 text-micro">
            Today
          </text>
          <path d={area} fill={LINE} fillOpacity={0.08} />
          <path d={d} fill="none" stroke={LINE} strokeWidth={2} strokeLinejoin="round" />
          {overdue && (
            <line
              x1={x(today)}
              x2={x(today)}
              y1={y(steps[0].pct)}
              y2={y(overdue.pct)}
              stroke={OVERDUE}
              strokeWidth={2}
              strokeDasharray="3 3"
            />
          )}
          {steps.map((s, i) => (
            <circle
              key={i}
              cx={x(s.date)}
              cy={y(s.pct)}
              r={hover === i ? 5 : 4}
              fill={s.overdue ? OVERDUE : LINE}
              stroke="#fff"
              strokeWidth={2}
            />
          ))}
          {end.pct >= 100 && end.date !== today && (
            <text x={Math.min(x(end.date) + 6, xEnd - 2)} y={y(100) + 13} textAnchor={x(end.date) > xEnd - 80 ? "end" : "start"} className="fill-sdc-gray-700 text-micro font-semibold">
              100% {fmtDate(end.date)}
            </text>
          )}
          {bands.map((b, i) => (
            <rect
              key={i}
              x={b.from}
              y={m.t}
              width={b.to - b.from}
              height={H - m.t - m.b}
              fill="transparent"
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover((h) => (h === i ? null : h))}
            >
              <title>{tip(i)}</title>
            </rect>
          ))}
        </svg>
        {hover != null && (
          <div
            className="pointer-events-none absolute top-0 rounded border border-sdc-border-soft bg-white px-2 py-1 text-note text-sdc-navy shadow-sm"
            style={{ left: `${(Math.min(bands[hover].from, W - 200) / W) * 100}%` }}
          >
            {tip(hover)}
          </div>
        )}
      </div>
      {/* One sentence on where it ends (2026-12-04, by request: captions brief), and a key for the
          late lines' dashed rise when there is one. */}
      <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1 text-note text-sdc-gray-400">
        <span>
          {end.pct >= 100
            ? end.overdue
              ? "Would reach 100% if the late lines came today."
              : overdue
                ? `Reaches 100% on ${fmtDate(end.date)}, if the late lines come before then.`
                : `Reaches 100% on ${fmtDate(end.date)}, from the expected dates on all the job's open POs.`
            : withUndated >= 100
              ? `Stops at ${end.pct}%: the rest comes on lines with no expected date.`
              : withUndated > end.pct
                ? `Stops at ${end.pct}%: the rest has no expected date or isn't on an open PO.`
                : `Stops at ${end.pct}%: the rest isn't on an open PO.`}
        </span>
        {overdue && (
          <span className="flex items-center gap-1.5">
            <svg width="14" height="8" aria-hidden>
              <line x1="0" y1="4" x2="14" y2="4" stroke={OVERDUE} strokeWidth={2} strokeDasharray="3 3" />
            </svg>
            Late lines, if they came today
          </span>
        )}
      </figcaption>
    </figure>
  );
}

// The pie's slices: states, so the status colours (validated: dataviz validate_palette, light),
// each with its name in the legend; "no date to tell by" in neutral grey.
const SLICES: { key: keyof DeliveryMix; label: string; color: string; tip: string }[] = [
  { key: "overdue", label: "Overdue", color: "#c0392b", tip: "Past its expected date and still not here" },
  { key: "late", label: "Late", color: "#e0a100", tip: "Expected after the BOM's required date for it" },
  { key: "onTime", label: "On time", color: "#5f9e12", tip: "Expected on or before the BOM's required date for it" },
  { key: "noDate", label: "No date to tell", color: "#c8ccd2", tip: "No expected date, or no required date (not on the BOM)" },
];

/** The card's part lines still to come, as a pie: overdue, late, on time (and no date to tell). */
export function DeliveryPie({ mix }: { mix: DeliveryMix }) {
  const [hover, setHover] = useState<keyof DeliveryMix | null>(null);
  const total = mix.overdue + mix.late + mix.onTime + mix.noDate;
  if (total === 0) return <p className="text-note text-sdc-gray-400">Nothing still to come on these POs.</p>;
  const R = 54;
  const C = 60;
  const shown = SLICES.filter((s) => mix[s.key] > 0);
  // Each slice from where the ones before it end, clockwise from 12 o'clock.
  const turn = (n: number) => -Math.PI / 2 + (n / total) * Math.PI * 2;
  const arcs = shown.map((s, i) => {
    const before = shown.slice(0, i).reduce((sum, x) => sum + mix[x.key], 0);
    const a0 = turn(before);
    const a1 = turn(before + mix[s.key]);
    const p = (a: number) => `${C + R * Math.cos(a)} ${C + R * Math.sin(a)}`;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const d = shown.length === 1 ? null : `M ${C} ${C} L ${p(a0)} A ${R} ${R} 0 ${large} 1 ${p(a1)} Z`;
    return { ...s, d };
  });
  const pct = (n: number) => Math.round((n / total) * 100);
  return (
    <div className="flex items-center gap-5">
      <svg viewBox="0 0 120 120" className="h-28 w-28 shrink-0" role="img" aria-label={shown.map((s) => `${s.label} ${mix[s.key]}`).join(", ")}>
        {arcs.map((a) =>
          a.d ? (
            <path
              key={a.key}
              d={a.d}
              fill={a.color}
              stroke="#fff"
              strokeWidth={2}
              strokeLinejoin="round"
              opacity={hover && hover !== a.key ? 0.45 : 1}
              onMouseEnter={() => setHover(a.key)}
              onMouseLeave={() => setHover(null)}
            >
              <title>{`${a.label}: ${mix[a.key]} of ${total} lines (${pct(mix[a.key])}%).`}</title>
            </path>
          ) : (
            <circle key={a.key} cx={C} cy={C} r={R} fill={a.color}>
              <title>{`${a.label}: all ${total} lines.`}</title>
            </circle>
          ),
        )}
      </svg>
      <ul className="flex flex-col gap-1 text-label">
        {SLICES.map((s) => (
          <li
            key={s.key}
            title={s.tip}
            onMouseEnter={() => setHover(s.key)}
            onMouseLeave={() => setHover(null)}
            className={`flex items-center gap-2 ${mix[s.key] === 0 ? "text-sdc-gray-400" : "text-sdc-gray-700"} ${hover === s.key ? "font-semibold" : ""}`}
          >
            <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
            <span className="w-28">{s.label}</span>
            <span className="w-8 text-right tabular-nums">{mix[s.key]}</span>
            <span className="w-10 text-right tabular-nums text-sdc-gray-400">{pct(mix[s.key])}%</span>
          </li>
        ))}
        <li className="pt-0.5 text-note text-sdc-gray-400">{total} part lines still to come</li>
      </ul>
    </div>
  );
}
