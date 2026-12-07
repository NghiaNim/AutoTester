import { connection } from "next/server";
import { learnGuard, learnStore } from "@/lib/services/learn-context";
import { libraryState } from "@/lib/services/learn";

/** The library: materials, organizing status, the outline of units, topics and slides, and the quizzes. */
export async function GET(request: Request) {
  await connection();
  const refused = learnGuard(request);
  if (refused) return refused;
  return Response.json(await libraryState(learnStore()));
}
