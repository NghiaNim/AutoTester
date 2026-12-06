import { storeFor } from "@/lib/app/store";

/** Removes one of the course's files (free): JSON `{ name }`. Local: the file moves to STUDY_ROOT/.trash/. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string }> }) {
  const { course } = await ctx.params;
  return storeFor(request).removeFile(request, course);
}
