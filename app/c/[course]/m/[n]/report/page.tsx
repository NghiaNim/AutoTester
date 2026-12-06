import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { courseIdFromPageParam } from "@/lib/app/course-page";
import { studyRoot } from "@/lib/app/courses";
import { reportPage } from "@/lib/app/submit";
import { formatPoints } from "@/lib/schemas";

export const instant = false;

const link = "text-blue-700 underline dark:text-blue-400";

/** The graded mock: total, the report question by question, and the answer key (only once graded). */
export default async function ReportScreen({ params }: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await params;
  await connection();
  const id = courseIdFromPageParam(course);
  const page = await reportPage(studyRoot(process.env, process.cwd()), id, n);
  if (!page) notFound();
  const base = `/c/${encodeURIComponent(id)}/m/${page.n}`;
  const files = `/api/c/${encodeURIComponent(id)}/m/${page.n}/files`;
  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-6">
      <Link href={base} className="text-sm text-blue-700 hover:underline dark:text-blue-400">
        ← Mock {page.n}
      </Link>
      <h1 className="mt-3 text-2xl font-semibold">Report</h1>
      {page.title && <p className="mt-1 opacity-75">{page.title}</p>}
      {!page.graded || page.total === null || page.max === null ? (
        <p className="mt-4">
          This mock has not been graded yet. <Link className={link} href={`${base}/submit`}>Submit your pages</Link> first.
        </p>
      ) : (
        <>
          <p className="mt-4 text-3xl font-semibold">
            {formatPoints(page.total)} / {formatPoints(page.max)}
            {page.max > 0 && <span className="ml-2 text-xl opacity-75">({Math.round((100 * page.total) / page.max)}%)</span>}
          </p>
          <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-1">
            {page.key && (
              <li>
                <a className={link} href={`${files}/key.pdf`} target="_blank" rel="noreferrer">
                  Answer key (PDF)
                </a>
              </li>
            )}
            {page.report && (
              <li>
                <a className={link} href={`${files}/report.html`} target="_blank" rel="noreferrer">
                  Open the report on its own
                </a>
              </li>
            )}
          </ul>
          {page.report ? (
            <iframe title="Report, question by question" src={`${files}/report.html`} sandbox="" className="mt-4 h-[80vh] w-full rounded-lg border border-black/10 bg-white dark:border-white/15" />
          ) : (
            <p className="mt-4">The report file is missing. Grade again to make it.</p>
          )}
        </>
      )}
    </main>
  );
}
