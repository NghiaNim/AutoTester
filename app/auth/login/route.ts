import { sendLinkRoute } from "@/lib/app/auth";

/** The login form (hosted): emails a magic link. */
export async function POST(request: Request) {
  return sendLinkRoute(request);
}
