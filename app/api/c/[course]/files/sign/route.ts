import { storeFor } from "@/lib/app/store";

/** Hosted: step 1 of adding a course file (JSON { name, size, kind }): returns { id, url, content_type } for the browser to PUT the file to. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string }> }) {
  const { course } = await ctx.params;
  return storeFor(request).signFile(request, course);
}
