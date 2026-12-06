import { appEnv, jobAction } from "@/lib/app/actions";

/** A job's saved progress: status, lines, spend. Polled by the job panel. */
export async function GET(_request: Request, ctx: { params: Promise<{ course: string; id: string }> }) {
  const { course, id } = await ctx.params;
  return jobAction(course, id, appEnv());
}
