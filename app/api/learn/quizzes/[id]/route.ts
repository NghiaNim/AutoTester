import { connection } from "next/server";
import { learnStore, respond } from "@/lib/services/learn-context";
import { quizState } from "@/lib/services/learn";

/** A quiz's status, its questions once written (never the key), and its latest result once submitted. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await params;
  return respond(await quizState(learnStore(), id));
}
