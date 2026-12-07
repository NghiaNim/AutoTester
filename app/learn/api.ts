import type { Outline, OutlineSlide } from "@/lib/learn/outline";
import type { QuizView, ResultView } from "@/lib/learn/quiz";
import type { Library, Material, QuizMeta } from "@/lib/learn/store";

export type LibraryState = Library & { outline: Outline | null };
export type QuizState = { meta: QuizMeta; quiz: QuizView | null; result: ResultView | null };
export type SlideState = { slide: OutlineSlide; material: Material | null; topic: { id: string; name: string; unit: string } | null; text_html: string };
export type { Outline, OutlineSlide, QuizView, ResultView, Material, QuizMeta };

/** Fetches JSON from the learn API; a failed request throws with the server's own error message. */
export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
  return body as T;
}

export const postJson = <T,>(url: string, data: unknown) => api<T>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
