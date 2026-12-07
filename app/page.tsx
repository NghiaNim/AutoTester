import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { NewCourse } from "@/components/new-course";
import { studyRoot } from "@/lib/app/courses";
import type { CourseSummary } from "@/lib/app/courses";
import { pageStore } from "@/lib/app/store";

export default function CoursesScreen() {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-12">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Your courses</h1>
      <Suspense fallback={<p className="mt-6 opacity-70">Reading your course folders…</p>}>
        <Courses />
      </Suspense>
    </main>
  );
}

function percent(total: number, max: number): string {
  return max > 0 ? ` (${Math.round((100 * total) / max)}%)` : "";
}

function CourseRow({ course }: { course: CourseSummary }) {
  const last = course.last_result;
  return (
    <li>
      <Link
        href={`/c/${encodeURIComponent(course.id)}`}
        className="block rounded-lg border border-black/10 p-4 hover:bg-black/5 dark:border-white/15 dark:hover:bg-white/5"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-lg font-medium">{course.name ?? course.id}</span>
          <span className={`text-sm ${course.prepared ? "text-green-700 dark:text-green-400" : "opacity-70"}`}>
            {course.prepared ? "Ready" : "Not read yet"}
          </span>
        </div>
        <p className="mt-1 text-sm opacity-75">
          {course.mocks === 0 ? "No mocks yet" : `${course.mocks} mock${course.mocks === 1 ? "" : "s"}`}
          {last && ` · Last result: mock ${last.mock}, ${last.total} / ${last.max}${percent(last.total, last.max)}`}
        </p>
      </Link>
    </li>
  );
}

async function Courses() {
  await connection();
  const store = pageStore();
  const courses = await store.listCourses();
  if (courses === null) {
    return (
      <p className="mt-6 leading-7">
        <Link href="/login" className="text-blue-700 hover:underline dark:text-blue-400">
          Sign in
        </Link>{" "}
        to see your courses.
      </p>
    );
  }
  const account =
    store.mode === "hosted" ? (
      <p className="mt-2 text-sm">
        <Link href="/account" className="text-blue-700 hover:underline dark:text-blue-400">
          Account and spend
        </Link>
      </p>
    ) : null;
  const create = <NewCourse local={store.mode === "local"} />;
  // The learn screen keeps its files on this computer, so it exists only in local mode (see DECISIONS.md, 2026-12-06).
  const learn =
    store.mode === "local" ? (
      <p className="mt-2 text-sm">
        <Link href="/learn" className="text-blue-700 hover:underline dark:text-blue-400">
          Learn from your slides: browse them by topic and quiz yourself
        </Link>
      </p>
    ) : null;
  if (courses.length === 0 && store.mode === "hosted") {
    return (
      <>
        {account}
        <p className="mt-6 leading-7">No courses yet. Make one: give it a name, then add your past exams and lecture files.</p>
        {create}
      </>
    );
  }
  const root = studyRoot(process.env, process.cwd());
  if (courses.length === 0) {
    return (
      <div className="mt-6 flex flex-col gap-3 rounded-lg border border-black/10 p-4 leading-7 dark:border-white/15">
        <p className="font-medium">No courses yet.</p>
        <p>Make one below, or put course folders there yourself.</p>
        <p>
          The app looks for courses in <code className="break-all rounded bg-black/5 px-1 dark:bg-white/10">{root}</code>. Each folder in
          there is one course: put a course&apos;s past exams and lecture files (PDF, Word, PowerPoint or photos) in its own folder.
        </p>
        <p>
          To use another folder, set <code className="rounded bg-black/5 px-1 dark:bg-white/10">STUDY_ROOT</code> in{" "}
          <code className="rounded bg-black/5 px-1 dark:bg-white/10">.env.local</code> to that folder and restart the app.
        </p>
        {create}
        {learn}
      </div>
    );
  }
  return (
    <>
      {account}
      {learn}
      <ul className="mt-6 flex flex-col gap-3">
        {courses.map((course) => (
          <CourseRow key={course.id} course={course} />
        ))}
      </ul>
      {create}
    </>
  );
}
