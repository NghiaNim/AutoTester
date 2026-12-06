import { storeFor } from "@/lib/app/store";

/** "Grade" (paid): grades readings.json in a background job. Returns `{ id }`. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return storeFor(request).grade(request, course, n);
}
