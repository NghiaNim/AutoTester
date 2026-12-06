"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Job } from "@/lib/app/jobs";

const POLL_MS = 2000;
export const money = (usd: number) => `$${usd.toFixed(2)}`;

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

/** A job just started from this page, shown until the first poll answers. */
export function startedJob(id: string, kind: Job["kind"], capUsd: number | null): Job {
  return { id, kind, status: "running", started_at: "", finished_at: null, lines: [], error: null, spent_usd: 0, cap_usd: capUsd };
}

/** Follows a running job: polls `/api/c/<course>/jobs/<id>` every 2 s and refreshes the page once it finishes. */
export function useJob(course: string, initial: Job | null) {
  const router = useRouter();
  const [job, setJob] = useState<Job | null>(initial);
  const api = `/api/c/${encodeURIComponent(course)}`;
  const jobId = job?.id ?? null;
  const running = job?.status === "running";

  useEffect(() => {
    if (!jobId || !running) return;
    let live = true;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`${api}/jobs/${encodeURIComponent(jobId)}`, { cache: "no-store" });
        if (!res.ok || !live) return;
        const next = (await res.json()) as Job;
        setJob(next);
        // The step finished: show what it made.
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

  return [job, setJob, running] as const;
}

/** The running or last job: its title, state with spend against the cap, and its progress lines. */
export function JobPanel({ job }: { job: Job }) {
  const running = job.status === "running";
  return (
    <section aria-live="polite" aria-label="Job progress" className="rounded-lg border border-black/10 p-4 dark:border-white/15">
      <h2 className="text-lg font-semibold">{running ? JOB_TITLE[job.kind] : `Last step: ${JOB_TITLE[job.kind].toLowerCase()}`}</h2>
      <p className={`mt-1 text-sm ${job.status === "failed" ? "text-red-700 dark:text-red-400" : ""}`}>{jobState(job)}</p>
      {job.lines.length > 0 && (
        <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap rounded bg-black/5 p-3 text-xs leading-5 dark:bg-white/10">{job.lines.slice(-200).join("\n")}</pre>
      )}
    </section>
  );
}
