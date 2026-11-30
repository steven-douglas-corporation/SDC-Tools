"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { BUTTON_PRIMARY } from "@/components/ui/classnames";

// The tracker's chat assistant: a launcher in the corner and the chat panel it opens. It is a
// self-contained client component with no tracker-page props, so the day the assistant becomes a
// whole-app panel it moves from the tracker layout to the app layout unchanged. Everything it knows
// comes from the server route (/api/tracker/assistant), which answers as the signed-in person.

interface Msg {
  role: "user" | "assistant";
  text: string;
  error?: boolean;
}

/** Turn the current path into a short "where the person is" hint for the assistant. */
function contextFromPath(pathname: string): string | null {
  const m = pathname.match(/^\/tracker\/([A-Za-z0-9-]+?)(?:\/(\d+))?(?:\/|$)/);
  if (!m) return null;
  const key = m[1].toUpperCase();
  if (key === "PEOPLE" || key === "TIMELINE") return null; // these are tracker pages, not project keys
  return m[2] ? `card ${key}-${m[2]}` : `project ${key}`;
}

export function Assistant() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const pathname = usePathname();
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages, status]);

  function appendToLast(text: string) {
    setMessages((m) => {
      const last = m[m.length - 1];
      if (!last || last.role !== "assistant") return m;
      return [...m.slice(0, -1), { ...last, text: last.text + text }];
    });
  }

  function setLastError(message: string) {
    setMessages((m) => {
      const last = m[m.length - 1];
      if (!last || last.role !== "assistant") return [...m, { role: "assistant", text: message, error: true }];
      const text = last.text ? `${last.text}\n\n${message}` : message;
      return [...m.slice(0, -1), { ...last, text, error: true }];
    });
  }

  async function send() {
    const question = draft.trim();
    if (!question || busy) return;
    const history: Msg[] = [...messages, { role: "user", text: question }];
    setMessages([...history, { role: "assistant", text: "" }]);
    setDraft("");
    setBusy(true);
    setStatus("Thinking…");
    try {
      const res = await fetch("/api/tracker/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: history.map((m) => ({ role: m.role, text: m.text })),
          context: contextFromPath(pathname),
        }),
      });
      if (!res.ok || !res.body) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        setLastError(payload?.error ?? "The assistant is unavailable right now.");
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          const event = JSON.parse(line) as
            | { type: "text"; text: string }
            | { type: "tool"; label: string }
            | { type: "error"; message: string }
            | { type: "done" };
          if (event.type === "text") {
            setStatus(null);
            appendToLast(event.text);
          } else if (event.type === "tool") {
            setStatus(event.label);
          } else if (event.type === "error") {
            setStatus(null);
            setLastError(event.message);
          }
        }
      }
    } catch {
      setLastError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
      setStatus(null);
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }

  return (
    <>
      <button
        ref={launcher}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={open ? "Close the assistant" : "Ask the assistant"}
        className={`${BUTTON_PRIMARY} fixed bottom-4 right-4 z-40 shadow-md`}
      >
        {open ? "Close" : "Ask the assistant"}
      </button>

      {open && (
        <section
          role="dialog"
          aria-label="Tracker assistant"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setOpen(false);
              launcher.current?.focus();
            }
          }}
          className="fixed bottom-20 right-4 z-40 flex w-[22rem] max-w-[calc(var(--app-vw)-2rem)] flex-col overflow-hidden rounded-xl border border-sdc-border bg-white shadow-xl"
          style={{ height: "32rem", maxHeight: "calc(var(--app-vh) * 0.8)" }}
        >
          <header className="flex items-center justify-between border-b border-sdc-border px-4 py-3">
            <div>
              <p className="text-sm font-semibold text-sdc-navy">Tracker assistant</p>
              <p className="text-xs text-sdc-muted">Answers from your projects. Read-only.</p>
            </div>
          </header>

          <div ref={scroller} className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
            {messages.length === 0 && (
              <p className="text-sm text-sdc-muted">
                Ask about your projects, tasks, schedules, forecasts or hours — for example,
                <span className="text-sdc-navy"> &ldquo;which of my projects are at risk?&rdquo;</span>
              </p>
            )}
            {messages.map((m, i) => (
              <div key={i} className={m.role === "user" ? "text-right" : "text-left"}>
                <div
                  className={[
                    "inline-block max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm",
                    m.role === "user"
                      ? "bg-sdc-blue-light text-sdc-navy"
                      : m.error
                        ? "border border-sdc-red-border bg-sdc-red-bg text-sdc-red-text"
                        : "bg-sdc-gray-100 text-sdc-navy",
                  ].join(" ")}
                >
                  {m.text || (m.role === "assistant" && !status ? "…" : "")}
                </div>
              </div>
            ))}
            {status && <p className="text-xs italic text-sdc-muted">{status}</p>}
          </div>

          <div className="border-t border-sdc-border p-3">
            <textarea
              ref={input}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              rows={2}
              placeholder="Ask a question…"
              className="w-full resize-none rounded-lg border border-sdc-border px-3 py-2 text-sm text-sdc-navy outline-none focus:border-sdc-blue"
            />
            <div className="mt-2 flex justify-end">
              <button type="button" onClick={() => void send()} disabled={busy || !draft.trim()} className={BUTTON_PRIMARY}>
                {busy ? "Working…" : "Send"}
              </button>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
