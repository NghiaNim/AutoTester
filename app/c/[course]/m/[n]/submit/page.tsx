import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { courseIdFromPageParam } from "@/lib/app/course-page";
import { studyRoot } from "@/lib/app/courses";
import { mockPage } from "@/lib/app/mock";

// Unknown course or mock: the not-found screen (HTTP 200 in production builds; see DECISIONS.md).
export const instant = false;

/** Placeholder until uploading pages is built. */
export default async function SubmitScreen({ params }: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await params;
  await connection();
  const id = courseIdFromPageParam(course);
  const page = await mockPage(studyRoot(process.env, process.cwd()), id, n);
  if (!page) notFound();
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8">
      <Link href={`/c/${encodeURIComponent(id)}/m/${page.n}`} className="text-sm text-blue-700 hover:underline dark:text-blue-400">
        ← Mock {page.n}
      </Link>
      <h1 className="mt-4 text-2xl font-semibold">Submit pages</h1>
      <p className="mt-2 leading-7">Uploading photos of your pages is not built yet. Keep your pages; you can add them here soon.</p>
    </main>
  );
}
