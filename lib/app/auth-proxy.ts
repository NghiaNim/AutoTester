import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { LOGIN_PATH, isHosted, loginPath, safeNext, sessionClaims, signedOutError, supabaseAuth } from "@/lib/app/auth";
import type { CookieToSet, MakeAuth } from "@/lib/app/auth";
import { envInviteBook, inviteOnly, isAdmin, mayUse, verifiedEmail } from "@/lib/app/invites";
import type { OpenBook } from "@/lib/app/invites";

type Env = Record<string, string | undefined>;

/** Pages anyone may open without a session: the login page and the sign-in routes. */
function open(pathname: string): boolean {
  return pathname === LOGIN_PATH || pathname.startsWith(`${LOGIN_PATH}/`) || pathname === "/auth" || pathname.startsWith("/auth/");
}

/** The admin pages and routes: a 404 for anyone but an admin (ADMIN_EMAILS). */
function adminPath(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/") || pathname === "/api/admin" || pathname.startsWith("/api/admin/");
}

/** Pages and routes of the local-only learn screen (see DECISIONS.md, 2026-12-06): a 404 when hosted. */
function localOnlyPath(pathname: string): boolean {
  return ["/learn", "/api/learn"].some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export const INVITE_ONLY = "This app is invite-only for now. Ask the owner for an invite.";

const plain = (body: string, status: number) =>
  new NextResponse(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

/**
 * The work of proxy.ts (Next 16's request proxy), hosted mode only; in local mode it returns undefined and touches nothing.
 *
 * Refreshes the Supabase session on every request: refreshed cookies are written to the request (so the page or route's
 * own Supabase client sees them) and to the response (so the browser keeps them). A page without a session goes to
 * /login?next=<path>; API routes pass through and answer 401 themselves; a signed-in visit to /login goes on to `next`.
 * When Auth cannot be reached the request passes through, so the page shows its own error instead of a login loop.
 *
 * Invite-only (SIGNUPS unset or `invite`): every signed-in request outside /auth checks that the user is still allowed
 * (admin, ALLOWED_EMAILS or an invites row), once per request and never cached across requests. Someone whose invite
 * was removed is signed out here: a page goes to /login?error=invite, an API call gets 403. When the invite list cannot
 * be read the request gets 503 and the session is kept. /admin and /api/admin are a 404 for anyone but an admin.
 */
export async function authProxy(request: NextRequest, deps: { env?: Env; makeAuth?: MakeAuth; invites?: OpenBook } = {}): Promise<NextResponse | undefined> {
  const env = deps.env ?? process.env;
  if (!isHosted(env)) return undefined;
  // The learn screen keeps its files on the server's own disk with no accounts, so it exists only in local mode.
  if (localOnlyPath(request.nextUrl.pathname)) return plain("Not found\n", 404);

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
  let { state } = await sessionClaims(auth);

  const { pathname, search } = request.nextUrl;
  const api = pathname.startsWith("/api/") || pathname === "/api";
  const checkAccess = inviteOnly(env) && !(pathname === "/auth" || pathname.startsWith("/auth/"));
  let response: NextResponse;
  let may: "yes" | "no" | "check" = "yes";
  // Admin and invite decisions use getUser (Auth's own record), so only a confirmed email counts.
  let email: string | null = null;
  if (state === "in" && (checkAccess || adminPath(pathname))) {
    try {
      const { data, error } = await auth.getUser();
      if (error) {
        if (signedOutError(error)) state = "out";
        else may = "check";
      } else {
        email = verifiedEmail(data.user);
      }
    } catch {
      may = "check";
    }
  }
  if (state === "in" && checkAccess && may === "yes") {
    try {
      may = (await mayUse(env, email, deps.invites ?? envInviteBook(env))) ? "yes" : "no";
    } catch {
      may = "check";
    }
  }
  if (may === "no") {
    // Removed from the invite list: end the session (its cookies are cleared through the jar onto this response).
    await auth.signOut({ scope: "local" }).catch(() => undefined);
    response = api ? plain(`${INVITE_ONLY}\n`, 403) : NextResponse.redirect(new URL(loginPath("/", { error: "invite" }), request.url));
  } else if (may === "check") {
    response = plain("Your invite could not be checked just now. Try again in a moment.\n", 503);
  } else if (adminPath(pathname) && !(state === "in" && isAdmin(env, email))) {
    response = plain("Not found.\n", 404);
  } else if (state === "out" && !api && !open(pathname)) {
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
