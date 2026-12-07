import { after, connection } from "next/server";
import { z } from "zod";
import { learnDeps, learnGuard, learnStore } from "@/lib/services/learn-context";
import { startQuiz } from "@/lib/services/learn";

const BodySchema = z.object({ chunk_ids: z.array(z.string()).min(1), size: z.number().int() });

/** Plans a quiz on the chosen slides and writes it in the background. 202 with its id, or why it cannot be made. */
export async function POST(request: Request) {
  await connection();
  const refused = learnGuard(request);
  if (refused) return refused;
  const body = BodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Send { chunk_ids: [...], size } with at least one slide" }, { status: 400 });
  const deps = learnDeps();
  if (deps.error !== null) return Response.json({ error: deps.error }, { status: deps.status });
  const started = await startQuiz(learnStore(), body.data, deps.data);
  if (started.error !== null) return Response.json({ error: started.error }, { status: started.status });
  after(() => started.data.done);
  return Response.json({ id: started.data.id }, { status: 202 });
}
