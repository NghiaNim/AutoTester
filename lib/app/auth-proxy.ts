import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { LOGIN_PATH, isHosted, loginPath, safeNext, sessionState, supabaseAuth } from "@/lib/app/auth";
import type { CookieToSet, MakeAuth } from "@/lib/app/auth";

type Env = Record<string, string | undefined>;

/** Pages anyone may open without a session: the login page and the sign-in routes. */
function open(pathname: string): boolean {
  return pathname === LOGIN_PATH || pathname.startsWith(`${LOGIN_PATH}/`) || pathname === "/auth" || pathname.startsWith("/auth/");
}

/**
 * The work of proxy.ts (Next 16's request proxy), hosted mode only; in local mode it returns undefined and touches nothing.
 *
 * Refreshes the Supabase session on every request: refreshed cookies are written to the request (so the page or route's
 * own Supabase client sees them) and to the response (so the browser keeps them). A page without a session goes to
 * /login?next=<path>; API routes pass through and answer 401 themselves; a signed-in visit to /login goes on to `next`.
 * When Auth cannot be reached the request passes through, so the page shows its own error instead of a login loop.
 */
export async function authProxy(request: NextRequest, deps: { env?: Env; makeAuth?: MakeAuth } = {}): Promise<NextResponse | undefined> {
  const env = deps.env ?? process.env;
  if (!isHosted(env)) return undefined;

  const written: CookieToSet[] = [];
  const headers: Record<string, string> = {};
  const auth = (deps.makeAuth ?? supabaseAuth(env))({
    getAll: () => request.cookies.getAll().map((c) => ({ name: c.name, value: c.value })),
    setAll: (cookies, extra) => {
      for (const c of cookies) request.cookies.set(c.name, c.value);
      written.push(...cookies);
      Object.assign(headers, extra);
    },
  });
  const state = await sessionState(auth);

  const { pathname, search } = request.nextUrl;
  let response: NextResponse;
  if (state === "out" && !pathname.startsWith("/api/") && pathname !== "/api" && !open(pathname)) {
    response = NextResponse.redirect(new URL(loginPath(pathname + search), request.url));
  } else if (state === "in" && pathname === LOGIN_PATH) {
    response = NextResponse.redirect(new URL(safeNext(request.nextUrl.searchParams.get("next")), request.url));
  } else {
    // Hands the (possibly refreshed) cookies on to the render as the request's own.
    response = NextResponse.next({ request });
  }
  for (const c of written) response.cookies.set(c.name, c.value, c.options);
  for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
  return response;
}
