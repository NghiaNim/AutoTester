import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ReviewForm } from "@/components/review-form";
import { courseIdFromPageParam } from "@/lib/app/course-page";
import { studyRoot } from "@/lib/app/courses";
import { reviewPage } from "@/lib/app/submit";
import { readSpendCap } from "@/lib/study/args";

export const instant = false;

/** The readings the reader was unsure of, each with the answer area cut from the photo, to confirm before grading. */
export default async function ReviewScreen({ params }: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await params;
  await connection();
  const id = courseIdFromPageParam(course);
  const page = await reviewPage(studyRoot(process.env, process.cwd()), id, n);
  if (!page) notFound();
  const cap = readSpendCap(process.cwd());
  const base = `/c/${encodeURIComponent(id)}/m/${page.n}`;
  return (
    <main className="mx-auto w-full max-w-xl px-4 py-6">
      <Link href={`${base}/submit`} className="text-sm text-blue-700 hover:underline dark:text-blue-400">
        ← Submit pages
      </Link>
      <h1 className="mt-3 text-2xl font-semibold">Check your answers</h1>
      {page.title && <p className="mt-1 opacity-75">{page.title}</p>}
      <ReviewForm course={id} n={page.n} items={page.items} stale={page.stale} graded={page.graded} job={page.job} cap={cap.error === null ? { usd: cap.data } : { error: cap.error }} />
    </main>
  );
}
