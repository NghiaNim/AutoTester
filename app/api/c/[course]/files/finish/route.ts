import { storeFor } from "@/lib/app/store";

/** Hosted: step 3 of adding a course file (JSON { id }): checks the stored file and moves it into the course, or deletes it. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string }> }) {
  const { course } = await ctx.params;
  return storeFor(request).finishFile(request, course);
}

/** Checks or removes stored files, which can take a while (seconds allowed on the host). */
export const maxDuration = 60;
