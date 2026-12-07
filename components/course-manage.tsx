"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";

const CONFIRM = "delete";

/** Rename the course, and delete it after a confirm step (typing "delete"). Free. */
export function CourseManage({ course, name, local }: { course: string; name: string; local: boolean }) {
  const router = useRouter();
  const [newName, setNewName] = useState(name);
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const api = `/api/c/${encodeURIComponent(course)}`;

  async function call(step: "rename" | "delete", body: object): Promise<{ id?: string; deleted?: boolean } | null> {
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch(`${api}/${step}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const answer = (await res.json().catch(() => ({}))) as { id?: string; deleted?: boolean; error?: string };
      if (!res.ok) {
        setProblem(answer.error ?? `That did not work (error ${res.status}).`);
        return null;
      }
      return answer;
    } catch {
      setProblem("The app did not answer. Try again.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function rename(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const answer = await call("rename", { name: newName });
    if (!answer?.id) return;
    if (answer.id !== course) router.replace(`/c/${encodeURIComponent(answer.id)}`);
    else router.refresh();
  }

  async function remove(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const answer = await call("delete", { confirm: typed });
    if (answer?.deleted) router.push("/");
  }

  const small = "rounded border border-black/20 px-3 py-1.5 text-sm hover:bg-black/5 disabled:opacity-50 dark:border-white/25 dark:hover:bg-white/10";
  return (
    <section aria-label="Manage course" className="mt-8 flex flex-col gap-4 rounded-lg border border-black/10 p-4 dark:border-white/15">
      <h2 className="text-lg font-semibold">Course</h2>
      <form onSubmit={rename} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
          Name
          <input
            type="text"
            required
            maxLength={80}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            className="rounded border border-black/20 bg-transparent px-3 py-2 text-base dark:border-white/25"
          />
        </label>
        <button type="submit" className={small} disabled={busy || newName.trim() === "" || newName === name}>
          Rename
        </button>
      </form>
      {local && <p className="text-sm opacity-75">Renaming renames the course folder (lower case letters, digits, - and _).</p>}

      {!confirming ? (
        <button type="button" className={`${small} self-start border-red-300 text-red-800 dark:border-red-800 dark:text-red-300`} onClick={() => setConfirming(true)}>
          Delete this course…
        </button>
      ) : (
        <form onSubmit={remove} className="flex flex-col gap-2 rounded-lg border border-red-300 p-3 dark:border-red-800">
          <p className="text-sm leading-6">
            {local
              ? "The course folder moves to the .trash folder inside your courses folder; nothing is erased from the computer."
              : "This deletes the course, its files, mocks and results for good."}{" "}
            Type <span className="font-mono font-semibold">{CONFIRM}</span> to confirm.
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              aria-label="Type delete to confirm"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              className="w-40 rounded border border-black/20 bg-transparent px-3 py-1.5 text-base dark:border-white/25"
            />
            <button type="submit" disabled={busy || typed.trim().toLowerCase() !== CONFIRM} className="rounded bg-red-700 px-3 py-1.5 text-sm font-semibold text-white disabled:bg-gray-400">
              Delete course
            </button>
            <button type="button" className={small} onClick={() => (setConfirming(false), setTyped(""))}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {problem && (
        <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {problem}
        </p>
      )}
    </section>
  );
}
