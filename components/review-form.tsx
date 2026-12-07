"use client";

import Link from "next/link";
import { useState } from "react";
import type { FormEvent } from "react";
import { JobPanel, money, startedJob, useJob } from "@/components/job-panel";
import type { Job } from "@/lib/app/jobs";
import type { ReviewItem } from "@/lib/app/submit";

type Props = { course: string; n: number; items: ReviewItem[]; stale: boolean; graded: boolean; job: Job | null; cap: { usd: number } | { error: string } };

/** What the owner says a question's answer is: an option, typed text, or blank. */
type Answer = { state: "answered" | "blank"; selected_option: string | null; transcription: string };

const button =
  "w-full rounded-lg bg-blue-700 px-4 py-4 text-center text-lg font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-gray-400";
const link = "text-blue-700 underline dark:text-blue-400";

function initialAnswer(item: ReviewItem): Answer {
  const r = item.reading;
  if (r.state === "blank") return { state: "blank", selected_option: null, transcription: "" };
  return { state: "answered", selected_option: r.selected_option, transcription: r.transcription ?? "" };
}

function readingText(item: ReviewItem): string {
  const r = item.reading;
  if (r.state === "unreadable") return "Could not be read.";
  if (r.state === "blank") return "Read as blank.";
  return `Read as ${r.selected_option ?? `“${r.transcription ?? ""}”`}`;
}

/** Each unsure reading with its answer area from the photo, editable; "Confirm and grade" saves them as checked and grades (paid). */
export function ReviewForm({ course, n, items, stale, graded, job: initialJob, cap }: Props) {
  const [answers, setAnswers] = useState<Record<number, Answer>>(() => Object.fromEntries(items.map((i) => [i.number, initialAnswer(i)])));
  const [job, setJob, running] = useJob(course, initialJob);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const base = `/c/${encodeURIComponent(course)}/m/${n}`;
  const capUsd = "usd" in cap ? cap.usd : null;
  const set = (number: number, change: Partial<Answer>) => setAnswers((a) => ({ ...a, [number]: { ...a[number]!, ...change } }));

  if (stale) {
    return (
      <p role="alert" className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900">
        Your photos changed since they were read — <Link className={link} href={`${base}/submit`}>read again</Link> before checking.
      </p>
    );
  }

  if (graded && items.length === 0) {
    return (
      <p className="mt-4">
        Graded. <Link className={link} href={`${base}/report`}>See the report</Link>.
      </p>
    );
  }

  async function confirm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const readings = items.map((item) => {
      const a = answers[item.number]!;
      if (a.state === "blank") return { number: item.number, state: "blank" as const };
      return item.options ? { number: item.number, state: "answered" as const, selected_option: a.selected_option } : { number: item.number, state: "answered" as const, transcription: a.transcription };
    });
    setStarting(true);
    setProblem(null);
    try {
      const res = await fetch(`/api/c/${encodeURIComponent(course)}/m/${n}/confirm`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ readings }) });
      const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!res.ok || !body.id) setProblem(body.error ?? `Could not start grading (error ${res.status}).`);
      else setJob(startedJob(body.id, "grade", capUsd));
    } catch {
      setProblem("The app did not answer. Check that it is still running on the computer.");
    } finally {
      setStarting(false);
    }
  }

  return (
    <form onSubmit={(e) => void confirm(e)} className="mt-4 flex flex-col gap-5">
      {items.length === 0 ? (
        <p>
          Nothing to check: every answer was read clearly, or the answers have not been read yet. <Link className={link} href={`${base}/submit`}>Back to submit</Link>.
        </p>
      ) : (
        <p className="text-sm opacity-80">The reader was not sure of these. Compare each with your paper and fix it if needed.</p>
      )}
      {items.map((item) => {
        const a = answers[item.number]!;
        return (
          <fieldset key={item.number} className="flex flex-col gap-3 rounded-lg border border-black/10 p-4 dark:border-white/15">
            <legend className="px-1 font-semibold">
              Question {item.number} <span className="font-normal opacity-70">({item.type})</span>
            </legend>
            <p className="line-clamp-3 text-sm opacity-80">{item.prompt}</p>
            {item.crop ? (
              // eslint-disable-next-line @next/next/no-img-element -- a data URL cut from the uploaded photo
              <img src={item.crop} alt={`Your answer to question ${item.number}, from the photo`} className="w-full rounded border border-black/10" />
            ) : (
              <p className="text-sm italic opacity-70">The answer area could not be cut from the photo; look at your paper.</p>
            )}
            <p className="text-sm">
              {readingText(item)} <span className="opacity-60">(sure: {Math.round(item.reading.confidence * 100)}%)</span>
            </p>
            {item.options ? (
              <div role="radiogroup" aria-label={`Answer to question ${item.number}`} className="flex flex-wrap gap-2">
                {item.options.map((label) => {
                  const on = a.state === "answered" && a.selected_option === label;
                  return (
                    <button
                      key={label}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => set(item.number, { state: "answered", selected_option: label })}
                      className={`min-w-14 rounded-lg border-2 px-4 py-3 text-lg font-semibold ${on ? "border-blue-700 bg-blue-700 text-white" : "border-black/20 dark:border-white/25"}`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            ) : (
              <textarea
                value={a.transcription}
                onChange={(e) => set(item.number, { state: "answered", transcription: e.target.value })}
                disabled={a.state === "blank"}
                rows={4}
                aria-label={`Answer to question ${item.number}`}
                className="w-full rounded border border-black/20 bg-transparent p-2 text-base disabled:opacity-50 dark:border-white/25"
              />
            )}
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={a.state === "blank"} onChange={(e) => set(item.number, { state: e.target.checked ? "blank" : "answered" })} className="h-5 w-5" />
              I left this blank
            </label>
          </fieldset>
        );
      })}
      {"error" in cap && (
        <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          The paid buttons are off until the spend cap is fixed: {cap.error}
        </p>
      )}
      {problem && (
        <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {problem}
        </p>
      )}
      {items.length > 0 && (
        <div className="flex flex-col gap-2">
          <button type="submit" className={button} disabled={starting || running || capUsd === null}>
            Confirm and grade — uses the model{capUsd === null ? "" : ` (spend cap ${money(capUsd)})`}
          </button>
          <p className="text-sm opacity-75">Saves your answers as checked, then grades the mock. Grading costs money; it stops at the spend cap.</p>
        </div>
      )}
      {job && <JobPanel job={job} course={course} onChange={setJob} />}
    </form>
  );
}
