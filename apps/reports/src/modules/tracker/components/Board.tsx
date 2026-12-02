"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { BUTTON_COMPACT, CARD_BASE } from "@/components/ui/classnames";
import { confirmRemainingAction, moveTaskAction, updateTaskAction, type TaskEdit } from "../actions";
import type { Board as BoardData, BoardStatus, BoardTask } from "../service/queries";
import type { OpenCard } from "../service/tasks";
import { CloseUnderPrompt } from "./CloseUnderPrompt";
import { NewCardDialog } from "./NewCardDialog";
import { forecastReason, hours, shortDate, uncountedComparison } from "./format";

/** A move that is waiting for an answer about the open cards under the card being closed. */
interface CloseAsk {
  status: BoardStatus;
  cards: OpenCard[];
}

// One project's board. Columns are the project's statuses; a card shows what a person typed
// (who, how much is left, due date) next to what the forecast says and why.
//
// Moving a card is a status change through the service, so the status log and completion date
// are written with it. A card can be dragged to another column, or moved with the status menu
// on it. The menu stays because dragging cannot be done from a keyboard or easily on a phone.

const SMALL_INPUT =
  "rounded-md border border-sdc-border bg-white px-2 py-1.5 text-sm text-sdc-navy focus:border-sdc-blue focus:outline-none";

const COLUMN_TONE: Record<BoardStatus["category"], string> = {
  todo: "border-t-sdc-border",
  in_progress: "border-t-sdc-blue",
  blocked: "border-t-sdc-red",
  done: "border-t-sdc-green",
  cancelled: "border-t-sdc-border",
};

/** How the board is grouped into horizontal lanes: not at all, or one lane per epic or feature. */
type GroupBy = "none" | "epic" | "feature";

/** The lane that holds cards with no ancestor of the grouped kind (an epic itself, when grouping
 *  by feature; a stray card under nothing; and so on). Kept last, after the real lanes. */
const NO_LANE = "__none__";

/**
 * The key of the nearest card at or above `task` whose kind is `wantLabel` (so a story grouped by
 * feature returns the feature it sits under, and a feature returns itself), or null when the chain
 * reaches the top without one. `byKey` maps every card's key to the card, to walk `parentKey` up.
 */
function laneKeyFor(task: BoardTask, wantLabel: string, byKey: Map<string, BoardTask>): string {
  const seen = new Set<string>();
  let cur: BoardTask | undefined = task;
  while (cur && !seen.has(cur.key)) {
    if (cur.kindLabel === wantLabel) return cur.key;
    seen.add(cur.key);
    cur = cur.parentKey ? byKey.get(cur.parentKey) : undefined;
  }
  return NO_LANE;
}

function Editor({ task, board, onDone }: { task: BoardTask; board: BoardData; onDone: () => void }) {
  const [assigneeId, setAssigneeId] = useState(task.assigneePersonId?.toString() ?? "");
  const [remaining, setRemaining] = useState(task.remainingHours?.toString() ?? "");
  const [priority, setPriority] = useState(task.priority.toString());
  const [dueDate, setDueDate] = useState(task.dueDate ?? "");
  const [estimated, setEstimated] = useState(task.estimatedCompletionDate ?? "");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const isTask = task.type === "task";

  function save() {
    const changes: TaskEdit = {};
    const nextAssignee = assigneeId ? Number(assigneeId) : null;
    if (nextAssignee !== task.assigneePersonId) changes.assigneePersonId = nextAssignee;
    const nextRemaining = remaining.trim() === "" ? null : Number(remaining);
    if (isTask && nextRemaining !== task.remainingHours) changes.remainingEffortHours = nextRemaining;
    if (Number(priority) !== task.priority) changes.priority = Number(priority);
    if ((dueDate || null) !== task.dueDate) changes.dueDate = dueDate || null;
    if ((estimated || null) !== task.estimatedCompletionDate) changes.estimatedCompletionDate = estimated || null;
    if (Object.keys(changes).length === 0) return onDone();
    if (changes.remainingEffortHours != null && !Number.isFinite(changes.remainingEffortHours)) {
      return setError("Remaining hours must be a number.");
    }
    setError("");
    start(async () => {
      const res = await updateTaskAction({ taskId: task.id, projectKey: board.project.key, changes });
      if (!res.ok) return setError(res.error);
      onDone();
    });
  }

  return (
    <div className="mt-3 space-y-2 border-t border-sdc-border-soft pt-3 text-xs">
      {isTask && (
        <label className="flex items-center justify-between gap-2">
          <span className="font-semibold text-sdc-navy">Assignee</span>
          <select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} className={`${SMALL_INPUT} w-40`}>
            <option value="">Nobody</option>
            {board.people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {isTask && (
        <label className="flex items-center justify-between gap-2">
          <span className="font-semibold text-sdc-navy">Hours left</span>
          <input
            inputMode="decimal"
            value={remaining}
            placeholder={task.estimateHours != null ? `${task.estimateHours} (the estimate)` : "none"}
            onChange={(e) => setRemaining(e.target.value)}
            className={`${SMALL_INPUT} w-40`}
          />
        </label>
      )}
      <label className="flex items-center justify-between gap-2">
        <span className="font-semibold text-sdc-navy">Priority</span>
        <select value={priority} onChange={(e) => setPriority(e.target.value)} className={`${SMALL_INPUT} w-40`}>
          {[1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              {n}
              {n === 1 ? " (highest)" : n === 5 ? " (lowest)" : ""}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center justify-between gap-2">
        <span className="font-semibold text-sdc-navy">Due</span>
        <input
          type="date"
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value)}
          className={`${SMALL_INPUT} w-40`}
        />
      </label>
      <label className="flex items-center justify-between gap-2">
        <span className="font-semibold text-sdc-navy">Your estimate</span>
        <input
          type="date"
          value={estimated}
          onChange={(e) => setEstimated(e.target.value)}
          className={`${SMALL_INPUT} w-40`}
        />
      </label>
      {error && <p className="text-sdc-red-text">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2 pt-1">
        {isTask && task.stale && task.remainingHours != null && (
          <button
            type="button"
            disabled={pending}
            className={BUTTON_COMPACT}
            title="Says the hours left are still right, without changing them"
            onClick={() =>
              start(async () => {
                const res = await confirmRemainingAction(task.id, board.project.key);
                if (!res.ok) setError(res.error);
              })
            }
          >
            Still right
          </button>
        )}
        <button type="button" disabled={pending} className={BUTTON_COMPACT} onClick={onDone}>
          Cancel
        </button>
        <button type="button" disabled={pending} className={BUTTON_COMPACT} onClick={save}>
          {pending ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}

/** What a dragged card carries. A custom type, so a dragged link or file is never mistaken for a card. */
const DRAG_TYPE = "application/x-sdc-tracker-task";

function Card({
  task,
  board,
  canEdit,
  blockTo,
  setBlockTo,
  closeAsk,
  setCloseAsk,
}: {
  task: BoardTask;
  board: BoardData;
  canEdit: boolean;
  /** Set while the person is being asked why this task is blocked, before the move is sent. */
  blockTo: BoardStatus | null;
  setBlockTo: (status: BoardStatus | null) => void;
  /** Set while the person is being asked what to do with the open cards under this one. */
  closeAsk: CloseAsk | null;
  setCloseAsk: (ask: CloseAsk | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [blockedReason, setBlockedReason] = useState("");
  const [unblockDate, setUnblockDate] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const status = board.statuses.find((s) => s.id === task.statusId);
  const closed = status?.category === "done" || status?.category === "cancelled";

  function move(to: BoardStatus, reason?: string, unblock?: string, closeUnder?: "done" | "cancelled") {
    setError("");
    start(async () => {
      const res = await moveTaskAction({
        taskId: task.id,
        projectKey: board.project.key,
        toStatusId: to.id,
        blockedReason: reason ?? null,
        expectedUnblockDate: unblock || null,
        closeUnder,
      });
      if (!res.ok) return setError(res.error);
      // Not moved: it has open cards under it, and the person has to say what happens to them.
      if (res.openUnder.length) return setCloseAsk({ status: to, cards: res.openUnder });
      setCloseAsk(null);
      setBlockTo(null);
      setBlockedReason("");
      setUnblockDate("");
    });
  }

  const late = !closed && task.dueDate && task.forecastFinish && (task.p80Finish ?? task.forecastFinish) > task.dueDate;

  return (
    <li
      className={`${CARD_BASE} p-3 text-sm ${pending ? "opacity-60" : ""} ${canEdit && !editing && !blockTo ? "cursor-grab active:cursor-grabbing" : ""}`}
      // Not draggable while a form on the card is open: dragging would fight with selecting text in it.
      draggable={canEdit && !editing && !blockTo && !closeAsk}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, String(task.id));
        e.dataTransfer.effectAllowed = "move";
      }}
    >
      <div className="flex items-start justify-between gap-2">
        {/* Blue, like every other link in the app, so it is obvious the card opens. */}
        <Link
          href={`/tracker/${board.project.key}/${task.key.slice(task.key.lastIndexOf("-") + 1)}`}
          draggable={false}
          title={`Open ${task.key}`}
          className="font-mono text-xs font-semibold text-sdc-blue hover:underline"
        >
          {task.key}
        </Link>
        <span className="flex items-center gap-1">
          {/* Task is the default and goes unmarked, so a plain board is not a wall of labels. */}
          {task.kindLabel !== "Task" && (
            <span className="rounded-full bg-sdc-gray-100 px-2 py-0.5 text-micro font-bold uppercase text-sdc-gray-600">
              {task.kindLabel}
            </span>
          )}
          {task.priority <= 2 && (
            <span className="rounded-full bg-sdc-yellow-bg px-2 py-0.5 text-micro font-bold text-sdc-yellow-text">
              P{task.priority}
            </span>
          )}
        </span>
      </div>
      <p className="mt-1 font-semibold">
        <Link
          href={`/tracker/${board.project.key}/${task.key.slice(task.key.lastIndexOf("-") + 1)}`}
          draggable={false}
          className="text-sdc-navy hover:text-sdc-blue hover:underline"
        >
          {task.title}
        </Link>
      </p>

      {task.parentKey && (
        <p className="mt-0.5 text-xs text-sdc-gray-600">
          Under{" "}
          <Link
            href={`/tracker/${board.project.key}/${task.parentKey.slice(task.parentKey.lastIndexOf("-") + 1)}`}
            draggable={false}
            className="font-mono font-semibold text-sdc-blue hover:underline"
          >
            {task.parentKey}
          </Link>
        </p>
      )}

      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs text-sdc-gray-600">
        {/* A card with cards under it carries no hours itself: it shows what they add up to. */}
        {task.rollup && (
          <>
            <dt>Contains</dt>
            <dd className="text-sdc-navy">
              {task.rollup.cards} {task.rollup.cards === 1 ? "card" : "cards"}, {task.rollup.done} done
            </dd>
            {!closed && (
              <>
                <dt>Left</dt>
                <dd className="text-sdc-navy">{hours(task.rollup.remainingHours)}</dd>
              </>
            )}
          </>
        )}
        {task.type === "task" && !task.rollup && (
          <>
            <dt>Who</dt>
            <dd className="text-sdc-navy">{task.assigneeName ?? "Nobody yet"}</dd>
          </>
        )}
        {task.type === "task" && !task.rollup && !closed && (
          <>
            <dt>Left</dt>
            <dd className="text-sdc-navy">
              {task.remainingHours != null
                ? hours(task.remainingHours)
                : task.estimateHours != null
                  ? `${hours(task.estimateHours)} (${task.bucketLabel ?? "estimate"})`
                  : "No estimate"}
              {/* Only worth saying when there is a number that could have gone out of date. */}
              {task.stale && task.remainingHours != null && (
                <span className="ml-1 text-sdc-yellow-text">· not updated lately</span>
              )}
            </dd>
          </>
        )}
        {task.checklistTotal > 0 && (
          <>
            <dt>Checklist</dt>
            <dd className="text-sdc-navy">
              {task.checklistDone} of {task.checklistTotal} ticked
            </dd>
          </>
        )}
        {task.dueDate && (
          <>
            <dt>Due</dt>
            <dd className={late ? "font-semibold text-sdc-red-text" : "text-sdc-navy"}>{shortDate(task.dueDate)}</dd>
          </>
        )}
        {closed ? (
          task.actualCompletionDate && (
            <>
              <dt>Done</dt>
              <dd className="text-sdc-navy">{shortDate(task.actualCompletionDate)}</dd>
            </>
          )
        ) : (
          <>
            <dt>Forecast</dt>
            <dd className="text-sdc-navy">
              {task.rollup ? (
                task.rollup.forecastFinish ? (
                  <strong>{shortDate(task.rollup.forecastFinish)}</strong>
                ) : (
                  "—"
                )
              ) : task.forecastFinish ? (
                <>
                  {task.forecastStart !== task.forecastFinish && `${shortDate(task.forecastStart)} → `}
                  <strong>{shortDate(task.forecastFinish)}</strong>
                  {task.p80Finish &&
                    task.p80Finish !== task.forecastFinish &&
                    ` (safe date ${shortDate(task.p80Finish)})`}
                </>
              ) : (
                "—"
              )}
            </dd>
          </>
        )}
      </dl>

      {!closed && (
        <p className="mt-2 text-xs italic text-sdc-gray-600">
          {task.rollup
            ? task.rollup.notForecast > 0
              ? `Finishes when the cards under it do. ${task.rollup.notForecast} of them ${task.rollup.notForecast === 1 ? "is" : "are"} not forecast, so the date is not the whole story.`
              : "Finishes when the cards under it do."
            : forecastReason(task)}
        </p>
      )}
      {task.uncountedHours != null && (
        <p className="mt-1 text-xs text-sdc-yellow-text">
          {hours(task.uncountedHours)} entered on this card {task.uncountedHours === 1 ? "is" : "are"} not counted,
          because cards sit under it.{" "}
          {uncountedComparison(task.uncountedHours, task.rollup?.remainingHours ?? 0, task.unsizedUnder)}
        </p>
      )}
      {task.blockedReason && <p className="mt-1 text-xs text-sdc-red-text">Blocked: {task.blockedReason}</p>}

      {canEdit && (
        <div className="mt-3 flex items-center justify-between gap-2">
          <select
            aria-label={`Move ${task.key}`}
            value={task.statusId}
            disabled={pending}
            onChange={(e) => {
              const to = board.statuses.find((s) => s.id === Number(e.target.value));
              if (!to || to.id === task.statusId) return;
              if (to.category === "blocked") setBlockTo(to);
              else move(to);
            }}
            className={`${SMALL_INPUT} min-w-0 flex-1`}
          >
            {board.statuses.map((s) => (
              <option key={s.id} value={s.id}>
                {s.id === task.statusId ? s.name : `Move to ${s.name}`}
              </option>
            ))}
          </select>
          {!editing && (
            <button type="button" className={BUTTON_COMPACT} onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
        </div>
      )}

      {blockTo && (
        <form
          className="mt-3 space-y-2 border-t border-sdc-border-soft pt-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            move(blockTo, blockedReason, unblockDate);
          }}
        >
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-sdc-navy">What is blocking it?</span>
            <input
              required
              autoFocus
              value={blockedReason}
              onChange={(e) => setBlockedReason(e.target.value)}
              className={SMALL_INPUT}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold text-sdc-navy">Expected to be unblocked (optional)</span>
            <input
              type="date"
              value={unblockDate}
              onChange={(e) => setUnblockDate(e.target.value)}
              className={SMALL_INPUT}
            />
            <span className="text-sdc-gray-600">
              With a date it is forecast from then. Without one it is left out of the forecast.
            </span>
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" className={BUTTON_COMPACT} onClick={() => setBlockTo(null)}>
              Cancel
            </button>
            <button type="submit" disabled={pending} className={BUTTON_COMPACT}>
              Move to {blockTo.name}
            </button>
          </div>
        </form>
      )}

      {closeAsk && (closeAsk.status.category === "done" || closeAsk.status.category === "cancelled") && (
        <CloseUnderPrompt
          cardKey={task.key}
          cards={closeAsk.cards}
          toName={closeAsk.status.name}
          toCategory={closeAsk.status.category}
          pending={pending}
          onChoose={(choice) => move(closeAsk.status, undefined, undefined, choice)}
          onCancel={() => setCloseAsk(null)}
        />
      )}

      {error && <p className="mt-2 text-xs text-sdc-red-text">{error}</p>}
      {editing && <Editor task={task} board={board} onDone={() => setEditing(false)} />}
    </li>
  );
}

export function Board({ board, canEdit }: { board: BoardData; canEdit: boolean }) {
  // A viewer on this project sees the board but cannot change it, whatever the app permission says.
  const mayChange = canEdit && (board.project.myRole === "contributor" || board.project.myRole === "manager");
  // Cancelled is kept off the board unless something is in it: an empty column nobody uses is noise.
  const columns = board.statuses.filter(
    (s) => s.category !== "cancelled" || board.tasks.some((t) => t.statusId === s.id),
  );

  // Which card is being asked for a blocked reason. Held here, not on the card, because the
  // question can be raised two ways: from the card's own menu, or by dropping it on a blocked column.
  const [blockPrompt, setBlockPrompt] = useState<{ taskId: number; status: BoardStatus } | null>(null);
  // The same for "what about the open cards under it", which a drop can raise as well.
  const [closePrompt, setClosePrompt] = useState<({ taskId: number } & CloseAsk) | null>(null);
  // A string so each drop target is distinct: the column alone when flat, the lane-and-column when
  // grouped, where the same status appears once per lane.
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [dropError, setDropError] = useState("");
  const [dropping, startDrop] = useTransition();
  const [groupBy, setGroupBy] = useState<GroupBy>("none");

  function drop(status: BoardStatus, e: React.DragEvent) {
    e.preventDefault();
    setDragOver(null);
    const task = board.tasks.find((t) => t.id === Number(e.dataTransfer.getData(DRAG_TYPE)));
    if (!task || task.statusId === status.id) return;
    setDropError("");
    // A blocked status needs a reason, so the drop opens the same question the menu does.
    if (status.category === "blocked") return setBlockPrompt({ taskId: task.id, status });
    startDrop(async () => {
      const res = await moveTaskAction({ taskId: task.id, projectKey: board.project.key, toStatusId: status.id });
      if (!res.ok) return setDropError(`${task.key}: ${res.error}`);
      if (res.openUnder.length) setClosePrompt({ taskId: task.id, status, cards: res.openUnder });
    });
  }

  // The drag-and-drop wiring a droppable cell needs, keyed so only the cell under the pointer lights up.
  function dropProps(status: BoardStatus, key: string) {
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!mayChange || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (dragOver !== key) setDragOver(key);
      },
      onDragLeave: (e: React.DragEvent) => {
        // Leaving for a child of the cell is not leaving the cell.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(null);
      },
      onDrop: (e: React.DragEvent) => mayChange && drop(status, e),
    };
  }

  const renderCard = (t: BoardTask) => (
    <Card
      key={t.id}
      task={t}
      board={board}
      canEdit={mayChange}
      blockTo={blockPrompt?.taskId === t.id ? blockPrompt.status : null}
      setBlockTo={(status) => setBlockPrompt(status ? { taskId: t.id, status } : null)}
      closeAsk={closePrompt?.taskId === t.id ? closePrompt : null}
      setCloseAsk={(ask) => setClosePrompt(ask ? { taskId: t.id, ...ask } : null)}
    />
  );

  // Only offer a grouping the project can actually use: an Epic lane needs an epic, a Feature lane a
  // feature. A project with neither keeps the flat board and never sees the control.
  const hasEpic = board.tasks.some((t) => t.kindLabel === "Epic");
  const hasFeature = board.tasks.some((t) => t.kindLabel === "Feature");
  const options: [GroupBy, string][] = [["none", "None"]];
  if (hasEpic) options.push(["epic", "Epic"]);
  if (hasFeature) options.push(["feature", "Feature"]);
  // Fall back to the flat board if the chosen grouping stopped being available (the last epic moved,
  // say): never render a lane view the options no longer offer.
  const grouping: GroupBy = options.some(([v]) => v === groupBy) ? groupBy : "none";

  const toolbar = (options.length > 1 || mayChange) && (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {options.length > 1 ? (
        <div className="flex items-center gap-2">
          <span className="text-sm text-sdc-gray-600">Group by</span>
          <div className="flex overflow-hidden rounded-md border border-sdc-border text-sm">
            {options.map(([value, label], i) => (
              <button
                key={value}
                type="button"
                aria-pressed={grouping === value}
                onClick={() => setGroupBy(value)}
                className={`px-3 py-1.5 ${i > 0 ? "border-l border-sdc-border" : ""} ${
                  grouping === value
                    ? "bg-sdc-blue font-semibold text-white"
                    : "bg-white text-sdc-navy hover:bg-sdc-gray-100"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <span />
      )}
      {mayChange && <NewCardDialog board={board} />}
    </div>
  );

  // The flat board: one column per status, as it has always been.
  if (grouping === "none") {
    return (
      <div className="space-y-4">
        {toolbar}
        {dropError && <p className="text-sm text-sdc-red-text">{dropError}</p>}
        <div className={`flex gap-3 overflow-x-auto pb-2 ${dropping ? "opacity-70" : ""}`}>
          {columns.map((s) => {
            const tasks = board.tasks.filter((t) => t.statusId === s.id);
            const over = s.wipLimit != null && tasks.length > s.wipLimit;
            const key = `col-${s.id}`;
            return (
              <section
                key={s.id}
                aria-label={s.name}
                {...dropProps(s, key)}
                className={`flex w-72 shrink-0 flex-col rounded-xl border border-t-4 border-sdc-border p-2 ${COLUMN_TONE[s.category]} ${
                  dragOver === key ? "bg-sdc-blue-light ring-2 ring-sdc-blue/40" : "bg-background"
                }`}
              >
                <h2 className="flex items-center justify-between px-1 pb-2 text-sm font-semibold text-sdc-navy">
                  {s.name}
                  <span
                    className={`text-xs font-normal ${over ? "font-semibold text-sdc-red-text" : "text-sdc-gray-600"}`}
                  >
                    {tasks.length}
                    {s.wipLimit != null ? ` / ${s.wipLimit}` : ""}
                  </span>
                </h2>
                {/* min-h so an empty column is still something to drop on */}
                <ul className="flex min-h-16 flex-1 flex-col gap-2">{tasks.map(renderCard)}</ul>
              </section>
            );
          })}
        </div>
      </div>
    );
  }

  // The grouped board: cards fall into a lane by the epic or feature they sit under. The status
  // columns run across as before; a card still appears once, in its status, inside its lane.
  const wantLabel = grouping === "epic" ? "Epic" : "Feature";
  const byKey = new Map(board.tasks.map((t) => [t.key, t]));
  const laneOrder: string[] = [];
  const laneTasks = new Map<string, BoardTask[]>();
  for (const t of board.tasks) {
    const lane = laneKeyFor(t, wantLabel, byKey);
    if (!laneTasks.has(lane)) {
      laneTasks.set(lane, []);
      laneOrder.push(lane);
    }
    laneTasks.get(lane)!.push(t);
  }
  // Real lanes first, then the catch-all for cards with no such ancestor.
  const lanes = [...laneOrder.filter((k) => k !== NO_LANE), ...(laneTasks.has(NO_LANE) ? [NO_LANE] : [])];
  const template = { gridTemplateColumns: `200px repeat(${columns.length}, 288px)` };

  return (
    <div className="space-y-4">
      {toolbar}
      {dropError && <p className="text-sm text-sdc-red-text">{dropError}</p>}
      <div className={`overflow-x-auto pb-2 ${dropping ? "opacity-70" : ""}`}>
        {/* The column titles, once across the top; the counts are the project totals for the status. */}
        <div className="grid gap-3" style={template}>
          <div />
          {columns.map((s) => {
            const tasks = board.tasks.filter((t) => t.statusId === s.id);
            const over = s.wipLimit != null && tasks.length > s.wipLimit;
            return (
              <h2
                key={s.id}
                className={`flex items-center justify-between rounded-t-md border-t-4 px-2 py-1 text-sm font-semibold text-sdc-navy ${COLUMN_TONE[s.category]}`}
              >
                {s.name}
                <span
                  className={`text-xs font-normal ${over ? "font-semibold text-sdc-red-text" : "text-sdc-gray-600"}`}
                >
                  {tasks.length}
                  {s.wipLimit != null ? ` / ${s.wipLimit}` : ""}
                </span>
              </h2>
            );
          })}
        </div>
        {lanes.map((lane) => {
          const head = lane === NO_LANE ? null : byKey.get(lane);
          const count = laneTasks.get(lane)!.length;
          const num = head ? head.key.slice(head.key.lastIndexOf("-") + 1) : null;
          return (
            <div key={lane} className="mt-3 grid gap-3" style={template}>
              {/* The lane label: the epic or feature itself, or the catch-all. */}
              <div className="self-start rounded-xl border border-l-4 border-sdc-border border-l-sdc-blue bg-background p-2">
                {head ? (
                  <>
                    <Link
                      href={`/tracker/${board.project.key}/${num}`}
                      className="font-mono text-xs font-semibold text-sdc-blue hover:underline"
                    >
                      {head.key}
                    </Link>
                    <p className="mt-0.5 text-sm font-semibold text-sdc-navy">{head.title}</p>
                  </>
                ) : (
                  <p className="text-sm font-semibold text-sdc-navy">No {wantLabel.toLowerCase()}</p>
                )}
                <p className="mt-1 text-xs text-sdc-gray-600">
                  {count} {count === 1 ? "card" : "cards"}
                </p>
              </div>
              {columns.map((s) => {
                const cell = laneTasks.get(lane)!.filter((t) => t.statusId === s.id);
                const key = `${lane}::${s.id}`;
                return (
                  <section
                    key={s.id}
                    aria-label={`${head ? head.key : `No ${wantLabel.toLowerCase()}`} · ${s.name}`}
                    {...dropProps(s, key)}
                    className={`rounded-xl border border-sdc-border p-2 ${
                      dragOver === key ? "bg-sdc-blue-light ring-2 ring-sdc-blue/40" : "bg-background"
                    }`}
                  >
                    <ul className="flex min-h-16 flex-col gap-2">{cell.map(renderCard)}</ul>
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
