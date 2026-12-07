"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { JobPanel, money, startedJob, useJob } from "@/components/job-panel";
import type { CourseAction } from "@/lib/app/course-page";
import type { Job } from "@/lib/app/jobs";

type Props = { course: string; actions: CourseAction[]; cap: { usd: number } | { error: string }; job: Job | null };

/** The course's paid buttons (each says it costs money and shows the cap) and the panel that follows the running job. */
export function CourseActions({ course, actions, cap, job: initialJob }: Props) {
  const [job, setJob, running] = useJob(course, initialJob);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [questions, setQuestions] = useState("");
  const [minutes, setMinutes] = useState("");
  const api = `/api/c/${encodeURIComponent(course)}`;
  const capUsd = "usd" in cap ? cap.usd : null;
  const blocked = starting || running || capUsd === null;

  async function start(step: "prep" | "make-mock", options: Record<string, number>) {
    setStarting(true);
    setProblem(null);
    try {
      const res = await fetch(`${api}/${step}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(options) });
      const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!res.ok || !body.id) {
        setProblem(body.error ?? `The step could not start (error ${res.status}).`);
        return;
      }
      setJob(startedJob(body.id, step === "prep" ? "prep" : "exam", capUsd));
    } catch {
      setProblem("The app did not answer. Check that it is still running on the computer.");
    } finally {
      setStarting(false);
    }
  }

  function makeMock(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const options: Record<string, number> = {};
    if (questions.trim()) options.questions = Number(questions);
    if (minutes.trim()) options.minutes = Number(minutes);
    void start("make-mock", options);
  }

  const capText = capUsd === null ? "" : ` (spend cap ${money(capUsd)})`;
  const button =
    "w-full rounded-lg bg-blue-700 px-4 py-3 text-left text-base font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-gray-400 sm:w-auto";

  return (
    <section aria-label="Paid steps" className="mt-6 flex flex-col gap-4">
      {"error" in cap && (
        <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          The paid buttons are off until the spend cap is fixed: {cap.error}
        </p>
      )}

      {actions.includes("prep") && (
        <div className="flex flex-col gap-2">
          <button type="button" className={button} disabled={blocked} onClick={() => void start("prep", {})}>
            Read my course — uses the model{capText}
          </button>
          <p className="text-sm opacity-75">
            Reads your past exams and lecture files to learn the test&apos;s shape and the topics. This costs money; it stops at the spend cap.
          </p>
        </div>
      )}

      {actions.includes("make_mock") && (
        <form onSubmit={makeMock} className="flex flex-col gap-3 rounded-lg border border-black/10 p-4 dark:border-white/15">
          <div className="flex flex-wrap gap-4">
            <label className="flex flex-col gap-1 text-sm">
              Questions (optional)
              <input
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                placeholder="as in your tests"
                value={questions}
                onChange={(e) => setQuestions(e.target.value)}
                className="w-40 rounded border border-black/20 bg-transparent px-3 py-2 text-base dark:border-white/25"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Minutes (optional)
              <input
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                placeholder="as in your tests"
                value={minutes}
                onChange={(e) => setMinutes(e.target.value)}
                className="w-40 rounded border border-black/20 bg-transparent px-3 py-2 text-base dark:border-white/25"
              />
            </label>
          </div>
          <button type="submit" className={button} disabled={blocked}>
            Make the next mock — uses the model{capText}
          </button>
          <p className="text-sm opacity-75">Writes a new mock test and its PDF. This costs money; it stops at the spend cap.</p>
        </form>
      )}

      {problem && (
        <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {problem}
        </p>
      )}

      {job && <JobPanel job={job} course={course} onChange={setJob} />}
    </section>
  );
}
