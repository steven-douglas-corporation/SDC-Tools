"use client";

import { useState, useTransition } from "react";
import { BUTTON_COMPACT, CARD_BASE } from "@/components/ui/classnames";
import { createTopicAction, renameTopicAction, setTopicActiveAction, type ActionResult } from "../actions";
import type { Topic } from "../service/topics";

// The company's list of topics, on the Topics tab: add one, reword one, retire one. A topic is
// never deleted, because projects and past pull requests keep the one they were given.

const SMALL_INPUT =
  "rounded-md border border-sdc-border bg-white px-2 py-1.5 text-sm text-sdc-navy focus:border-sdc-blue focus:outline-none";

function useRun() {
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  function run(work: () => Promise<ActionResult>, done?: () => void) {
    setError("");
    start(async () => {
      const res = await work();
      if (!res.ok) return setError(res.error);
      done?.();
    });
  }
  return { error, pending, run };
}

function TopicRow({ topic, canEdit }: { topic: Topic; canEdit: boolean }) {
  const [name, setName] = useState(topic.name);
  const { error, pending, run } = useRun();
  const uses = `${topic.projects} project${topic.projects === 1 ? "" : "s"}`;

  function save() {
    if (name.trim() === topic.name) return setName(topic.name);
    run(() => renameTopicAction(topic.id, name));
  }

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      {canEdit ? (
        <input
          aria-label={`Name of the topic ${topic.name}`}
          value={name}
          maxLength={80}
          disabled={pending}
          onChange={(e) => setName(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          className={`${SMALL_INPUT} min-w-[14rem] flex-1 ${topic.active ? "" : "text-sdc-gray-600"}`}
        />
      ) : (
        <span className={`min-w-[14rem] flex-1 text-sm ${topic.active ? "text-sdc-navy" : "text-sdc-gray-600"}`}>
          {topic.name}
        </span>
      )}
      <span className="w-24 text-xs text-sdc-gray-600 tabular-nums">{uses}</span>
      {!topic.active && <span className="text-xs font-semibold text-sdc-gray-600">Retired</span>}
      {canEdit && (
        <button
          type="button"
          disabled={pending}
          className={BUTTON_COMPACT}
          onClick={() => run(() => setTopicActiveAction(topic.id, !topic.active))}
        >
          {topic.active ? "Retire" : "Bring back"}
        </button>
      )}
      {error && (
        <span role="alert" className="w-full text-xs text-sdc-red-text">
          {error}
        </span>
      )}
    </li>
  );
}

export function Topics({ topics, canEdit }: { topics: Topic[]; canEdit: boolean }) {
  const [name, setName] = useState("");
  const { error, pending, run } = useRun();

  return (
    <section className={`${CARD_BASE} max-w-3xl p-4`}>
      <h2 className="text-sm font-semibold text-sdc-navy">Topics</h2>
      {topics.length === 0 ? (
        <p className="mt-2 text-sm text-sdc-gray-600">There are no topics yet.</p>
      ) : (
        <ul className="mt-2 divide-y divide-sdc-border-soft">
          {topics.map((t) => (
            // Remounted when its saved name changes, so the field shows what was saved.
            <TopicRow key={`${t.id}:${t.name}`} topic={t} canEdit={canEdit} />
          ))}
        </ul>
      )}
      {canEdit && (
        <form
          className="mt-3 flex flex-wrap items-end gap-2 border-t border-sdc-border-soft pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => createTopicAction(name),
              () => setName(""),
            );
          }}
        >
          <label className="flex min-w-[14rem] flex-1 flex-col gap-1 text-xs text-sdc-gray-600">
            New topic
            <input
              required
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              className={SMALL_INPUT}
            />
          </label>
          <button type="submit" disabled={pending} className={BUTTON_COMPACT}>
            Add topic
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-sdc-red-text">
          {error}
        </p>
      )}
    </section>
  );
}
