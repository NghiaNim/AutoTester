"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, postJson } from "./api";
import type { LibraryState, Outline } from "./api";
import { QuizPanel } from "./quiz-panel";
import { SlideViewer } from "./slide-viewer";

const SIZES = [5, 10, 15] as const;
const POLL_MS = 2000;

type View = { kind: "welcome" } | { kind: "slide"; chunkId: string } | { kind: "quiz"; id: string };

const allSlideIds = (outline: Outline) => outline.units.flatMap((u) => u.topics.flatMap((t) => t.slides.map((s) => s.chunk_id)));

/** Checkbox that shows a partly chosen group as indeterminate. */
function GroupCheck({ ids, chosen, onChange, label }: { ids: string[]; chosen: Set<string>; onChange: (ids: string[], on: boolean) => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const count = ids.filter((id) => chosen.has(id)).length;
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = count > 0 && count < ids.length;
  }, [count, ids.length]);
  return <input ref={ref} type="checkbox" aria-label={label} className="size-4 shrink-0 accent-blue-600" checked={ids.length > 0 && count === ids.length} onChange={(e) => onChange(ids, e.target.checked)} />;
}

export function LearnApp() {
  const [lib, setLib] = useState<LibraryState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [size, setSize] = useState<number>(5);
  const [view, setView] = useState<View>({ kind: "welcome" });
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [openUnits, setOpenUnits] = useState<Set<string>>(new Set());
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await api<LibraryState>("/api/learn");
      setLib(next);
      setLoadError(null);
      // Slides that no longer exist (a material was deleted) drop out of the selection.
      if (next.outline) {
        const live = new Set(allSlideIds(next.outline));
        setChosen((prev) => new Set([...prev].filter((id) => live.has(id))));
      }
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    // Initial load of the library from the server.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  const organizing = lib?.organize.state === "running";
  const quizRunning = lib?.quizzes.some((q) => q.status.state === "running") ?? false;
  useEffect(() => {
    if (!organizing && !quizRunning) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [organizing, quizRunning, refresh]);

  const upload = async (files: FileList | File[]) => {
    const list = [...files];
    if (list.length === 0) return;
    const form = new FormData();
    for (const f of list) form.append("files", f);
    setBusy(`Uploading ${list.length} file${list.length > 1 ? "s" : ""}…`);
    setActionError(null);
    try {
      await api("/api/learn/materials", { method: "POST", body: form });
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      void refresh();
    }
  };

  const remove = async (id: string, name: string) => {
    if (!window.confirm(`Remove ${name} from your library?`)) return;
    setActionError(null);
    try {
      await api(`/api/learn/materials/${id}`, { method: "DELETE" });
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    }
    void refresh();
  };

  const toggle = (ids: string[], on: boolean) =>
    setChosen((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const makeQuiz = async (chunkIds: string[]) => {
    setActionError(null);
    setBusy("Planning your quiz…");
    try {
      const { id } = await postJson<{ id: string }>("/api/learn/quizzes", { chunk_ids: chunkIds, size });
      setView({ kind: "quiz", id });
      void refresh();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const outline = lib?.outline ?? null;
  const units = useMemo(() => outline?.units ?? [], [outline]);
  const toggleUnit = (name: string) =>
    setOpenUnits((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-4 px-4 py-6 lg:flex-row">
      <aside className="flex w-full flex-col gap-4 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:w-[26rem] lg:shrink-0 lg:overflow-y-auto">
        <header>
          <h1 className="text-2xl font-semibold tracking-tight">Learn</h1>
          <p className="text-sm opacity-70">Upload your slides, browse them by topic, and quiz yourself on the ones you pick.</p>
        </header>

        <section
          aria-label="Upload materials"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void upload(e.dataTransfer.files);
          }}
          className={`rounded-lg border-2 border-dashed p-4 text-center text-sm transition-colors ${dragging ? "border-blue-500 bg-blue-500/10" : "border-foreground/20"}`}
        >
          <p className="mb-2">Drop slides and documents here</p>
          <button type="button" onClick={() => fileInput.current?.click()} className="rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700 disabled:opacity-50" disabled={busy !== null}>
            Choose files
          </button>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            accept=".pdf,.pptx,.docx,.png,.jpg,.jpeg,.gif,.webp"
            onChange={(e) => {
              if (e.target.files) void upload(e.target.files);
              e.target.value = "";
            }}
          />
          <p className="mt-2 text-xs opacity-60">PDF, PowerPoint (.pptx), Word (.docx) or pictures</p>
        </section>

        {busy && <p className="text-sm" role="status">{busy}</p>}
        {actionError && <p className="rounded-md bg-red-500/10 p-2 text-sm text-red-700 dark:text-red-300" role="alert">{actionError}</p>}
        {loadError && <p className="rounded-md bg-red-500/10 p-2 text-sm text-red-700 dark:text-red-300" role="alert">Could not load your library: {loadError}</p>}

        {lib && lib.materials.length > 0 && (
          <section aria-label="Your materials">
            <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide opacity-60">Materials</h2>
            <ul className="flex flex-col gap-1 text-sm">
              {lib.materials.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-2">
                  <span className="truncate" title={m.name}>{m.name}</span>
                  <button type="button" onClick={() => void remove(m.id, m.name)} className="shrink-0 rounded px-1.5 text-xs opacity-60 hover:bg-red-500/10 hover:opacity-100" aria-label={`Remove ${m.name}`}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {lib?.organize.state === "running" && (
          <p className="flex items-center gap-2 rounded-md bg-blue-500/10 p-2 text-sm" role="status">
            <span className="inline-block size-3 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
            Reading and organizing your materials… Large decks take a few minutes the first time.
          </p>
        )}
        {lib?.organize.state === "failed" && (
          <p className="rounded-md bg-red-500/10 p-2 text-sm text-red-700 dark:text-red-300" role="alert">Organizing failed: {lib.organize.error}</p>
        )}

        {outline && (
          <section aria-label="Topics" className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wide opacity-60">Topics</h2>
              <span className="text-xs opacity-60">{outline.slide_count} slides</span>
            </div>
            <ul className="flex flex-col gap-2">
              {units.map((unit) => {
                const unitIds = unit.topics.flatMap((t) => t.slides.map((s) => s.chunk_id));
                const open = openUnits.has(unit.name) || units.length === 1;
                return (
                  <li key={unit.name} className="rounded-lg border border-foreground/15">
                    <div className="flex items-center gap-2 p-2">
                      <GroupCheck ids={unitIds} chosen={chosen} onChange={toggle} label={`Choose all of ${unit.name}`} />
                      <button type="button" onClick={() => toggleUnit(unit.name)} className="flex flex-1 items-center justify-between text-left font-medium" aria-expanded={open}>
                        <span>{unit.name}</span>
                        <span className="text-xs opacity-60">{open ? "▾" : "▸"} {unitIds.length}</span>
                      </button>
                    </div>
                    {open && (
                      <ul className="flex flex-col gap-2 border-t border-foreground/10 p-2">
                        {unit.topics.map((topic) => {
                          const topicIds = topic.slides.map((s) => s.chunk_id);
                          return (
                            <li key={topic.id}>
                              <div className="flex items-center gap-2">
                                <GroupCheck ids={topicIds} chosen={chosen} onChange={toggle} label={`Choose all of ${topic.name}`} />
                                <span className="flex-1 text-sm font-medium">{topic.name}</span>
                                <button type="button" onClick={() => void makeQuiz(topicIds)} disabled={busy !== null} className="rounded px-1.5 text-xs text-blue-700 hover:bg-blue-500/10 disabled:opacity-50 dark:text-blue-300">
                                  Quiz me
                                </button>
                              </div>
                              <ul className="ml-6 mt-1 flex flex-col">
                                {topic.slides.map((s) => {
                                  const active = view.kind === "slide" && view.chunkId === s.chunk_id;
                                  return (
                                    <li key={s.chunk_id} className="flex items-center gap-2">
                                      <input type="checkbox" className="size-3.5 shrink-0 accent-blue-600" checked={chosen.has(s.chunk_id)} onChange={(e) => toggle([s.chunk_id], e.target.checked)} aria-label={`Choose ${s.label} ${s.title}`} />
                                      <button type="button" onClick={() => setView({ kind: "slide", chunkId: s.chunk_id })} className={`flex min-w-0 flex-1 gap-2 rounded px-1 py-0.5 text-left text-sm hover:bg-foreground/5 ${active ? "bg-blue-500/10" : ""}`}>
                                        <span className="shrink-0 tabular-nums opacity-60">{s.label}</span>
                                        <span className="truncate">{s.title || s.file}</span>
                                      </button>
                                    </li>
                                  );
                                })}
                              </ul>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {lib && lib.quizzes.length > 0 && (
          <section aria-label="Your quizzes">
            <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide opacity-60">Quizzes</h2>
            <ul className="flex flex-col gap-1 text-sm">
              {[...lib.quizzes].reverse().map((q) => (
                <li key={q.id}>
                  <button type="button" onClick={() => setView({ kind: "quiz", id: q.id })} className={`flex w-full items-center justify-between gap-2 rounded px-1 py-0.5 text-left hover:bg-foreground/5 ${view.kind === "quiz" && view.id === q.id ? "bg-blue-500/10" : ""}`}>
                    <span className="truncate">{q.title}{q.version > 1 ? ` (v${q.version})` : ""}</span>
                    <span className="shrink-0 text-xs opacity-60">{q.status.state === "ready" ? `${q.size} q` : q.status.state === "running" ? "writing…" : q.status.state}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {outline && (
          <div className="sticky bottom-0 flex items-center gap-2 border-t border-foreground/15 bg-background py-3">
            <button type="button" onClick={() => void makeQuiz([...chosen])} disabled={chosen.size === 0 || busy !== null} className="flex-1 rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-40">
              {chosen.size === 0 ? "Tick slides to quiz yourself" : `Quiz me on ${chosen.size} slide${chosen.size > 1 ? "s" : ""}`}
            </button>
            <label className="flex items-center gap-1 text-sm">
              <span className="sr-only">Questions</span>
              <select value={size} onChange={(e) => setSize(Number(e.target.value))} className="rounded-md border border-foreground/20 bg-background px-2 py-2">
                {SIZES.map((n) => (
                  <option key={n} value={n}>{n} questions</option>
                ))}
              </select>
            </label>
            {chosen.size > 0 && (
              <button type="button" onClick={() => setChosen(new Set())} className="text-xs opacity-60 hover:opacity-100">Clear</button>
            )}
          </div>
        )}
      </aside>

      <main className="min-w-0 flex-1">
        {view.kind === "slide" && <SlideViewer key={view.chunkId} chunkId={view.chunkId} onQuizTopic={(topicId) => {
          const topic = units.flatMap((u) => u.topics).find((t) => t.id === topicId);
          if (topic) void makeQuiz(topic.slides.map((s) => s.chunk_id));
        }} />}
        {view.kind === "quiz" && <QuizPanel key={view.id} id={view.id} onOpenSlide={(chunkId) => setView({ kind: "slide", chunkId })} onNewVersion={(ids) => void makeQuiz(ids)} onChanged={() => void refresh()} />}
        {view.kind === "welcome" && (
          <div className="flex h-full min-h-64 flex-col items-center justify-center gap-2 rounded-lg border border-foreground/15 p-8 text-center">
            {lib && lib.materials.length === 0 ? (
              <>
                <p className="text-lg font-medium">Start by uploading your slides</p>
                <p className="max-w-md text-sm opacity-70">The app reads every page, groups them into lectures and topics, and lets you open any slide. Tick the slides you want to practise and it writes a quiz on just those.</p>
              </>
            ) : (
              <>
                <p className="text-lg font-medium">Open a slide or tick some to quiz yourself</p>
                <p className="max-w-md text-sm opacity-70">Every quiz question is checked by a second model before you see it, and each answer links back to the slides it came from.</p>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
