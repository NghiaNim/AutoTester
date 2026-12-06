import { appEnv } from "@/lib/app/actions";
import { confirmAction } from "@/lib/app/submit";

/** "Confirm and grade" (paid): saves the owner's checked readings, then grades them in a background job. Returns `{ id }`. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return confirmAction(request, course, n, appEnv());
}
