import type { NextRequest } from "next/server";
import { authProxy } from "@/lib/app/auth-proxy";

/**
 * Next 16's request proxy (formerly middleware). Hosted mode (STUDY_MODE=hosted): refreshes the Supabase session and sends
 * pages without one to /login. Local mode: does nothing; the custom server's LAN gate (server.ts) guards the local app.
 */
export async function proxy(request: NextRequest) {
  return authProxy(request);
}

export const config = {
  // Everything but Next's static files and the favicon (so a session refresh never blocks CSS or JS).
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
