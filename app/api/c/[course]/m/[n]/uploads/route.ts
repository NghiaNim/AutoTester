import { storeFor } from "@/lib/app/store";

/** One photo or PDF of answer pages (free, multipart, field "file"). Returns the saved name and the page checklist. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return storeFor(request).upload(request, course, n);
}
