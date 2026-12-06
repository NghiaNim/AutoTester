import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { SitTimer } from "@/components/sit-timer";
import { courseIdFromPageParam } from "@/lib/app/course-page";
import { studyRoot } from "@/lib/app/courses";
import { mockPage } from "@/lib/app/mock";

// Unknown course or mock: the not-found screen (HTTP 200 in production builds; see DECISIONS.md).
export const instant = false;

/** The sit screen: the remaining time, large, from the attempt saved on the server. */
export default async function SitScreen({ params }: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await params;
  await connection();
  const id = courseIdFromPageParam(course);
  const page = await mockPage(studyRoot(process.env, process.cwd()), id, n);
  if (!page) notFound();
  const back = `/c/${encodeURIComponent(id)}/m/${page.n}`;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col px-4 py-6">
      <Link href={back} className="text-sm text-blue-700 hover:underline dark:text-blue-400">
        ← Mock {page.n}
      </Link>
      <div className="flex flex-1 flex-col items-center justify-center py-8">
        {page.attempt ? (
          <SitTimer attempt={page.attempt} course={id} n={page.n} />
        ) : (
          <p className="text-center text-lg">
            This mock has not been started.{" "}
            <Link href={back} className="text-blue-700 hover:underline dark:text-blue-400">
              Start it from the mock page.
            </Link>
          </p>
        )}
      </div>
    </main>
  );
}
