import { storeFor } from "@/lib/app/store";

/** Hosted: step 3 of uploading an answer photo (JSON { id }): checks the stored photo and moves it into uploads/, or deletes it. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return storeFor(request).finishUpload(request, course, n);
}

/** Checks or removes stored files, which can take a while (seconds allowed on the host). */
export const maxDuration = 60;
