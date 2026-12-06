import { appEnv } from "@/lib/app/actions";
import { startAction } from "@/lib/app/mock";

/** Start sitting a mock (free). Body: `{ factor? }`, one of 1, 1.25, 1.5, 2. A second press returns the same attempt. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return startAction(request, course, n, appEnv());
}
