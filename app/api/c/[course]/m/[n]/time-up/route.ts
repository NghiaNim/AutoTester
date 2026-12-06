import { appEnv } from "@/lib/app/actions";
import { timeUpAction } from "@/lib/app/mock";

/** Sent by the sit screen at zero; the attempt is marked time-up exactly once. */
export async function POST(request: Request, ctx: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await ctx.params;
  return timeUpAction(request, course, n, appEnv());
}
