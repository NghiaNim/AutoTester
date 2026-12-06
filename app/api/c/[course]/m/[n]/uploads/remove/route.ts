import { appEnv } from "@/lib/app/actions";
import { removeUploadAction } from "@/lib/app/submit";

/** Removes one uploaded photo (free). Body: `{ file }`, its server name. Returns the page checklist. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return removeUploadAction(request, course, n, appEnv());
}
