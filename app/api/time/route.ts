import { connection } from "next/server";
import { timeAction } from "@/lib/app/mock";

/** The server's clock, read on every request; the sit screen estimates its clock offset from it. */
export async function GET() {
  await connection();
  return timeAction();
}
