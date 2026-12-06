import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { CourseActions } from "@/components/course-actions";
import { CourseFiles } from "@/components/course-files";
import { CourseManage } from "@/components/course-manage";
import type { CourseFilesView } from "@/lib/app/course-files";
import { courseIdFromPageParam, styleSummary } from "@/lib/app/course-page";
import type { CoursePage } from "@/lib/app/course-page";
import type { MockStatus, MockSummary } from "@/lib/app/courses";
import { pageStore } from "@/lib/app/store";

// The course is looked up before the page renders, so an unknown or escaping id shows the not-found screen. In production
// builds the status is still 200 (streamed shell under cacheComponents; see DECISIONS.md); the API routes return real 404s.
export const instant = false;

export default async function CourseScreen({ params }: { params: Promise<{ course: string }> }) {
  const { course } = await params;
  await connection();
  const store = pageStore();
  const id = courseIdFromPageParam(course);
  const page = await store.coursePage(id);
  if (!page) notFound();
  const files = await store.courseFiles(id);
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-12">
      <Link href="/" className="text-sm text-blue-700 hover:underline dark:text-blue-400">
        ← All courses
      </Link>
      <Course page={page} files={files} direct={store.mode === "hosted"} />
      <CourseManage course={page.id} name={page.name ?? page.id} local={store.mode === "local"} />
    </main>
  );
}

const card = "mt-8 rounded-lg border border-black/10 p-4 dark:border-white/15";

const STATUS: Record<MockStatus, string> = {
  ready: "Ready to sit",
  sitting: "Being sat now",
  time_up: "Time's up — pages not uploaded yet",
  submitted: "Pages uploaded",
  read: "Answers read",
  graded: "Graded",
  error: "Problem",
};

function MockRow({ course, mock }: { course: string; mock: MockSummary }) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-2 border-t border-black/10 py-3 first:border-t-0 dark:border-white/15">
      <Link href={`/c/${encodeURIComponent(course)}/m/${mock.n}`} className="font-medium text-blue-700 hover:underline dark:text-blue-400">
        Mock {mock.n}
      </Link>
      <span className="text-sm opacity-80">
        {mock.status === "error" ? (
          <span className="text-red-700 dark:text-red-400">
            {STATUS.error}: {mock.message}
          </span>
        ) : (
          <>
            {STATUS[mock.status]} · {mock.minutes} min · {mock.total_points} points
            {mock.result && (
              <span className="font-medium">
                {" "}
                · {mock.result.total} / {mock.result.max}
                {mock.result.max > 0 && ` (${Math.round((100 * mock.result.total) / mock.result.max)}%)`}
              </span>
            )}
          </>
        )}
      </span>
    </li>
  );
}

function TestShape({ page }: { page: CoursePage & { overview: NonNullable<CoursePage["overview"]> } }) {
  const s = styleSummary(page.overview.style);
  return (
    <section className={card} aria-label="The test">
      <h2 className="text-lg font-semibold">The test</h2>
      <p className="mt-1 text-sm opacity-80">
        {s.minutes} minutes · {s.total_points} points · {s.paper}
      </p>
      <h3 className="mt-4 font-medium">Sections</h3>
      <ol className="mt-2 flex flex-col gap-2">
        {s.sections.map((section, i) => (
          <li key={i} className="text-sm">
            <span className="font-medium">{section.title}</span> — {section.points} points
            <span className="block opacity-80">
              {section.runs.map((r) => `${r.count} ${r.label} (${r.points} points)`).join(", ")}
            </span>
          </li>
        ))}
      </ol>
      <h3 className="mt-4 font-medium">Question types</h3>
      <table className="mt-2 w-full text-left text-sm">
        <thead className="opacity-70">
          <tr>
            <th className="py-1 font-normal">Type</th>
            <th className="py-1 font-normal">Questions</th>
            <th className="py-1 font-normal">Points</th>
          </tr>
        </thead>
        <tbody>
          {s.question_types.map((t) => (
            <tr key={t.label} className="border-t border-black/10 dark:border-white/15">
              <td className="py-1">{t.label}</td>
              <td className="py-1">{t.count}</td>
              <td className="py-1">{t.points}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Course({ page, files, direct }: { page: CoursePage; files: CourseFilesView | null; direct: boolean }) {
  const overview = page.overview;
  const halfRead = overview !== null && page.actions.includes("prep");
  // Weights only say something when topics differ.
  const weightsDiffer = new Set(overview?.topics.map((t) => t.weight) ?? []).size > 1;

  return (
    <>
      <h1 className="mt-4 text-2xl font-semibold tracking-tight break-words sm:text-3xl">{page.name ?? page.id}</h1>
      {overview && <p className="mt-1 opacity-75">{overview.style.name}</p>}
      {!overview && (
        <p className="mt-4 leading-7">
          This course has not been read yet. Reading it learns the shape of your past tests (sections, question types, points, time) and the topics in
          your lecture files. After that you can make mock tests.
        </p>
      )}
      {halfRead && (
        <p className="mt-4 leading-7">
          Reading this course stopped before it finished. Press “Read my course” to finish; the parts already made are kept and not paid for again.
        </p>
      )}

      {files && !overview && <CourseFiles course={page.id} view={files} direct={direct} />}

      <CourseActions course={page.id} actions={page.actions} cap={page.cap} job={page.job} />

      {overview && (
        <>
          <section className={card} aria-label="Mocks">
            <h2 className="text-lg font-semibold">Mocks</h2>
            {overview.mocks.length === 0 && !page.being_made ? (
              <p className="mt-2 text-sm opacity-75">No mocks yet. Make the first one above.</p>
            ) : (
              <ul className="mt-2">
                {overview.mocks.map((m) => (
                  <MockRow key={m.n} course={page.id} mock={m} />
                ))}
                {page.being_made && (
                  <li className="border-t border-black/10 py-3 text-sm opacity-80 first:border-t-0 dark:border-white/15">
                    The next mock is being made — see the progress above.
                  </li>
                )}
              </ul>
            )}
          </section>

          <TestShape page={{ ...page, overview }} />

          {files && <CourseFiles course={page.id} view={files} direct={direct} />}

          <section className={card} aria-label="Topics">
            <h2 className="text-lg font-semibold">Topics</h2>
            <ul className="mt-2 flex flex-col gap-1 text-sm">
              {overview.topics.map((t) => (
                <li key={t.id}>
                  {t.title}
                  {weightsDiffer && t.weight !== undefined && <span className="opacity-60"> (weight {t.weight})</span>}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </>
  );
}
