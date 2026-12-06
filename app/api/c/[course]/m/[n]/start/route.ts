import { storeFor } from "@/lib/app/store";

/** Start sitting a mock (free). Body: `{ factor? }`, one of 1, 1.25, 1.5, 2. A second press returns the same attempt. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return storeFor(request).start(request, course, n);
}
