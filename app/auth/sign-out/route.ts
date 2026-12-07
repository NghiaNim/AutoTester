import { signOutRoute } from "@/lib/app/auth";

/** Sign out (hosted). POST only, so a link or image elsewhere cannot sign the user out. */
export async function POST(request: Request) {
  return signOutRoute(request);
}
