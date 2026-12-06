"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { CourseAction } from "@/lib/app/course-page";
import type { Job } from "@/lib/app/jobs";

type Props = { course: string; actions: CourseAction[]; cap: { usd: number } | { error: string }; job: Job | null };

const POLL_MS = 2000;
const money = (usd: number) => `$${usd.toFixed(2)}`;

const JOB_TITLE: Record<Job["kind"], string> = {
  prep: "Reading your course",
  exam: "Making the next mock",
  read: "Reading your answers",
  grade: "Grading",
};

function spent(job: Job): string {
  return job.cap_usd === null ? `spent ${money(job.spent_usd)}` : `spent ${money(job.spent_usd)} of ${money(job.cap_usd)}`;
}

function jobState(job: Job): string {
  if (job.status === "running") return "Running. This page updates by itself; you can leave it and come back.";
  if (job.status === "done") return `Done — ${spent(job)}.`;
  if (job.status === "failed") return `Failed — ${spent(job)}. ${job.error ?? ""}`.trim();
  return "Stopped — run it again; answers already paid for are cached.";
}

/** The course's paid buttons (each says it costs money and shows the cap) and the panel that follows the running job. */
export function CourseActions({ course, actions, cap, job: initialJob }: Props) {
  const router = useRouter();
  const [job, setJob] = useState<Job | null>(initialJob);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [questions, setQuestions] = useState("");
  const [minutes, setMinutes] = useState("");
  const api = `/api/c/${encodeURIComponent(course)}`;
  const jobId = job?.id ?? null;
  const running = job?.status === "running";
  const capUsd = "usd" in cap ? cap.usd : null;
  const blocked = starting || running || capUsd === null;

  useEffect(() => {
    if (!jobId || !running) return;
    let live = true;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`${api}/jobs/${encodeURIComponent(jobId)}`, { cache: "no-store" });
        if (!res.ok || !live) return;
        const next = (await res.json()) as Job;
        setJob(next);
        // The step finished: show what it made (prepared course, new mock).
        if (next.status !== "running") router.refresh();
      } catch {
        // The app may be restarting; the next poll tries again.
      }
    }, POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, jobId, running, router]);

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
      setJob({ id: body.id, kind: step === "prep" ? "prep" : "exam", status: "running", started_at: "", finished_at: null, lines: [], error: null, spent_usd: 0, cap_usd: capUsd });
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

      {job && (
        <section aria-live="polite" aria-label="Job progress" className="rounded-lg border border-black/10 p-4 dark:border-white/15">
          <h2 className="text-lg font-semibold">
            {running ? JOB_TITLE[job.kind] : `Last step: ${JOB_TITLE[job.kind].toLowerCase()}`}
          </h2>
          <p className={`mt-1 text-sm ${job.status === "failed" ? "text-red-700 dark:text-red-400" : ""}`}>{jobState(job)}</p>
          {job.lines.length > 0 && (
            <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap rounded bg-black/5 p-3 text-xs leading-5 dark:bg-white/10">
              {job.lines.slice(-200).join("\n")}
            </pre>
          )}
        </section>
      )}
    </section>
  );
}
