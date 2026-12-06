import { connection } from "next/server";
import { appEnv } from "@/lib/app/actions";
import { fileAction } from "@/lib/app/submit";

/** One of a mock's allowlisted files (exam.pdf, score-sheet.pdf, key.pdf and report.html once graded), or an uploaded photo (`upload-<name>`). */
export async function GET(_request: Request, ctx: { params: Promise<{ course: string; n: string; name: string }> }) {
  await connection();
  const { course, n, name } = await ctx.params;
  return fileAction(course, n, name, appEnv());
}
