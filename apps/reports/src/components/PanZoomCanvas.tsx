"use client";

import { createContext, use, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";

// A pan-and-zoom viewport (2026-11-16, experimental): whatever is inside is laid
// out once at its natural size, and the viewer drags, scrolls and zooms around
// it — so a layout like the Org chart's Canvas view can be as wide as it likes
// instead of wrapping to the page.
//
//   Drag              pan (a drag that moves never clicks what it started on)
//   Wheel             zoom around the pointer (a trackpad pinch too)
//   Shift + wheel     pan sideways — the browser's own scrolling, as is any
//                     mostly-sideways scroll (tilt wheel, trackpad swipe)
//   Click             a [data-canvas-expand-on-click] summary: that card opens, in place
//   Keys              arrows / Page keys scroll, + / − zoom, 0 goes home, Esc leaves full screen
//   Buttons           (along the top) Expand all / Collapse all, Home (100%, from the top),
//                     Full screen, Save as PDF
//   Zoom bar          bottom middle: a slider to drag, a magnifying glass at each end
//                     (out / in a step), and the % (back to 100%)
//   Overview map      bottom left: where you are; click or drag in it to move
//
// It is real DOM, not a <canvas>: the cards' clicks, hover notes and dropdowns
// work as they do anywhere else.
//
// Pointer maths use the measured ratio of screen px to layout px rather than the
// app's zoom (html { zoom }): getBoundingClientRect and clientX are screen px,
// offsetWidth, scroll offsets and the transform are layout px, and the ratio
// converts whatever set it.
//
// ── Panning is native scrolling (2026-11-19) ────────────────────────────────
//
// The viewport is a scroll box. Inside it a "sizer" is exactly as big as the
// scroll range the chart is allowed (see "Clamped"), and the chart sits in it at
// (margin, margin), scaled by a CSS transform. A pan is a scroll: the browser runs it on its compositor thread,
// with the system's momentum, and a busy main thread (React, the dev server) can't
// stutter it. Firefox especially: it refuses will-change layers past a size
// budget, so it re-drew the whole chart on every frame of a transform pan.
//
// A zoom can't be a scroll, so it works like a touchpad pinch: during the gesture
// the chart's layer is stretched by its transform (plus a "glide" translation,
// so the point under the pointer stays put) and nothing is laid out or redrawn.
// When the gesture settles, the zoom is committed — the sizer takes the new size,
// the glide moves into the scroll position — and the chart is redrawn sharp once.
//
//   view.x = margin.x − scrollLeft + glide.x   (the chart's left edge on screen)
//
// ── Clamped (2026-11-19) ────────────────────────────────────────────────────
//
// The chart can't be moved off into empty space. Per axis, its edge may travel
// between EDGE_ROOM inside the viewport and flush-plus-EDGE_ROOM at the far side:
//
//   bigger than the view:   x ∈ [view − chart − EDGE_ROOM, EDGE_ROOM]  (scroll to each end)
//   smaller than the view:  x ∈ [EDGE_ROOM, view − chart − EDGE_ROOM] (stays wholly in view)
//
// Vertically the ends are TOP_ROOM and BOTTOM_ROOM instead, so the chart stops
// clear of the controls along the top and the zoom bar along the bottom.
//
// The sizer is that range plus one viewport, the chart sits in it at the range's
// high end (margin = hi), so the browser's own scroll limits ARE the clamp — a
// fling stops at the edge with no code running. Zooms and jumps are clamped the
// same way before they are drawn, so a zoom out near an edge eases the chart back
// into view rather than snapping when it settles.
//
// ── What the content can mark (data attributes) ─────────────────────────────
//
//   data-canvas-item="card"|"panel"  drawn on the overview map
//   data-canvas-key="…"              a stable id: what a card is opened by, and how
//                                    the view holds a card still while it resizes
//   data-canvas-expand-on-click      a plain click opens this card (summary cards)
//   data-canvas-match                a search match: the canvas jumps between these
//                                    and marks the current one data-canvas-current
//
// ── Cards open one at a time (2026-11-30) ───────────────────────────────────
//
// Every card starts as a summary (useCanvasCard). A click on one opens just that
// card, where it is: the card is held still on screen and the chart grows round
// it. A click on an open card's header closes it again (its `toggle`), and Expand
// all / Collapse all do every card at once, holding the card nearest the middle
// still. Which cards are open is remembered with the view for the session.
//
// Before: a single Collapse all switch (2026-11-20), and before that the zoom
// itself switched detail (below 60%, 2026-11-19); the summaries were in large
// type to read zoomed out, and a click expanded every card and zoomed in. Moving
// around was mostly zooming. Now it is opening cards and scrolling, at 100%;
// zooming is there but secondary.
//
// A search shows every card in full (allowCompact) and hides the buttons: the
// matches are people, and summaries draw few.
//
// ── Keeping it smooth ───────────────────────────────────────────────────────
//
//   - The chart is its own GPU layer (will-change) the whole time, so a zoom
//     gesture stretches pixels already drawn. A layer keeps the resolution it was
//     drawn at, so once a zoom settles at a new scale the layer is dropped for one
//     frame and re-made: one redraw, while the viewer is still. (2026-11-19: a
//     layer only during gestures cost a redraw at the start AND end of each one.)
//   - No React render during a gesture: the view is written straight to the DOM,
//     at most once a frame. Scrolling doesn't go through our code at all.
//   - The dot grid is the sizer's background, so it scrolls with the chart; its
//     spacing follows the zoom when a zoom is committed.
//   - While dragging, a clear overlay sits over the chart, so the rows passing
//     under the pointer don't re-style for hover; the grabbing cursor is on it too
//     (`cursor` is inherited: switching it on the viewport restyled every card).
//   - overflow-anchor: none — the browser's scroll anchoring would otherwise
//     "correct" the scroll when the detail level resizes the cards, on top of the
//     correction done here.

const MIN_SCALE = 0.2;
const MAX_SCALE = 1.5;
const BUTTON_STEP = 1.2;
// Movement (screen px) before a press becomes a drag, so a click still clicks.
const DRAG_THRESHOLD = 4;
// How far past its edge the chart can be moved, or how close to the viewport's
// edge a small one can go (layout px; see "Clamped").
const EDGE_ROOM = 24;
// The controls run along the top: the chart's top edge stops below them, and
// Home and zoom-to put the top there (layout px: the bar is 12 + 32, plus room).
const TOP_ROOM = 56;
// The zoom bar runs along the bottom: the chart's bottom edge stops above it
// (layout px: the bar is 12 + 36, plus room).
const BOTTOM_ROOM = 56;
// The dot grid's spacing at 100% (layout px).
const GRID_STEP = 20;
// How long after the last wheel event a zoom counts as over. Long enough that
// a mouse wheel's separate notches read as one zoom, not a redraw between each.
const SETTLE_MS = 300;
const ANIMATE_MS = 280;
// A search jump lands at least this close in, so the names are readable.
const MATCH_SCALE = 0.9;
// The overview map's largest size (px).
const MAP_W = 180;
const MAP_MAX_H = 140;
// The view is saved this long after the last move.
const SAVE_MS = 250;

type View = { x: number; y: number; scale: number };
type Box = { x: number; y: number; w: number; h: number };

const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// The zoom bar's slider runs 0–1 on a log scale, so a drag of the same length
// zooms by the same ratio anywhere along it (20%→40% as far as 50%→100%).
const LOG_RANGE = Math.log(MAX_SCALE / MIN_SCALE);
const scaleToSlider = (s: number) => Math.log(clampScale(s) / MIN_SCALE) / LOG_RANGE;
const sliderToScale = (t: number) => clampScale(MIN_SCALE * Math.exp(clamp(t, 0, 1) * LOG_RANGE));

// Screen px per layout px inside an element (the app's zoom, and the browser's).
const layoutRatio = (el: HTMLElement) => (el.offsetWidth ? el.getBoundingClientRect().width / el.offsetWidth : 1);

// An element's box in the content's own (unscaled) coordinates. Measured against
// the content's rect, so it is right whatever transform is on it at the moment.
function boxIn(content: HTMLElement, el: Element): Box {
  const c = content.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const k = content.offsetWidth ? c.width / content.offsetWidth : 1;
  return { x: (r.left - c.left) / k, y: (r.top - c.top) / k, w: r.width / k, h: r.height / k };
}

// Which cards are open: every one (Expand all), or those in `open`.
type Detail = { all: boolean; open: ReadonlySet<string> };
const ALL_CLOSED: Detail = { all: false, open: new Set() };
const isOpen = (d: Detail, key: string) => d.all || d.open.has(key);

function readSavedView(key: string | undefined): (View & { detail: Detail }) | null {
  if (!key) return null;
  try {
    const v = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (!v || ![v.x, v.y, v.scale].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
    const open = Array.isArray(v.open) ? v.open.filter((k: unknown): k is string => typeof k === "string") : [];
    return { x: v.x, y: v.y, scale: clampScale(v.scale), detail: { all: v.all === true, open: new Set(open) } };
  } catch {
    return null;
  }
}

export type PanZoomHandle = {
  /**
   * Jumps to the first element matching `selector`. If it isn't drawn (it is on
   * a closed card), the card matching `holder` is opened first. False if neither is there.
   */
  focus: (selector: string, holder?: string) => boolean;
};

type CardContextValue = {
  isCompact: (key: string) => boolean;
  /** Null where cards can't be opened or closed (outside a canvas, or while searching). */
  setOpen: ((key: string, open: boolean) => void) | null;
};
const CardContext = createContext<CardContextValue>({ isCompact: () => false, setOpen: null });
/**
 * A card on the canvas: `compact` while it is closed (draw a summary), and
 * `toggle`, which opens or closes it (its header's click). Outside a canvas, or
 * while searching: always full, and no toggle.
 */
export function useCanvasCard(key: string) {
  const c = use(CardContext);
  const compact = c.isCompact(key);
  const setOpen = c.setOpen;
  return { compact, toggle: setOpen ? () => setOpen(key, compact) : undefined };
}
/** Changes whenever a card opens or closes, for content that measures the cards. */
export const useCanvasDetailVersion = () => use(CardContext);

// The zoom bar's ends: a magnifying glass with − or + in the lens.
function MagnifierIcon({ plus }: { plus: boolean }) {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
      <circle cx="6.75" cy="6.75" r="4.75" />
      <path d="M10.25 10.25 14 14M4.75 6.75h4" />
      {plus && <path d="M6.75 4.75v4" />}
    </svg>
  );
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function PanZoomCanvas({
  children,
  className = "",
  storageKey,
  allowCompact = true,
  matchKey = "",
  toolbar,
  exportTitle = "Chart",
  sidebar,
  ref,
}: {
  children: React.ReactNode;
  /** A column down the right of the frame (it stays in full screen); the chart's view is what is left. */
  sidebar?: React.ReactNode;
  /** focus(selector): jump to the first element matching it, marked data-canvas-current. */
  ref?: React.Ref<PanZoomHandle>;
  /** The viewport's size when not full screen. */
  className?: string;
  /** Remembers the view in sessionStorage under this key, so leaving and coming back lands where you were. */
  storageKey?: string;
  /** False keeps full detail at every zoom (a search is on). */
  allowCompact?: boolean;
  /** The search text: when it changes, the canvas jumps to the first [data-canvas-match]. */
  matchKey?: string;
  /** Extra controls, drawn before the canvas's own. */
  toolbar?: React.ReactNode;
  /** The saved PDF's title. */
  exportTitle?: string;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const sizerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLButtonElement>(null);
  const sliderRef = useRef<HTMLInputElement>(null);
  // The zoom bar's slider is being dragged: it moves itself, so place() leaves it be.
  const sliding = useRef(false);
  const mapViewRef = useRef<SVGRectElement>(null);
  const [fitted, setFitted] = useState(false);
  const fittedRef = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // Which cards are open (see "Cards open one at a time"); the ref is what the
  // event handlers read, always current.
  const [detail, setDetailState] = useState<Detail>(ALL_CLOSED);
  const detailRef = useRef<Detail>(ALL_CLOSED);
  // The props the frame-by-frame code reads, kept current after each render.
  const allowCompactRef = useRef(allowCompact);
  const storageKeyRef = useRef(storageKey);
  useLayoutEffect(() => {
    allowCompactRef.current = allowCompact;
    storageKeyRef.current = storageKey;
  }, [allowCompact, storageKey]);

  // What to do once a change of detail is laid out: hold a card still where it
  // was on screen, or put a saved view back.
  const anchor = useRef<{ key: string; px: number; py: number } | null>(null);
  const pendingView = useRef<View | null>(null);

  // ── Geometry (see "Panning is native scrolling") ───────────────────────────

  const scale = useRef(1);
  const glide = useRef({ x: 0, y: 0 });
  const margin = useRef({ x: 0, y: 0 });
  // A zoom under way: the transform stretches, nothing is committed yet.
  const gesture = useRef(false);
  // A view waiting for the next frame, and that frame.
  const target = useRef<View | null>(null);
  const frame = useRef(0);
  // The zoom the chart's layer was last drawn at, and the frame re-making it.
  const rasterScale = useRef(1);
  const redrawFrame = useRef(0);
  const mapScale = useRef(0);
  // What was last written, so an unchanged value isn't written (and laid out) again.
  const written = useRef({ size: "", transform: "" });
  // The last view on screen, and whether the canvas is hidden (a workspace tab
  // in the background is display: none). A hidden scroll box loses its offset —
  // the browser keeps none for a box it isn't laying out — so on coming back the
  // view is put back from here, not read from the zeroed scroll. (The app's
  // TabScrollMemory would restore the offset but not the zoom it belongs to, so
  // the scroller opts out of it: data-scroll-own.)
  const committed = useRef<View | null>(null);
  const hidden = useRef(false);

  // The view on screen now.
  const readView = useCallback((): View => {
    const sc = scrollerRef.current;
    const g = glide.current;
    if (!sc) return { x: 0, y: 0, scale: scale.current };
    return { x: margin.current.x - sc.scrollLeft + g.x, y: margin.current.y - sc.scrollTop + g.y, scale: scale.current };
  }, []);
  // …or the one about to be drawn.
  const latest = useCallback(() => target.current ?? readView(), [readView]);

  // The overview map's "you are here" box.
  const updateMap = useCallback(() => {
    const mv = mapViewRef.current;
    const sc = scrollerRef.current;
    const m = mapScale.current;
    if (!mv || !sc || !m) return;
    const { x, y, scale: s } = readView();
    mv.setAttribute("x", String((-x / s) * m));
    mv.setAttribute("y", String((-y / s) * m));
    mv.setAttribute("width", String((sc.clientWidth / s) * m));
    mv.setAttribute("height", String((sc.clientHeight / s) * m));
  }, [readView]);

  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const saveSoon = useCallback(() => {
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      try {
        if (storageKeyRef.current && fittedRef.current)
          sessionStorage.setItem(
            storageKeyRef.current,
            JSON.stringify({ ...readView(), all: detailRef.current.all, open: [...detailRef.current.open] }),
          );
      } catch {
        // Storage off (private window, blocked): the view just isn't remembered.
      }
    }, SAVE_MS);
  }, [readView]);
  useEffect(() => () => clearTimeout(saveTimer.current), []);

  // A card and where it is on screen: held there while opening or closing
  // cards changes the layout.
  const anchorFor = useCallback((el: Element, v: View) => {
    const content = contentRef.current;
    if (!content) return null;
    const b = boxIn(content, el);
    return { key: el.getAttribute("data-canvas-key")!, px: v.x + b.x * v.scale, py: v.y + b.y * v.scale };
  }, []);
  // …the card nearest the middle of the view (Expand all / Collapse all).
  const middleCard = useCallback(
    (v: View) => {
      const content = contentRef.current;
      const sc = scrollerRef.current;
      if (!content || !sc) return null;
      let best: Element | null = null;
      let bestD = Infinity;
      for (const el of content.querySelectorAll('[data-canvas-item="card"][data-canvas-key]')) {
        const b = boxIn(content, el);
        const d = Math.hypot(v.x + (b.x + b.w / 2) * v.scale - sc.clientWidth / 2, v.y + b.y * v.scale - sc.clientHeight / 2);
        if (d < bestD) [best, bestD] = [el, d];
      }
      return best ? anchorFor(best, v) : null;
    },
    [anchorFor],
  );

  // Where the chart's top-left may go at zoom `s` (see "Clamped"); null with no
  // size to go by (hidden, or not laid out yet).
  const bounds = useCallback((s: number) => {
    const sc = scrollerRef.current;
    const content = contentRef.current;
    if (!sc || !content || !sc.clientWidth || !content.offsetWidth) return null;
    // `near` / `far`: the room at each end (top and bottom keep clear of the controls).
    const axis = (view: number, size: number, near: number, far: number) => {
      const [a, b] = [near, view - size - far];
      return { lo: Math.min(a, b), hi: Math.max(a, b) };
    };
    return {
      x: axis(sc.clientWidth, content.offsetWidth * s, EDGE_ROOM, EDGE_ROOM),
      y: axis(sc.clientHeight, content.offsetHeight * s, TOP_ROOM, BOTTOM_ROOM),
    };
  }, []);
  const clampView = useCallback(
    (v: View): View => {
      const s = clampScale(v.scale);
      const b = bounds(s);
      return b ? { scale: s, x: clamp(v.x, b.x.lo, b.x.hi), y: clamp(v.y, b.y.lo, b.y.hi) } : { ...v, scale: s };
    },
    [bounds],
  );

  // Puts the view on screen, now. In a zoom gesture only the transform moves;
  // otherwise the sizer, the chart's place in it and the scroll are committed.
  const place = useCallback(
    (raw: View) => {
      const sc = scrollerRef.current;
      const sizer = sizerRef.current;
      const content = contentRef.current;
      if (!sc || !sizer || !content) return;
      const v = clampView(raw);
      const s = v.scale;
      const b = bounds(s);
      if (!gesture.current && !b) return;
      scale.current = s;
      if (gesture.current) {
        glide.current = { x: v.x - (margin.current.x - sc.scrollLeft), y: v.y - (margin.current.y - sc.scrollTop) };
      } else if (b) {
        const [vw, vh] = [sc.clientWidth, sc.clientHeight];
        // The allowed range plus a viewport, the chart at its high end: the
        // browser's scroll limits are then the clamp.
        const [sw, sh] = [b.x.hi - b.x.lo + vw, b.y.hi - b.y.lo + vh];
        margin.current = { x: b.x.hi, y: b.y.hi };
        glide.current = { x: 0, y: 0 };
        const size = `${sw} ${sh} ${b.x.hi} ${b.y.hi} ${s}`;
        if (written.current.size !== size) {
          written.current.size = size;
          sizer.style.width = `${sw}px`;
          sizer.style.height = `${sh}px`;
          content.style.left = `${b.x.hi}px`;
          content.style.top = `${b.y.hi}px`;
          const step = GRID_STEP * s;
          sizer.style.backgroundSize = `${step}px ${step}px`;
          sizer.style.backgroundPosition = `${b.x.hi}px ${b.y.hi}px`;
        }
        sc.scrollLeft = b.x.hi - v.x;
        sc.scrollTop = b.y.hi - v.y;
      }
      const g = glide.current;
      const transform = `translate3d(${g.x}px, ${g.y}px, 0) scale(${s})`;
      if (written.current.transform !== transform) {
        written.current.transform = transform;
        content.style.transform = transform;
      }
      // Zoom committed at a new scale: drop the layer this frame (drawn at the true
      // size) and re-make it the next, so it is sharp and still a layer.
      if (!gesture.current && s !== rasterScale.current) {
        rasterScale.current = s;
        content.style.willChange = "auto";
        cancelAnimationFrame(redrawFrame.current);
        redrawFrame.current = requestAnimationFrame(() => {
          redrawFrame.current = 0;
          content.style.willChange = "transform";
        });
      }
      // Only when it changes: new text means a layout.
      const label = `${Math.round(s * 100)}%`;
      if (labelRef.current && labelRef.current.textContent !== label) labelRef.current.textContent = label;
      const slider = sliderRef.current;
      if (slider && !sliding.current) {
        const t = String(scaleToSlider(s));
        if (slider.value !== t) slider.value = t;
      }
      updateMap();
      if (!gesture.current) committed.current = readView();
      if (!gesture.current && fittedRef.current) saveSoon();
    },
    [readView, saveSoon, updateMap, clampView, bounds],
  );

  // At most once a frame.
  const draw = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const v = target.current;
      target.current = null;
      if (v) place(v);
    });
  }, [place]);

  const setView = useCallback(
    (next: View) => {
      // Clamped now, so the next wheel step zooms from where the chart really is.
      target.current = clampView(next);
      draw();
    },
    [draw, clampView],
  );

  // The chart is a layer from the start (see "Keeping it smooth").
  useEffect(() => {
    if (contentRef.current) contentRef.current.style.willChange = "transform";
    return () => {
      cancelAnimationFrame(frame.current);
      cancelAnimationFrame(redrawFrame.current);
    };
  }, []);

  // End of a zoom: commit it, now.
  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const settle = useCallback(() => {
    clearTimeout(settleTimer.current);
    const v = latest();
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    target.current = null;
    gesture.current = false;
    place(v);
  }, [latest, place]);
  const moving = useCallback(
    (settleAfter: number) => {
      gesture.current = true;
      clearTimeout(settleTimer.current);
      settleTimer.current = setTimeout(settle, settleAfter);
    },
    [settle],
  );
  useEffect(() => () => clearTimeout(settleTimer.current), []);

  // ── Animated moves (zoom to a card, jump to a match) ──────────────────────
  //
  // As a gesture: the transform stretches and glides, committed at the end.

  const anim = useRef(0);
  const cancelAnim = useCallback(() => {
    if (!anim.current) return;
    cancelAnimationFrame(anim.current);
    anim.current = 0;
    settle();
  }, [settle]);
  useEffect(() => () => cancelAnimationFrame(anim.current), []);

  const animateTo = useCallback(
    (wanted: View) => {
      // Ends where it will be drawn, so there is no snap when it lands.
      const to = clampView(wanted);
      cancelAnimationFrame(anim.current);
      anim.current = 0;
      clearTimeout(settleTimer.current);
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        gesture.current = false;
        setView(to);
        return;
      }
      const from = latest();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      target.current = null;
      gesture.current = true;
      const t0 = performance.now();
      const step = (t: number) => {
        const p = Math.min(1, (t - t0) / ANIMATE_MS);
        const e = 1 - (1 - p) ** 3;
        if (p < 1) {
          place({
            // Zoom eased by ratio, so zooming in and out feel the same speed.
            scale: from.scale * (to.scale / from.scale) ** e,
            x: from.x + (to.x - from.x) * e,
            y: from.y + (to.y - from.y) * e,
          });
          anim.current = requestAnimationFrame(step);
        } else {
          anim.current = 0;
          gesture.current = false;
          place(to);
        }
      };
      anim.current = requestAnimationFrame(step);
    },
    [latest, place, setView, clampView],
  );

  // To one element (a search match, a person picked from a list): marked
  // data-canvas-current, a third of the way down, close enough in to read.
  const jumpTo = useCallback(
    (el: Element) => {
      const content = contentRef.current;
      const sc = scrollerRef.current;
      if (!content || !sc) return;
      content.querySelectorAll("[data-canvas-current]").forEach((x) => x.removeAttribute("data-canvas-current"));
      el.setAttribute("data-canvas-current", "");
      const b = boxIn(content, el);
      const s = clampScale(Math.max(latest().scale, MATCH_SCALE));
      animateTo({ scale: s, x: sc.clientWidth / 2 - (b.x + b.w / 2) * s, y: sc.clientHeight / 3 - (b.y + b.h / 2) * s });
    },
    [animateTo, latest],
  );

  // Opening and closing cards (see "Cards open one at a time"). What follows
  // the new layout — holding a card still, jumping to a person — is left in
  // `anchor` / `pendingFocus` for the detail effect below.
  const pendingFocus = useRef<string | null>(null);
  const changeDetail = useCallback(
    (next: Detail, after: { anchor?: ReturnType<typeof anchorFor>; focus?: string }) => {
      cancelAnim();
      anchor.current = after.anchor ?? null;
      pendingFocus.current = after.focus ?? null;
      pendingView.current = null;
      detailRef.current = next;
      setDetailState(next);
      saveSoon();
    },
    [cancelAnim, saveSoon],
  );
  // One card, held still where it is on screen.
  const setCardOpen = useCallback(
    (key: string, open: boolean) => {
      const d = detailRef.current;
      const content = contentRef.current;
      if (!content || !allowCompactRef.current || isOpen(d, key) === open) return;
      const el = content.querySelector(`[data-canvas-key="${CSS.escape(key)}"]`);
      // From Expand all, "open" is every card but this one.
      const everyCard = () =>
        [...content.querySelectorAll('[data-canvas-item="card"][data-canvas-key]')].map((c) => c.getAttribute("data-canvas-key")!);
      const keep = new Set(d.all ? everyCard() : d.open);
      if (open) keep.add(key);
      else keep.delete(key);
      changeDetail({ all: false, open: keep }, { anchor: el ? anchorFor(el, readView()) : null });
    },
    [changeDetail, anchorFor, readView],
  );
  // Every card, holding the one nearest the middle still.
  const setAllOpen = (all: boolean) => {
    const d = detailRef.current;
    if (!allowCompactRef.current || (d.all === all && d.open.size === 0)) return;
    changeDetail(all ? { all: true, open: new Set() } : ALL_CLOSED, { anchor: middleCard(readView()) });
  };

  // focus() from outside (the handle): a person on a closed card isn't drawn,
  // so their card (`holder`) is opened first and the jump waits for it.
  const focus = useCallback(
    (selector: string, holder?: string) => {
      const content = contentRef.current;
      if (!content) return false;
      const el = content.querySelector(selector);
      if (el) {
        jumpTo(el);
        return true;
      }
      const key = holder ? content.querySelector(holder)?.closest("[data-canvas-key]")?.getAttribute("data-canvas-key") : null;
      const d = detailRef.current;
      if (!key || !allowCompactRef.current || isOpen(d, key)) return false;
      changeDetail({ all: false, open: new Set([...d.open, key]) }, { focus: selector });
      return true;
    },
    [jumpTo, changeDetail],
  );
  useImperativeHandle(ref, () => ({ focus }), [focus]);

  const cardContext = useMemo<CardContextValue>(
    () => ({
      isCompact: (key) => allowCompact && !isOpen(detail, key),
      setOpen: allowCompact ? setCardOpen : null,
    }),
    [allowCompact, detail, setCardOpen],
  );

  // ── Home ───────────────────────────────────────────────────────────────────
  //
  // Where the chart starts and Home goes: 100%, centred sideways, from the top,
  // so the summaries read at once and the chart's head is where the eye lands.
  // (Until 2026-11-30 Home fitted the whole chart, which on the Org chart meant
  // ~50%: reading it was a matter of zooming.)

  const home = useCallback(() => {
    const sc = scrollerRef.current;
    const content = contentRef.current;
    if (!sc || !content) return;
    cancelAnimationFrame(anim.current);
    anim.current = 0;
    clearTimeout(settleTimer.current);
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    target.current = null;
    gesture.current = false;
    const cw = content.offsetWidth;
    if (!cw || !content.offsetHeight) return;
    place({ x: (sc.clientWidth - cw) / 2, y: TOP_ROOM, scale: 1 });
  }, [place]);

  // First placement, once there is a size — where the viewer left it this
  // session, else fitted — and after that, a resize of the chart or the viewport
  // keeps the view and re-sizes the scroll area.
  useLayoutEffect(() => {
    const sc = scrollerRef.current;
    const content = contentRef.current;
    if (!sc || !content) return;
    const ro = new ResizeObserver(() => {
      if (!content.offsetWidth || !content.offsetHeight || !sc.clientWidth) {
        // No box: hidden (see `committed`). Keep the last view for the return.
        if (fittedRef.current) hidden.current = true;
        return;
      }
      if (!fittedRef.current) {
        fittedRef.current = true;
        const saved = readSavedView(storageKeyRef.current);
        if (saved) {
          const { detail: wasOpen, ...view } = saved;
          // Cards open when the viewer left: open them again, and put the view
          // back once they are laid out (it was saved against them).
          if ((wasOpen.all || wasOpen.open.size > 0) && allowCompactRef.current) {
            detailRef.current = wasOpen;
            pendingView.current = view;
            setDetailState(wasOpen);
          }
          place(view);
        } else home();
        // After the placement is written, so the content is never shown unplaced.
        requestAnimationFrame(() => setFitted(true));
        return;
      }
      const back = hidden.current;
      hidden.current = false;
      if (!gesture.current && !anim.current) place(back && committed.current ? committed.current : latest());
    });
    ro.observe(content);
    ro.observe(sc);
    return () => ro.disconnect();
  }, [home, place, latest]);

  // Cards opened or closed and the new layout is in: do what changeDetail (or
  // the first placement) left to do.
  useLayoutEffect(() => {
    const content = contentRef.current;
    const [focusSel, view, a] = [pendingFocus.current, pendingView.current, anchor.current];
    pendingFocus.current = pendingView.current = anchor.current = null;
    if (!content) return;
    // A focus() that needed its card open: the person is drawn now.
    if (focusSel) {
      const el = content.querySelector(focusSel);
      if (el) jumpTo(el);
    } else if (view) {
      place(view);
    } else if (a) {
      const el = content.querySelector(`[data-canvas-key="${CSS.escape(a.key)}"]`);
      if (!el) return;
      const b = boxIn(content, el);
      const v = readView();
      place({ ...v, x: a.px - b.x * v.scale, y: a.py - b.y * v.scale });
    }
  }, [detail, allowCompact, place, readView, jumpTo]);

  // ── Zoom ───────────────────────────────────────────────────────────────────

  // Zoom keeping the layout point (px, py) in the viewport where it is.
  const zoomAt = useCallback(
    (factor: number, px: number, py: number) => {
      const v = latest();
      const s = clampScale(v.scale * factor);
      const k = s / v.scale;
      setView({ scale: s, x: px - (px - v.x) * k, y: py - (py - v.y) * k });
    },
    [latest, setView],
  );

  const zoomCentre = (factor: number) => {
    const sc = scrollerRef.current;
    cancelAnim();
    if (sc) zoomAt(factor, sc.clientWidth / 2, sc.clientHeight / 2);
  };

  // The zoom bar's slider: zooms around the middle. A drag is a gesture like a
  // pinch (stretched while it moves, redrawn sharp once it is let go); the
  // slider's own arrow keys are single steps, committed as they come.
  const onSlide = (e: React.FormEvent<HTMLInputElement>) => {
    const sc = scrollerRef.current;
    if (!sc) return;
    cancelAnim();
    if (sliding.current) moving(SETTLE_MS);
    const s = sliderToScale(Number(e.currentTarget.value));
    zoomAt(s / latest().scale, sc.clientWidth / 2, sc.clientHeight / 2);
  };
  const endSlide = () => {
    if (!sliding.current) return;
    sliding.current = false;
    if (gesture.current) settle();
  };

  // Wheel: zooms around the pointer — a mouse wheel's up/down, a pinch (the
  // browser sends it as Ctrl+wheel), Ctrl/⌘ + wheel. Moving is a drag. Only
  // sideways scrolling is left to the browser as a pan: Shift+wheel, a tilt
  // wheel, a trackpad swipe that is mostly sideways. Non-passive so a zoom can
  // stop the page (and the app's own zoom) taking it; ScrollHandoff (the app's
  // document-level wheel listener) sees defaultPrevented and leaves it alone.
  //
  // History: 2026-11-19 every wheel zoomed, undone the same day for trackpads
  // (two-finger scroll zoomed too, and no browser API says whether a wheel event
  // came from a trackpad or a mouse); then plain scroll panned and Ctrl zoomed,
  // Figma's default. 2026-11-30 back to the wheel zooming: most people here use
  // a mouse, and a mouse's scroll-to-pan only went up and down.
  useEffect(() => {
    const sc = scrollerRef.current;
    if (!sc) return;
    const onWheel = (e: WheelEvent) => {
      const zoomKey = e.ctrlKey || e.metaKey;
      if (!zoomKey && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
        if (anim.current) cancelAnim();
        return;
      }
      e.preventDefault();
      cancelAnim();
      moving(SETTLE_MS);
      const r = layoutRatio(sc);
      // deltaMode 1 = lines (some mice): roughly 16px a line.
      const unit = e.deltaMode === 1 ? 16 : 1;
      const rect = sc.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * unit * 0.0015), (e.clientX - rect.left) / r, (e.clientY - rect.top) / r);
    };
    sc.addEventListener("wheel", onWheel, { passive: false });
    return () => sc.removeEventListener("wheel", onWheel);
  }, [zoomAt, moving, cancelAnim]);

  // A scroll moves the map's box and is remembered; nothing else to do.
  const scrollFrame = useRef(0);
  const onScroll = () => {
    if (!hidden.current && !gesture.current && scrollerRef.current?.clientWidth) committed.current = readView();
    if (!scrollFrame.current) {
      scrollFrame.current = requestAnimationFrame(() => {
        scrollFrame.current = 0;
        updateMap();
      });
    }
    if (!gesture.current) saveSoon();
  };
  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);

  // ── Drag ───────────────────────────────────────────────────────────────────

  // Drag to pan: the mouse moves the scroll. (Touch scrolls natively.) The press
  // only becomes a drag past DRAG_THRESHOLD, and only then is the pointer
  // captured — capturing on press would swallow every click on a card.
  const press = useRef<{ id: number; sx: number; sy: number; sl: number; st: number; r: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);

  // A drag released where no click follows (outside the window) would leave
  // suppressClick armed, and the next real click — on a card, the toolbar, the
  // people list — would be swallowed. Every click starts with a press, so a
  // press disarms it. Capture phase: the toolbars stop their presses bubbling.
  const onPointerDownCapture = () => {
    suppressClick.current = false;
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || e.pointerType === "touch") return;
    // Leave form fields alone: selecting text in a search box is not a pan.
    if ((e.target as HTMLElement).closest("input, textarea, select, [data-no-pan]")) return;
    const sc = scrollerRef.current;
    if (!sc) return;
    cancelAnim();
    // A zoom still settling: commit it, so the drag starts from the real scroll.
    if (gesture.current) settle();
    press.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, sl: sc.scrollLeft, st: sc.scrollTop, r: layoutRatio(sc), moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const p = press.current;
    const sc = scrollerRef.current;
    if (!p || !sc || p.id !== e.pointerId) return;
    const [dx, dy] = [e.clientX - p.sx, e.clientY - p.sy];
    if (!p.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      p.moved = true;
      setDragging(true);
      frameRef.current?.setPointerCapture(e.pointerId);
    }
    sc.scrollLeft = p.sl - dx / p.r;
    sc.scrollTop = p.st - dy / p.r;
  };
  // A mouse press on the chart starts no text selection (2026-11-19). A
  // selection drag that leaves the box makes the browser auto-scroll toward the
  // pointer, which pulled the chart the opposite way to the drag, to the far end
  // of the scroll. (Clearing the selection on each move wasn't enough: the
  // auto-scroll belongs to the press, not to the selection.) Not user-select on
  // the viewport, which is inherited and would restyle every card. The press
  // still focuses the scroll box, so the keys work; clicks are unaffected.
  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("input, textarea, select, [data-no-pan]")) return;
    e.preventDefault();
    scrollerRef.current?.focus({ preventScroll: true });
  };
  const endPress = (e: React.PointerEvent) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    if (p.moved) suppressClick.current = true;
    press.current = null;
    setDragging(false);
  };
  // Capture phase, so a drag that ends over a person row doesn't open their panel.
  const onClickCapture = (e: React.MouseEvent) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    e.stopPropagation();
    e.preventDefault();
  };

  // A click the chart itself doesn't claim: on a summary card, it opens that
  // card. (No double-click zoom since 2026-11-30: two quick clicks on a summary
  // would open it and zoom too.)
  const onClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest("button, a, summary, input, select, textarea, label, [data-no-pan]")) return;
    if (!contentRef.current?.contains(t)) return;
    const key = t.closest("[data-canvas-expand-on-click]")?.getAttribute("data-canvas-key");
    if (key) setCardOpen(key, true);
  };

  // ── Keyboard ───────────────────────────────────────────────────────────────
  //
  // Arrows, Page Up/Down, Home/End and Space are the scroll box's own. Focus
  // moving to an off-screen row scrolls it into view natively too.

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if ((e.target as HTMLElement).closest("input, textarea, select, [role=listbox], [role=menu]")) return;
    switch (e.key) {
      case "+":
      case "=":
        zoomCentre(BUTTON_STEP);
        break;
      case "-":
      case "_":
        zoomCentre(1 / BUTTON_STEP);
        break;
      case "0":
        home();
        break;
      case "Escape":
        if (!expanded) return;
        setExpanded(false);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  // ── Search ─────────────────────────────────────────────────────────────────

  const [found, setFound] = useState<{ key: string; count: number; index: number } | null>(null);
  const goToMatch = useCallback(
    (index: number) => {
      const content = contentRef.current;
      const sc = scrollerRef.current;
      if (!content || !sc) return;
      const els = [...content.querySelectorAll("[data-canvas-match]")];
      if (!els.length) {
        content.querySelectorAll("[data-canvas-current]").forEach((el) => el.removeAttribute("data-canvas-current"));
        return setFound({ key: matchKey, count: 0, index: 0 });
      }
      const i = ((index % els.length) + els.length) % els.length;
      jumpTo(els[i]);
      setFound({ key: matchKey, count: els.length, index: i });
    },
    [jumpTo, matchKey],
  );
  // A new search: to its first match, once the rows carrying it are drawn.
  useEffect(() => {
    if (!fitted) return;
    if (matchKey) {
      goToMatch(0);
      return;
    }
    contentRef.current
      ?.querySelectorAll("[data-canvas-current]")
      .forEach((el) => el.removeAttribute("data-canvas-current"));
  }, [matchKey, fitted, goToMatch]);
  const shownFound = matchKey && found?.key === matchKey ? found : null;

  // ── Overview map ───────────────────────────────────────────────────────────

  const [map, setMap] = useState<{ w: number; h: number; m: number; items: (Box & { kind: string })[] } | null>(null);
  useEffect(() => {
    const content = contentRef.current;
    if (!content || !fitted) return;
    const measure = () => {
      const [w, h] = [content.offsetWidth, content.offsetHeight];
      if (!w || !h) return;
      const m = Math.min(MAP_W / w, MAP_MAX_H / h);
      mapScale.current = m;
      const items = [...content.querySelectorAll("[data-canvas-item]")].map((el) => ({
        ...boxIn(content, el),
        kind: el.getAttribute("data-canvas-item") ?? "",
      }));
      setMap({ w, h, m, items });
      requestAnimationFrame(updateMap);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(content);
    return () => ro.disconnect();
  }, [fitted, updateMap]);

  const mapPress = useRef<number | null>(null);
  const mapMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const sc = scrollerRef.current;
    if (!map || !sc || mapPress.current !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const k = rect.width / (map.w * map.m);
    const [cx, cy] = [(e.clientX - rect.left) / k / map.m, (e.clientY - rect.top) / k / map.m];
    const s = latest().scale;
    setView({ scale: s, x: sc.clientWidth / 2 - cx * s, y: sc.clientHeight / 2 - cy * s });
  };

  // ── Save as PDF ────────────────────────────────────────────────────────────

  // The chart as drawn now (this detail level, this search), printed from a
  // hidden frame on one page the chart's own size — the browser's print dialog
  // offers Save as PDF. The page's own stylesheets are copied over, so it looks
  // the same; the app's zoom is reset to 1.
  const saveAsPdf = async () => {
    const content = contentRef.current;
    if (!content) return;
    const [w, h] = [content.offsetWidth, content.offsetHeight];
    const frameEl = document.createElement("iframe");
    frameEl.setAttribute("aria-hidden", "true");
    Object.assign(frameEl.style, {
      position: "fixed",
      right: "0",
      bottom: "0",
      width: "0",
      height: "0",
      border: "0",
      visibility: "hidden",
    });
    document.body.appendChild(frameEl);
    const doc = frameEl.contentDocument;
    const win = frameEl.contentWindow;
    if (!doc || !win) return frameEl.remove();
    const styles = [...document.querySelectorAll('link[rel="stylesheet"], style')].map((n) => n.outerHTML).join("");
    // Without the passing highlights (a hover's line and lit cards, the current
    // search match): where the pointer was isn't part of the chart.
    const copy = content.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("path[data-canvas-lit]").forEach((el) => el.remove());
    copy.querySelectorAll("[data-canvas-lit], [data-canvas-current]").forEach((el) => {
      el.removeAttribute("data-canvas-lit");
      el.removeAttribute("data-canvas-current");
    });
    doc.open();
    doc.write(
      `<!doctype html><html class="${escapeHtml(document.documentElement.className)}" style="--app-zoom:1"><head><meta charset="utf-8"><title>${escapeHtml(exportTitle)}</title>${styles}` +
        `<style>@page{size:${w}px ${h}px;margin:0}html{zoom:1!important}body{margin:0;background:#fff}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}</style>` +
        `</head><body class="${escapeHtml(document.body.className)}"><div style="width:${w}px">${copy.innerHTML}</div></body></html>`,
    );
    doc.close();
    await Promise.all(
      [...doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map(
        (l) =>
          new Promise((done) =>
            l.sheet ? done(null) : (l.addEventListener("load", done), l.addEventListener("error", done)),
          ),
      ),
    );
    await doc.fonts?.ready;
    const cleanup = () => setTimeout(() => frameEl.remove(), 0);
    win.addEventListener("afterprint", cleanup, { once: true });
    // Some browsers never send afterprint for a frame: don't leave it behind.
    setTimeout(() => frameEl.isConnected && frameEl.remove(), 120_000);
    win.focus();
    win.print();
  };

  // (A button zoom is one step, not a gesture: committed and redrawn sharp at once.)
  const btn =
    "flex h-8 min-w-8 items-center justify-center px-2 text-sm font-semibold text-sdc-gray-600 motion-interactive hover:bg-sdc-gray-50 hover:text-sdc-navy not-first:border-l not-first:border-sdc-border";
  const group = "flex overflow-hidden rounded-lg border border-sdc-border bg-white shadow-sm";
  const glass =
    "flex size-7 items-center justify-center rounded-md text-sdc-gray-600 motion-interactive hover:bg-sdc-gray-50 hover:text-sdc-navy";

  return (
    <div
      ref={frameRef}
      className={`isolate flex overflow-clip rounded-xl border border-sdc-border bg-sdc-gray-50 ${
        expanded ? "fixed inset-4 z-40 shadow-2xl" : `relative ${className}`
      }`}
      onPointerDownCapture={onPointerDownCapture}
      onPointerDown={onPointerDown}
      onMouseDown={onMouseDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPress}
      onPointerCancel={endPress}
      onClickCapture={onClickCapture}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      {/* The chart's own area: the scroll box and everything floating over it. */}
      <div className="relative min-w-0 flex-1">
        {/* The scroll box. Scrollbars hidden: the map, drag and wheel do their job. */}
        <div
          ref={scrollerRef}
          data-scroll-own=""
          tabIndex={0}
          aria-label="Chart canvas: drag or arrow keys to move, scroll or plus and minus to zoom, 0 goes home"
          className="absolute inset-0 cursor-grab touch-pan-x touch-pan-y overflow-auto outline-none [overflow-anchor:none] [scrollbar-width:none] focus-visible:ring-2 focus-visible:ring-sdc-blue focus-visible:ring-inset [&::-webkit-scrollbar]:hidden"
          onScroll={onScroll}
        >
          {/* The sizer: the scroll range the chart is allowed (see "Clamped").
              Doesn't clip: it is only a little bigger than the chart, so a zoom-in
              gesture stretches past it, and clipping would cut the chart off. The
              stretch only grows the (hidden) scroll range until the zoom commits. */}
          <div
            ref={sizerRef}
            className="relative bg-sdc-gray-50"
            style={{ backgroundImage: "radial-gradient(circle, var(--color-sdc-border) 1px, transparent 1px)" }}
          >
            <div
              ref={contentRef}
              className="absolute left-0 top-0 w-max origin-top-left"
              style={{ visibility: fitted ? undefined : "hidden" }}
            >
              <CardContext value={cardContext}>{children}</CardContext>
            </div>
          </div>
        </div>
        {/* Over the content while dragging, so nothing under the pointer hovers. */}
        {dragging && <div aria-hidden className="absolute inset-0 cursor-grabbing" />}

        {/* The controls, along the top (2026-11-19; were along the bottom). The row
            itself lets presses through, so its empty stretch still drags the chart. */}
        <div
          className="pointer-events-none absolute left-3 right-3 top-3 flex flex-wrap items-center justify-end gap-2 *:pointer-events-auto"
          data-no-pan
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className="hidden rounded-md bg-white/80 px-2 py-1 text-note text-sdc-muted xl:inline">
            Click a card to show its people · Drag to move · Scroll to zoom
          </span>
          {matchKey && (
            <div className={group}>
              <span className="flex h-8 items-center px-3 text-xs font-medium text-sdc-gray-600 tabular-nums">
                {!shownFound
                  ? "Searching…"
                  : shownFound.count === 0
                    ? "No one matches"
                    : `${shownFound.index + 1} of ${shownFound.count} matches`}
              </span>
              {shownFound && shownFound.count > 1 && (
                <>
                  <button type="button" className={`${btn} text-xs`} onClick={() => goToMatch(shownFound.index - 1)}>
                    Previous
                  </button>
                  <button type="button" className={`${btn} text-xs`} onClick={() => goToMatch(shownFound.index + 1)}>
                    Next
                  </button>
                </>
              )}
            </div>
          )}
          {allowCompact && (
            <div className={group}>
              <button
                type="button"
                className={`${btn} text-xs disabled:pointer-events-none disabled:text-sdc-gray-400`}
                disabled={detail.all}
                onClick={() => setAllOpen(true)}
                title="Open every card, with its people"
              >
                Expand all
              </button>
              <button
                type="button"
                className={`${btn} text-xs disabled:pointer-events-none disabled:text-sdc-gray-400`}
                disabled={!detail.all && detail.open.size === 0}
                onClick={() => setAllOpen(false)}
                title="Close every card back to its summary: name, head count and hiring"
              >
                Collapse all
              </button>
            </div>
          )}
          {toolbar}
          <div className={group}>
            <button type="button" className={`${btn} text-xs`} onClick={saveAsPdf}>
              Save as PDF
            </button>
            <button type="button" className={`${btn} text-xs`} onClick={() => setExpanded((x) => !x)}>
              {expanded ? "Exit full screen" : "Full screen"}
            </button>
          </div>
          <div className={group}>
            {/* Home: the whole chart in view, from the top (what Fit did; the 0 key too). */}
            <button type="button" className={`${btn} gap-1 text-xs`} onClick={home} title="Back to the top of the chart, at 100% (0)">
              <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round">
                <path d="M2.5 7.5 8 3l5.5 4.5M4 6.5V13h3V9.5h2V13h3V6.5" />
              </svg>
              Home
            </button>
          </div>
        </div>

        {/* The zoom bar, along the bottom (2026-11-30; the zoom was − 100% + in the
            top row). The row lets presses through like the top one. */}
        <div
          className="pointer-events-none absolute inset-x-3 bottom-3 flex justify-center *:pointer-events-auto"
          data-no-pan
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="flex h-9 items-center gap-1 rounded-lg border border-sdc-border bg-white px-1 shadow-sm">
            <button
              type="button"
              className={glass}
              onClick={() => zoomCentre(1 / BUTTON_STEP)}
              aria-label="Zoom out"
              title="Zoom out (−)"
            >
              <MagnifierIcon plus={false} />
            </button>
            <input
              ref={sliderRef}
              type="range"
              min={0}
              max={1}
              step="any"
              defaultValue={scaleToSlider(1)}
              aria-label="Zoom"
              className="w-32 cursor-pointer accent-sdc-blue sm:w-48"
              onPointerDown={() => (sliding.current = true)}
              onPointerUp={endSlide}
              onPointerCancel={endSlide}
              onLostPointerCapture={endSlide}
              onInput={onSlide}
            />
            <button
              type="button"
              className={glass}
              onClick={() => zoomCentre(BUTTON_STEP)}
              aria-label="Zoom in"
              title="Zoom in (+)"
            >
              <MagnifierIcon plus />
            </button>
            <span aria-hidden className="h-5 w-px bg-sdc-border" />
            <button
              ref={labelRef}
              type="button"
              className="flex h-7 w-12 items-center justify-center rounded-md text-xs font-semibold tabular-nums text-sdc-gray-600 motion-interactive hover:bg-sdc-gray-50 hover:text-sdc-navy"
              onClick={() => zoomCentre(1 / latest().scale)}
              title="Zoom to 100%"
            >
              100%
            </button>
          </div>
        </div>

        {map && (
          <div
            className="absolute bottom-3 left-3 hidden cursor-pointer rounded-lg border border-sdc-border bg-white/90 p-1.5 shadow-sm sm:block"
            data-no-pan
            title="Overview: click or drag to move"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <svg
              width={map.w * map.m}
              height={map.h * map.m}
              className="block"
              onPointerDown={(e) => {
                cancelAnim();
                mapPress.current = e.pointerId;
                e.currentTarget.setPointerCapture(e.pointerId);
                mapMove(e);
              }}
              onPointerMove={mapMove}
              onPointerUp={() => (mapPress.current = null)}
              onPointerCancel={() => (mapPress.current = null)}
            >
              {map.items.map((r, i) => (
                <rect
                  key={i}
                  x={r.x * map.m}
                  y={r.y * map.m}
                  width={r.w * map.m}
                  height={r.h * map.m}
                  rx={r.kind === "panel" ? 3 : 1.5}
                  strokeWidth={0.75}
                  className={
                    r.kind === "panel" ? "fill-sdc-gray-50 stroke-sdc-border" : "fill-sdc-blue-light stroke-sdc-gray-400"
                  }
                />
              ))}
              <rect ref={mapViewRef} rx={2} strokeWidth={1.25} className="fill-sdc-blue/10 stroke-sdc-blue" />
            </svg>
          </div>
        )}
      </div>
      {sidebar}
    </div>
  );
}
