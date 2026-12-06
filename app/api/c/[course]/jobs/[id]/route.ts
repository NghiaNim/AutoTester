import { storeFor } from "@/lib/app/store";

/** A job's saved progress: status, lines, spend. Polled by the job panel. */
export async function GET(request: Request, ctx: { params: Promise<{ course: string; id: string }> }) {
  const { course, id } = await ctx.params;
  return storeFor(request).job(course, id);
}
