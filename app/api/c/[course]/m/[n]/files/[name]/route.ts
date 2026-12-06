import { connection } from "next/server";
import { storeFor } from "@/lib/app/store";

/** One of a mock's allowlisted files (exam.pdf, score-sheet.pdf, key.pdf and report.html once graded), or an uploaded photo (`upload-<name>`). */
export async function GET(request: Request, ctx: { params: Promise<{ course: string; n: string; name: string }> }) {
  await connection();
  const { course, n, name } = await ctx.params;
  return storeFor(request).file(course, n, name);
}
