import { storeFor } from "@/lib/app/store";

/** "Make the next mock" (paid): starts exam as a background job. Body: `{ questions?, minutes? }`. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string }> }) {
  const { course } = await ctx.params;
  return storeFor(request).makeMock(request, course);
}
