"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";
import { directUpload } from "@/components/direct-upload";
import type { CourseFilesView, FileKind } from "@/lib/app/course-files";

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
const KIND: Record<CourseFilesView["files"][number]["kind"], string> = { exam: "Past exam", lecture: "Lecture material", unused: "Not used" };
const ACCEPT = ".pdf,.docx,.pptx,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg";

/** The course's past exams and lecture files: listed always; added and removed until the course has been read. Free. */
/** `direct` (hosted): files go straight to Storage (sign, PUT, finish) instead of through the app's server. */
export function CourseFiles({ course, view, direct = false }: { course: string; view: CourseFilesView; direct?: boolean }) {
  const router = useRouter();
  const [kind, setKind] = useState<FileKind>("exam");
  const [picked, setPicked] = useState<File[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const api = `/api/c/${encodeURIComponent(course)}/files`;

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const errors: string[] = [];
    for (const file of picked) {
      if (file.size > view.limits.file_bytes) {
        errors.push(`${file.name}: over ${mb(view.limits.file_bytes)}.`);
        continue;
      }
      setBusy(`Adding ${file.name}…`);
      try {
        if (direct) {
          const sent = await directUpload(api, file, { name: file.name, size: file.size, kind });
          if (!sent.ok) errors.push(`${file.name}: ${typeof sent.body.error === "string" ? sent.body.error : `not added (error ${sent.status}).`}`);
          continue;
        }
        const body = new FormData();
        body.append("kind", kind);
        body.append("file", file, file.name);
        const res = await fetch(api, { method: "POST", headers: { "x-study-upload": "1" }, body });
        if (!res.ok) {
          const answer = (await res.json().catch(() => ({}))) as { error?: string };
          errors.push(`${file.name}: ${answer.error ?? `not added (error ${res.status}).`}`);
        }
      } catch {
        errors.push(`${file.name}: the app did not answer.`);
      }
    }
    setBusy(null);
    setProblems(errors);
    setPicked([]);
    form.reset();
    router.refresh();
  }

  async function remove(name: string) {
    setBusy(`Removing ${name}…`);
    setProblems([]);
    try {
      const res = await fetch(`${api}/remove`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
      if (!res.ok) {
        const answer = (await res.json().catch(() => ({}))) as { error?: string };
        setProblems([answer.error ?? `${name} could not be removed (error ${res.status}).`]);
      }
    } catch {
      setProblems(["The app did not answer. Try again."]);
    } finally {
      setBusy(null);
      router.refresh();
    }
  }

  const exams = view.files.filter((f) => f.kind === "exam").length;
  const lectures = view.files.filter((f) => f.kind === "lecture").length;

  return (
    <section aria-label="Course files" className="mt-8 rounded-lg border border-black/10 p-4 dark:border-white/15">
      <h2 className="text-lg font-semibold">Files</h2>
      {view.files.length === 0 ? (
        <p className="mt-2 text-sm opacity-75">No files yet.</p>
      ) : (
        <ul className="mt-2">
          {view.files.map((f) => (
            <li key={f.name} className="flex flex-wrap items-center justify-between gap-2 border-t border-black/10 py-2 text-sm first:border-t-0 dark:border-white/15">
              <span className="min-w-0 break-all">
                {f.name}
                <span className="opacity-70">
                  {" "}
                  · {KIND[f.kind]} · {mb(f.size)}
                </span>
              </span>
              {view.editable && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void remove(f.name)}
                  className="rounded border border-black/20 px-2 py-1 hover:bg-black/5 disabled:opacity-50 dark:border-white/25 dark:hover:bg-white/10"
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-sm opacity-75">
        {exams} past exam{exams === 1 ? "" : "s"}, {lectures} lecture file{lectures === 1 ? "" : "s"} · {mb(view.total_bytes)} of {mb(view.limits.course_bytes)}
      </p>

      {view.editable ? (
        <form onSubmit={add} className="mt-4 flex flex-col gap-3 border-t border-black/10 pt-4 dark:border-white/15">
          <fieldset className="flex flex-wrap gap-4 text-sm">
            <legend className="mb-1 font-medium">These files are</legend>
            <label className="flex items-center gap-2">
              <input type="radio" name="kind" value="exam" checked={kind === "exam"} onChange={() => setKind("exam")} />
              Past exams
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="kind" value="lecture" checked={kind === "lecture"} onChange={() => setKind("lecture")} />
              Lecture material
            </label>
          </fieldset>
          <input
            type="file"
            multiple
            accept={ACCEPT}
            onChange={(e) => setPicked([...(e.target.files ?? [])])}
            className="text-sm file:mr-3 file:rounded file:border file:border-black/20 file:bg-transparent file:px-3 file:py-1.5 dark:file:border-white/25"
          />
          <button
            type="submit"
            disabled={busy !== null || picked.length === 0}
            className="w-full rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-gray-400 sm:w-auto sm:self-start"
          >
            Add {picked.length > 1 ? `${picked.length} files` : "file"}
          </button>
          <p className="text-sm leading-6 opacity-75">
            PDF, Word (.docx), PowerPoint (.pptx), PNG or JPEG; up to {mb(view.limits.file_bytes)} each. The app renames each file so the course
            reader knows what it is: past exams start with “exam-”, lecture files with “lecture-”. (The reader takes a file whose name has exam,
            midterm, final, quiz, test or practice as a past exam.) Give each past exam as one file; a scanned exam of several photos should be
            combined into one PDF first. You need at least one past exam and one lecture file. Web links can&apos;t be added yet: the course reader
            reads files only, so save a web page as PDF and add that.
          </p>
        </form>
      ) : (
        view.locked && <p className="mt-2 text-sm opacity-75">{view.locked}</p>
      )}

      {busy && <p className="mt-2 text-sm opacity-75">{busy}</p>}
      {problems.length > 0 && (
        <ul role="alert" className="mt-3 flex flex-col gap-1 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {problems.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
