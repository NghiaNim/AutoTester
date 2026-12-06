import { storeFor } from "@/lib/app/store";

/** "Confirm and grade" (paid): saves the owner's checked readings, then grades them in a background job. Returns `{ id }`. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return storeFor(request).confirm(request, course, n);
}
