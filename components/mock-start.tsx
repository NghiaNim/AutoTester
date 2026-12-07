"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";

const FACTORS = [
  { value: 1, label: "Normal time" },
  { value: 1.25, label: "Extra time × 1.25" },
  { value: 1.5, label: "Extra time × 1.5" },
  { value: 2, label: "Extra time × 2" },
];

/** Start (free): asks only for the extra-time factor, starts the clock on the server, then opens the sit screen. */
export function MockStart({ course, n, minutes }: { course: string; n: number; minutes: number }) {
  const router = useRouter();
  const [factor, setFactor] = useState(1);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const sit = `/c/${encodeURIComponent(course)}/m/${n}/sit`;

  async function start(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setStarting(true);
    setProblem(null);
    try {
      const res = await fetch(`/api/c/${encodeURIComponent(course)}/m/${n}/start`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ factor }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setProblem(body.error ?? `The mock could not start (error ${res.status}).`);
        setStarting(false);
        return;
      }
      router.push(sit);
    } catch {
      setProblem("The app did not answer. Check that it is still running on the computer.");
      setStarting(false);
    }
  }

  return (
    <form onSubmit={start} className="flex flex-col gap-3 rounded-lg border border-black/10 p-4 dark:border-white/15">
      <label className="flex flex-col gap-1 text-sm">
        Time
        <select
          value={factor}
          onChange={(e) => setFactor(Number(e.target.value))}
          className="w-60 rounded border border-black/20 bg-transparent px-3 py-2 text-base dark:border-white/25"
        >
          {FACTORS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label} ({Math.round(minutes * f.value)} min)
            </option>
          ))}
        </select>
      </label>
      <button
        type="submit"
        disabled={starting}
        className="w-full rounded-lg bg-blue-700 px-4 py-3 text-left text-base font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-gray-400 sm:w-auto"
      >
        Start — the clock starts now and cannot be paused
      </button>
      <p className="text-sm opacity-75">Free. Print the exam first. Once started, reloading or opening the timer on another device shows the same time.</p>
      {problem && (
        <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {problem}
        </p>
      )}
    </form>
  );
}
