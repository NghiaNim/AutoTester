import { appEnv } from "@/lib/app/actions";
import { readAction } from "@/lib/app/submit";

/** "Read my answers" (paid): reads the uploaded photos in a background job. Returns `{ id }`. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return readAction(request, course, n, appEnv());
}
