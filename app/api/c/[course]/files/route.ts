import { storeFor } from "@/lib/app/store";

/** Adds one past exam or lecture file (free, multipart: file, kind "exam" | "lecture"). Returns the server-made name. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string }> }) {
  const { course } = await ctx.params;
  return storeFor(request).addFile(request, course);
}
