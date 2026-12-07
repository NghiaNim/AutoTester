import { connection } from "next/server";
import { callbackRoute } from "@/lib/app/auth";

/** Where the emailed link and Google return (hosted): turns the code into a session, then goes to `next`. */
export async function GET(request: Request) {
  // Every request is its own sign-in; never prerendered at build time (cacheComponents would otherwise do so for a GET).
  await connection();
  return callbackRoute(request);
}
