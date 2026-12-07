import { connection } from "next/server";
import { z } from "zod";
import { learnDeps, learnGuard, learnStore, respond } from "@/lib/services/learn-context";
import { submitQuiz } from "@/lib/services/learn";

const BodySchema = z.object({ answers: z.record(z.string(), z.string()) });

/** Submits answers ({ answers: { "1": "B", "5": "text" } }) and returns the graded result. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  await connection();
  const refused = learnGuard(request);
  if (refused) return refused;
  const body = BodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Send { answers: { \"<question number>\": \"<answer>\" } }" }, { status: 400 });
  const deps = learnDeps();
  if (deps.error !== null) return Response.json({ error: deps.error }, { status: deps.status });
  const { id } = await params;
  return respond(await submitQuiz(learnStore(), id, body.data.answers, deps.data));
}
