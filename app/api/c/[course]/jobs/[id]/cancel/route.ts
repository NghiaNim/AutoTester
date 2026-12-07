import { storeFor } from "@/lib/app/store";

/** Hosted: cancels a job no worker has started yet (JSON `{}`); 409 once it runs. The local app answers 404. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; id: string }> }) {
  const { course, id } = await ctx.params;
  return storeFor(request).cancelJob(request, course, id);
}
