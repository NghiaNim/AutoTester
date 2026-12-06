import { appEnv } from "@/lib/app/actions";
import { gradeAction } from "@/lib/app/submit";

/** "Grade" (paid): grades readings.json in a background job. Returns `{ id }`. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return gradeAction(request, course, n, appEnv());
}
