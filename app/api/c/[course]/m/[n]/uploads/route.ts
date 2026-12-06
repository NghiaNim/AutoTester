import { appEnv } from "@/lib/app/actions";
import { uploadAction } from "@/lib/app/submit";

/** One photo or PDF of answer pages (free, multipart, field "file"). Returns the saved name and the page checklist. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return uploadAction(request, course, n, appEnv());
}
