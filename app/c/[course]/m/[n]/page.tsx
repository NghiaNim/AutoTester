import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { MockStart } from "@/components/mock-start";
import { courseIdFromPageParam } from "@/lib/app/course-page";
import type { MockStatus } from "@/lib/app/courses";
import { pageStore } from "@/lib/app/store";

// An unknown course or mock shows the not-found screen (HTTP 200 in production builds; see DECISIONS.md and the course screen).
export const instant = false;

const STATUS: Record<MockStatus, string> = {
  ready: "Ready to sit",
  sitting: "Being sat now",
  time_up: "Time's up — pages not uploaded yet",
  submitted: "Pages uploaded",
  read: "Answers read",
  graded: "Graded",
  error: "Problem",
};

const card = "mt-6 rounded-lg border border-black/10 p-4 dark:border-white/15";
const link = "text-blue-700 hover:underline dark:text-blue-400";

export default async function MockScreen({ params }: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await params;
  await connection();
  const id = courseIdFromPageParam(course);
  const page = await pageStore().mockPage(id, n);
  if (!page) notFound();
  const { summary, attempt } = page;
  const base = `/c/${encodeURIComponent(id)}/m/${page.n}`;
  const files = `/api/c/${encodeURIComponent(id)}/m/${page.n}/files`;

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-12">
      <Link href={`/c/${encodeURIComponent(id)}`} className={`text-sm ${link}`}>
        ← {page.course_name ?? id}
      </Link>
      <h1 className="mt-4 text-2xl font-semibold tracking-tight sm:text-3xl">Mock {page.n}</h1>
      {page.title && <p className="mt-1 opacity-75">{page.title}</p>}
      <p className="mt-2 text-sm">
        {summary.status === "error" ? (
          <span className="text-red-700 dark:text-red-400">
            {STATUS.error}: {summary.message}
          </span>
        ) : (
          <>
            {STATUS[summary.status]} · {summary.minutes} min · {summary.total_points} points
          </>
        )}
      </p>

      {summary.result && (
        <section className={card} aria-label="Result">
          <h2 className="text-lg font-semibold">Result</h2>
          <p className="mt-1 text-xl">
            {summary.result.total} / {summary.result.max}
            {summary.result.max > 0 && ` (${Math.round((100 * summary.result.total) / summary.result.max)}%)`}
          </p>
          <ul className="mt-2 flex flex-col gap-1">
            <li>
              <Link className={link} href={`${base}/report`}>
                Report screen
              </Link>
            </li>
            {page.report && (
              <li>
                <a className={link} href={`${files}/report.html`} target="_blank" rel="noreferrer">
                  Report, question by question
                </a>
              </li>
            )}
            {page.key && (
              <li>
                <a className={link} href={`${files}/key.pdf`} target="_blank" rel="noreferrer">
                  Answer key (PDF)
                </a>
              </li>
            )}
          </ul>
        </section>
      )}

      <section className={card} aria-label="Papers">
        <h2 className="text-lg font-semibold">Papers</h2>
        <ul className="mt-2 flex flex-col gap-1">
          <li>
            <a className={link} href={`${files}/exam.pdf`} target="_blank" rel="noreferrer">
              Download exam PDF
            </a>
          </li>
          {page.score_sheet && (
            <li>
              <a className={link} href={`${files}/score-sheet.pdf`} target="_blank" rel="noreferrer">
                Score sheet (free)
              </a>
            </li>
          )}
        </ul>
      </section>

      <section className={card} aria-label="Sit the mock">
        <h2 className="text-lg font-semibold">Sit the mock</h2>
        {attempt ? (
          <div className="mt-2 flex flex-col gap-2">
            <p className="text-sm opacity-80">
              Started {new Date(attempt.started_at).toLocaleString()} · {Math.round(attempt.minutes * attempt.extra_time_factor)} min
              {attempt.time_up_at ? " · time is up" : ""}
            </p>
            <Link href={`${base}/sit`} className="w-fit rounded-lg bg-blue-700 px-4 py-3 font-semibold text-white hover:bg-blue-800">
              {attempt.time_up_at ? "Open the timer" : "Continue sitting"}
            </Link>
            <Link href={`${base}/submit`} className={link}>
              Submit pages
            </Link>
          </div>
        ) : summary.status === "error" ? (
          <p className="mt-2 text-sm">Fix the problem above before starting.</p>
        ) : (
          <div className="mt-2 flex flex-col gap-2">
            <MockStart course={id} n={page.n} minutes={summary.minutes} />
            <Link href={`${base}/submit`} className={`text-sm ${link}`}>
              Sat it without the timer? Submit pages
            </Link>
          </div>
        )}
      </section>
    </main>
  );
}
