import { storeFor } from "@/lib/app/store";

/** Removes one uploaded photo (free). Body: `{ file }`, its server name. Returns the page checklist. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return storeFor(request).removeUpload(request, course, n);
}
