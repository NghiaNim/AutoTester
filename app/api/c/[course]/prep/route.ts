import { storeFor } from "@/lib/app/store";

/** "Read my course" (paid): starts prep as a background job. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string }> }) {
  const { course } = await ctx.params;
  return storeFor(request).prep(request, course);
}
