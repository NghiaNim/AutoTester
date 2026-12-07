"use client";

import { useCallback, useEffect, useState } from "react";
import { api, postJson } from "./api";
import type { OutlineSlide, QuizState, ResultView } from "./api";

const POLL_MS = 2000;

function Sources({ sources, onOpenSlide }: { sources: OutlineSlide[]; onOpenSlide: (chunkId: string) => void }) {
  if (sources.length === 0) return null;
  return (
    <p className="mt-2 flex flex-wrap items-center gap-1 text-xs opacity-80">
      <span className="opacity-70">From:</span>
      {sources.map((s) => (
        <button key={s.chunk_id} type="button" onClick={() => onOpenSlide(s.chunk_id)} className="rounded bg-foreground/5 px-1.5 py-0.5 hover:bg-blue-500/10" title={s.title}>
          {s.file ? `${s.file} ` : ""}{s.label}
        </button>
      ))}
    </p>
  );
}

/** A quiz: waits while it is written, takes answers on screen, then shows what was right, why, and where to revise. */
export function QuizPanel({ id, onOpenSlide, onNewVersion, onChanged }: { id: string; onOpenSlide: (chunkId: string) => void; onNewVersion: (chunkIds: string[]) => void; onChanged: () => void }) {
  const [state, setState] = useState<QuizState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ResultView | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [retaking, setRetaking] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await api<QuizState>(`/api/learn/quizzes/${encodeURIComponent(id)}`);
      setState(next);
      setError(null);
      return next;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, [id]);

  useEffect(() => {
    // Loads the quiz, then polls while it is being written.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const tick = async () => {
      const next = await load();
      if (!live) return;
      if (next?.meta.status.state === "running") timer = setTimeout(() => void tick(), POLL_MS);
      else onChanged();
    };
    void tick();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
    // onChanged is a fresh closure each render; polling depends only on the quiz.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const view = await postJson<ResultView>(`/api/learn/quizzes/${encodeURIComponent(id)}/attempts`, { answers });
      setResult(view);
      setRetaking(false);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  };

  if (!state) return error ? <p className="rounded-md bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300" role="alert">{error}</p> : <p className="p-3 text-sm opacity-60">Loading quiz…</p>;
  const { meta, quiz } = state;

  if (meta.status.state === "running") {
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-foreground/15 p-8 text-center" role="status">
        <span className="inline-block size-6 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
        <p className="font-medium">Writing your quiz…</p>
        <p className="max-w-md text-sm opacity-70">Each question is written from your slides, then answered by an independent model without the key. Questions that fail are rewritten. This usually takes under a minute.</p>
      </div>
    );
  }
  if (meta.status.state === "failed" || !quiz) {
    return (
      <div className="flex flex-col gap-3 rounded-lg border border-red-500/30 p-6" role="alert">
        <p className="font-medium">This quiz could not be written.</p>
        <p className="text-sm opacity-80">{meta.status.error ?? "Unknown error"}</p>
        <button type="button" onClick={() => onNewVersion(meta.chunk_ids)} className="self-start rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700">Try again</button>
      </div>
    );
  }

  const shown = retaking ? null : (result ?? state.result);
  const answeredCount = quiz.questions.filter((q) => (answers[String(q.number)] ?? "").trim()).length;

  return (
    <article className="flex flex-col gap-4">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-xs uppercase tracking-wide opacity-60">Quiz{meta.version > 1 ? ` · version ${meta.version}` : ""} · {quiz.questions.length} questions · {quiz.total_points} points</p>
          <h2 className="text-xl font-semibold">{meta.title.replace(/^Quiz: /, "")}</h2>
        </div>
        {shown && (
          <div className="flex gap-2">
            <button type="button" onClick={() => { setAnswers({}); setResult(null); setRetaking(true); }} className="rounded-md border border-foreground/20 px-3 py-1.5 text-sm hover:bg-foreground/5">Retake</button>
            <button type="button" onClick={() => onNewVersion(meta.chunk_ids)} className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700">New questions on these slides</button>
          </div>
        )}
      </header>

      {shown && (
        <section className="rounded-lg bg-blue-500/10 p-4" aria-label="Score">
          <p className="text-3xl font-semibold tabular-nums">{Math.round(shown.total_points * 100) / 100} / {shown.max_points}</p>
          <p className="text-sm opacity-80">
            {shown.questions.filter((q) => q.correct).length} of {shown.questions.length} fully right.
            {shown.questions.some((q) => !q.correct) ? " Open the slides under each missed question to revise." : " Nicely done."}
          </p>
        </section>
      )}

      {error && <p className="rounded-md bg-red-500/10 p-2 text-sm text-red-700 dark:text-red-300" role="alert">{error}</p>}

      <ol className="flex flex-col gap-4">
        {quiz.questions.map((q) => {
          const key = String(q.number);
          const graded = shown?.questions.find((g) => g.number === q.number) ?? null;
          const border = graded ? (graded.correct ? "border-green-600/50" : graded.points > 0 ? "border-amber-500/60" : "border-red-500/50") : "border-foreground/15";
          return (
            <li key={q.number} className={`rounded-lg border p-4 ${border}`}>
              <div className="mb-2 flex items-baseline justify-between gap-2">
                <span className="text-sm font-semibold">Question {q.number}</span>
                <span className="text-xs opacity-60">
                  {graded ? `${Math.round(graded.points * 100) / 100} / ${graded.max_points}` : `${q.points} point${q.points === 1 ? "" : "s"}`}
                </span>
              </div>
              <div className="learn-prose leading-7" dangerouslySetInnerHTML={{ __html: q.prompt_html }} />

              {q.options && (
                <fieldset className="mt-3 flex flex-col gap-1.5" disabled={graded !== null}>
                  <legend className="sr-only">Options for question {q.number}</legend>
                  {q.options.map((o) => {
                    const picked = (graded ? graded.your_answer : answers[key]) === o.label;
                    const isKey = graded?.correct_answer?.startsWith(`${o.label}.`) || graded?.correct_answer === o.label;
                    const tone = graded ? (isKey ? "bg-green-600/10 border-green-600/40" : picked ? "bg-red-500/10 border-red-500/40" : "border-transparent") : picked ? "bg-blue-500/10 border-blue-500/40" : "border-transparent hover:bg-foreground/5";
                    return (
                      <label key={o.label} className={`flex cursor-pointer items-start gap-2 rounded-md border px-2 py-1.5 ${tone}`}>
                        <input type="radio" name={`q${q.number}`} value={o.label} checked={picked} onChange={() => setAnswers((a) => ({ ...a, [key]: o.label }))} className="mt-1.5 accent-blue-600" />
                        <span className="font-medium">{q.type === "true_false" ? "" : `${o.label}.`}</span>
                        <span className="learn-prose" dangerouslySetInnerHTML={{ __html: o.text_html }} />
                      </label>
                    );
                  })}
                </fieldset>
              )}

              {!q.options && (
                <textarea
                  aria-label={`Your answer to question ${q.number}`}
                  className="mt-3 min-h-24 w-full rounded-md border border-foreground/20 bg-background p-2 text-sm disabled:opacity-80"
                  placeholder="Write your answer in a sentence or two"
                  value={graded ? (graded.your_answer ?? "") : (answers[key] ?? "")}
                  disabled={graded !== null}
                  onChange={(e) => setAnswers((a) => ({ ...a, [key]: e.target.value }))}
                />
              )}

              {graded && (
                <div className="mt-3 flex flex-col gap-2 rounded-md bg-foreground/5 p-3 text-sm">
                  <p className="font-medium">{graded.correct ? "Correct." : graded.your_answer === null ? "Not answered." : graded.points > 0 ? "Partly right." : "Not quite."}</p>
                  {!graded.correct && graded.correct_answer && <p>Correct answer: <span className="font-medium">{graded.correct_answer}</span></p>}
                  {graded.criteria.length > 0 && (
                    <ul className="flex flex-col gap-1">
                      {graded.criteria.map((c, i) => (
                        <li key={i}><span className="font-medium">{c.name}</span> ({Math.round(c.points_earned * 100) / 100}/{c.points_possible}): {c.reasoning}</li>
                      ))}
                    </ul>
                  )}
                  {graded.feedback && !/^Correct\.$/.test(graded.feedback) && graded.criteria.length > 0 && <p>{graded.feedback}</p>}
                  <details open={!graded.correct}>
                    <summary className="cursor-pointer font-medium">Explanation</summary>
                    <div className="learn-prose mt-1 leading-6" dangerouslySetInnerHTML={{ __html: graded.solution_html }} />
                  </details>
                </div>
              )}
              <Sources sources={q.sources} onOpenSlide={onOpenSlide} />
            </li>
          );
        })}
      </ol>

      {!shown && (
        <div className="sticky bottom-0 flex items-center justify-between gap-2 border-t border-foreground/15 bg-background py-3">
          <span className="text-sm opacity-70">{answeredCount} of {quiz.questions.length} answered</span>
          <button type="button" onClick={() => void submit()} disabled={submitting || answeredCount === 0} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-40">
            {submitting ? "Checking…" : "Check my answers"}
          </button>
        </div>
      )}
    </article>
  );
}
