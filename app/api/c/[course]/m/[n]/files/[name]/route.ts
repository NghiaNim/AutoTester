import { connection } from "next/server";
import { appEnv } from "@/lib/app/actions";
import { mockFileAction } from "@/lib/app/mock";

/** One of a mock's allowlisted files (exam.pdf, score-sheet.pdf, and key.pdf and report.html once graded). */
export async function GET(_request: Request, ctx: { params: Promise<{ course: string; n: string; name: string }> }) {
  await connection();
  const { course, n, name } = await ctx.params;
  return mockFileAction(course, n, name, appEnv());
}
