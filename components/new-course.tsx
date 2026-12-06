"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";

/** "New course": a name, then the course page, where its files are added. Free. */
export function NewCourse({ local }: { local: boolean }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch("/api/courses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
      const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!res.ok || !body.id) {
        setProblem(body.error ?? `The course could not be made (error ${res.status}).`);
        return;
      }
      router.push(`/c/${encodeURIComponent(body.id)}`);
    } catch {
      setProblem("The app did not answer. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={create} aria-label="New course" className="mt-6 flex flex-col gap-2 rounded-lg border border-black/10 p-4 dark:border-white/15">
      <label htmlFor="new-course-name" className="font-medium">
        New course
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          id="new-course-name"
          type="text"
          required
          maxLength={80}
          placeholder="e.g. Intro Physics"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="min-w-0 flex-1 rounded border border-black/20 bg-transparent px-3 py-2 text-base dark:border-white/25"
        />
        <button
          type="submit"
          disabled={busy || name.trim() === ""}
          className="rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-gray-400"
        >
          Create
        </button>
      </div>
      <p className="text-sm opacity-75">
        Then add its past exams and lecture files.{local && " The course is a new folder in your courses folder, named from what you type (lower case letters, digits, - and _)."}
      </p>
      {problem && (
        <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {problem}
        </p>
      )}
    </form>
  );
}
