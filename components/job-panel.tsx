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
  if (job.queued) return "Waiting for a worker to start it. This page updates by itself; you can leave it and come back.";
  if (job.status === "running") return "Running. This page updates by itself; you can leave it and come back.";
  if (job.status === "done") return `Done — ${spent(job)}.`;
  if (job.status === "failed") return `Failed — ${spent(job)}. ${job.error ?? ""}`.trim();
  return job.error ? `Stopped — ${job.error}` : "Stopped — run it again; answers already paid for are cached.";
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

/** Hosted: a job still waiting for a worker can be cancelled; the page then shows it stopped and offers the step again. */
function CancelQueued({ job, course, onChange }: { job: Job; course: string; onChange: (job: Job) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/c/${encodeURIComponent(course)}/jobs/${encodeURIComponent(job.id)}/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const body = (await res.json().catch(() => ({}))) as Job & { error?: string };
      if (!res.ok) setError(body.error ?? "The job could not be cancelled.");
      else {
        onChange(body);
        router.refresh();
      }
    } catch {
      setError("The job could not be cancelled. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-2 flex flex-col gap-1">
      <button type="button" onClick={cancel} disabled={busy} className="w-fit rounded border border-black/20 px-3 py-1 text-sm hover:bg-black/5 disabled:opacity-50 dark:border-white/25 dark:hover:bg-white/10">
        {busy ? "Cancelling…" : "Cancel"}
      </button>
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}

/** The running or last job: its title, state with spend against the cap, and its progress lines. */
export function JobPanel({ job, course, onChange }: { job: Job; course?: string; onChange?: (job: Job) => void }) {
  const running = job.status === "running";
  return (
    <section aria-live="polite" aria-label="Job progress" className="rounded-lg border border-black/10 p-4 dark:border-white/15">
      <h2 className="text-lg font-semibold">{running ? JOB_TITLE[job.kind] : `Last step: ${JOB_TITLE[job.kind].toLowerCase()}`}</h2>
      <p className={`mt-1 text-sm ${job.status === "failed" ? "text-red-700 dark:text-red-400" : ""}`}>{jobState(job)}</p>
      {job.queued && course && onChange && <CancelQueued job={job} course={course} onChange={onChange} />}
      {job.lines.length > 0 && (
        <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap rounded bg-black/5 p-3 text-xs leading-5 dark:bg-white/10">{job.lines.slice(-200).join("\n")}</pre>
      )}
    </section>
  );
}
