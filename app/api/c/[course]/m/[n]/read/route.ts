import { storeFor } from "@/lib/app/store";

/** "Read my answers" (paid): reads the uploaded photos in a background job. Returns `{ id }`. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return storeFor(request).read(request, course, n);
}
