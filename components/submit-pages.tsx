"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { directUpload } from "@/components/direct-upload";
import { JobPanel, money, startedJob, useJob } from "@/components/job-panel";
import type { Job } from "@/lib/app/jobs";
import type { Checklist, ChecklistPhoto } from "@/lib/app/submit";

type Props = {
  course: string;
  n: number;
  checklist: Checklist;
  read: { unsure: number } | null;
  stale: boolean;
  graded: boolean;
  graded_current: boolean;
  job: Job | null;
  cap: { usd: number } | { error: string };
  /** Hosted: photos go straight to Storage (sign, PUT, finish) instead of through the app's server. */
  direct?: boolean;
};

const button =
  "w-full rounded-lg bg-blue-700 px-4 py-4 text-center text-lg font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-gray-400";
const secondary =
  "w-full rounded-lg border-2 border-blue-700 px-4 py-4 text-center text-lg font-semibold text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50 dark:text-blue-300 dark:hover:bg-white/5";
const list = (pages: number[]) => pages.join(", ");

function Summary({ c }: { c: Checklist }) {
  if (c.error) return <p className="text-red-700 dark:text-red-400">The photos could not be checked: {c.error}</p>;
  if (c.expected_pages === null) return <p>This mock&apos;s exam.json is unreadable, so its pages are unknown.</p>;
  const problems = c.missing.length + c.duplicate.length + c.foreign.length;
  return (
    <ul className="flex flex-col gap-1">
      <li className={c.missing.length === 0 ? "text-green-800 dark:text-green-400" : ""}>
        Pages found: {c.found.length} of {c.expected_pages}
        {c.found.length > 0 && ` (${list(c.found)})`}
      </li>
      {c.missing.length > 0 && <li className="font-semibold text-red-700 dark:text-red-400">Missing: page {list(c.missing)} — its questions score 0 unless you add a photo.</li>}
      {c.duplicate.length > 0 && <li className="text-amber-800 dark:text-amber-300">Photographed twice: page {list(c.duplicate)} (only the first photo is used).</li>}
      {c.foreign.length > 0 && (
        <li className="text-amber-800 dark:text-amber-300">
          {c.foreign.length} photo{c.foreign.length === 1 ? "" : "s"} not from this test, or with no page code.
        </li>
      )}
      {problems === 0 && c.missing.length === 0 && <li className="text-green-800 dark:text-green-400">Every page is here.</li>}
    </ul>
  );
}

function PhotoRow({ photo, src, onRemove, busy }: { photo: ChecklistPhoto; src: string; onRemove: () => void; busy: boolean }) {
  const tone = photo.status === "page" ? "" : photo.status === "duplicate" ? "text-amber-800 dark:text-amber-300" : "text-red-700 dark:text-red-400";
  return (
    <li className="flex items-center gap-3 rounded-lg border border-black/10 p-2 dark:border-white/15">
      {photo.type === "jpg" || photo.type === "png" ? (
        // eslint-disable-next-line @next/next/no-img-element -- a local upload served by our own route; no optimisation wanted
        <img src={src} alt="" loading="lazy" className="h-16 w-12 shrink-0 rounded object-cover" />
      ) : (
        <span className="flex h-16 w-12 shrink-0 items-center justify-center rounded bg-black/5 text-xs uppercase dark:bg-white/10">{photo.type}</span>
      )}
      <div className="min-w-0 flex-1">
        <p className={`font-medium ${tone}`}>{photo.note}</p>
        {photo.minutes_late !== null && photo.minutes_late > 0 && <p className="text-sm opacity-75">Uploaded {photo.minutes_late} min after time was up</p>}
      </div>
      <button type="button" onClick={onRemove} disabled={busy} className="shrink-0 rounded border border-black/20 px-3 py-2 text-sm disabled:opacity-50 dark:border-white/25">
        Remove
      </button>
    </li>
  );
}

/** Phone-first: take or choose photos, the free page checklist after each upload, then the paid read and grade buttons. */
export function SubmitPages({ course, n, checklist: initial, read, stale, graded, graded_current, job: initialJob, cap, direct = false }: Props) {
  const router = useRouter();
  const [checklist, setChecklist] = useState(initial);
  const [job, setJob, running] = useJob(course, initialJob);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const camera = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const api = `/api/c/${encodeURIComponent(course)}/m/${n}`;
  const base = `/c/${encodeURIComponent(course)}/m/${n}`;
  const capUsd = "usd" in cap ? cap.usd : null;
  const capText = capUsd === null ? "" : ` (spend cap ${money(capUsd)})`;
  const photos = checklist.photos.filter((p) => p.type !== "pdf");
  const paidBlocked = busy !== null || running || capUsd === null;

  async function uploadAll(e: ChangeEvent<HTMLInputElement>) {
    const chosen = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (chosen.length === 0) return;
    setProblem(null);
    const failed: string[] = [];
    for (const [i, file] of chosen.entries()) {
      setBusy(chosen.length === 1 ? "Uploading…" : `Uploading ${i + 1} of ${chosen.length}…`);
      try {
        let res: { ok: boolean; status: number };
        let body: { checklist?: Checklist; error?: string };
        if (direct) {
          const sent = await directUpload(`${api}/uploads`, file, { name: file.name, size: file.size, type: file.type });
          res = sent;
          body = sent.body as typeof body;
        } else {
          const form = new FormData();
          form.append("file", file);
          const answer = await fetch(`${api}/uploads`, { method: "POST", headers: { "x-study-upload": "1" }, body: form });
          res = answer;
          body = (await answer.json().catch(() => ({}))) as typeof body;
        }
        if (body.checklist) setChecklist(body.checklist);
        if (!res.ok) failed.push(`${file.name || "photo"}: ${body.error ?? `error ${res.status}`}`);
      } catch {
        failed.push(`${file.name || "photo"}: the app did not answer. Check that it is still running on the computer.`);
      }
    }
    setBusy(null);
    if (failed.length > 0) setProblem(failed.join("\n"));
    // The photos changed: the server says again whether the readings still match them.
    router.refresh();
  }

  async function remove(file: string) {
    setBusy("Removing…");
    setProblem(null);
    try {
      const res = await fetch(`${api}/uploads/remove`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file }) });
      const body = (await res.json().catch(() => ({}))) as { checklist?: Checklist; error?: string };
      if (body.checklist) setChecklist(body.checklist);
      if (!res.ok) setProblem(body.error ?? `Could not remove it (error ${res.status}).`);
      router.refresh();
    } catch {
      setProblem("The app did not answer. Check that it is still running on the computer.");
    } finally {
      setBusy(null);
    }
  }

  async function start(step: "read" | "grade") {
    setBusy("Starting…");
    setProblem(null);
    try {
      const res = await fetch(`${api}/${step}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!res.ok || !body.id) setProblem(body.error ?? `The step could not start (error ${res.status}).`);
      else setJob(startedJob(body.id, step, capUsd));
    } catch {
      setProblem("The app did not answer. Check that it is still running on the computer.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mt-6 flex flex-col gap-6">
      <section aria-label="Add photos" className="flex flex-col gap-3">
        <input ref={camera} type="file" accept="image/*" capture="environment" multiple className="hidden" onChange={(e) => void uploadAll(e)} />
        <input ref={files} type="file" accept="image/jpeg,image/png,image/heic,image/heif" multiple className="hidden" onChange={(e) => void uploadAll(e)} />
        <button type="button" className={button} disabled={busy !== null} onClick={() => camera.current?.click()}>
          Take photo
        </button>
        <button type="button" className={secondary} disabled={busy !== null} onClick={() => files.current?.click()}>
          Choose files
        </button>
        <p className="text-sm opacity-75">One photo per page, flat and in good light, with the page code in the corner in the picture. Uploading and checking is free.</p>
        {busy && <p aria-live="polite">{busy}</p>}
      </section>

      {problem && (
        <p role="alert" className="whitespace-pre-line rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {problem}
        </p>
      )}

      <section aria-label="Page checklist" className="rounded-lg border border-black/10 p-4 dark:border-white/15">
        <h2 className="text-lg font-semibold">Page checklist</h2>
        <div className="mt-2">
          <Summary c={checklist} />
        </div>
        {checklist.photos.length > 0 && (
          <ul className="mt-3 flex flex-col gap-2">
            {checklist.photos.map((p) => (
              <PhotoRow key={p.file} photo={p} src={`${api}/files/upload-${p.file}`} busy={busy !== null} onRemove={() => void remove(p.file)} />
            ))}
          </ul>
        )}
      </section>

      {"error" in cap && (
        <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          The paid buttons are off until the spend cap is fixed: {cap.error}
        </p>
      )}

      {graded && (
        <Link href={`${base}/report`} className={graded_current ? button : secondary}>
          See the report
        </Link>
      )}

      {read && stale && (
        <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900">
          Your photos changed since they were read — read again before checking or grading.
        </p>
      )}

      {read && !stale && !graded_current && !running && job?.kind !== "grade" ? (
        read.unsure > 0 ? (
          <div className="flex flex-col gap-2">
            <Link href={`${base}/review`} className={button}>
              Check {read.unsure} unsure reading{read.unsure === 1 ? "" : "s"}
            </Link>
            <p className="text-sm opacity-75">The reader was not sure of some answers. Check them against your paper before grading.</p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <button type="button" className={button} disabled={paidBlocked} onClick={() => void start("grade")}>
              {graded ? "Grade again" : "Grade"} — uses the model{capText}
            </button>
            <p className="text-sm opacity-75">Every answer was read clearly. Grading costs money; it stops at the spend cap.</p>
          </div>
        )
      ) : null}

      <div className="flex flex-col gap-2">
        <button type="button" className={read && !stale ? secondary : button} disabled={paidBlocked || photos.length === 0} onClick={() => void start("read")}>
          {read ? "Read my answers again" : "Read my answers"} — uses the model{capText}
        </button>
        <p className="text-sm opacity-75">
          Reads your handwriting from the photos. This costs money; it stops at the spend cap.
          {checklist.missing.length > 0 && photos.length > 0 && ` Page ${list(checklist.missing)} is still missing.`}
        </p>
      </div>

      {job && <JobPanel job={job} course={course} onChange={setJob} />}
    </div>
  );
}
