import { storeFor } from "@/lib/app/store";

/** Renames the course (free): JSON `{ name }`. Returns `{ id, name }`; a local course's id (its folder name) changes with it. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string }> }) {
  const { course } = await ctx.params;
  return storeFor(request).renameCourse(request, course);
}
