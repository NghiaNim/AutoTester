import { connection } from "next/server";
import { learnStore } from "@/lib/services/learn-context";
import { libraryState } from "@/lib/services/learn";

/** The library: materials, organizing status, the outline of units, topics and slides, and the quizzes. */
export async function GET() {
  await connection();
  return Response.json(await libraryState(learnStore()));
}
