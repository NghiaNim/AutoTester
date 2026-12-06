import { appEnv, makeMockAction } from "@/lib/app/actions";

/** "Make the next mock" (paid): starts exam as a background job. Body: `{ questions?, minutes? }`. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string }> }) {
  const { course } = await ctx.params;
  return makeMockAction(request, course, appEnv());
}
