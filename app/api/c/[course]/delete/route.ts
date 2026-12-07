import { storeFor } from "@/lib/app/store";

/** Deletes the course after the confirm step: JSON `{ confirm: "delete" }`. Local: moved to STUDY_ROOT/.trash/. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string }> }) {
  const { course } = await ctx.params;
  return storeFor(request).deleteCourse(request, course);
}

/** Checks or removes stored files, which can take a while (seconds allowed on the host). */
export const maxDuration = 60;
