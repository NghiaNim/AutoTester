import { storeFor } from "@/lib/app/store";

/** Hosted: step 1 of uploading an answer photo (JSON { name, size, type }): returns { id, url, content_type } for the browser to PUT the photo to. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return storeFor(request).signUpload(request, course, n);
}
