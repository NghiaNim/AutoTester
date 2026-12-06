/**
 * Sign-in for the hosted app (STUDY_MODE=hosted): Supabase Auth with an emailed magic link, and Google when
 * NEXT_PUBLIC_AUTH_GOOGLE=1. The route handlers here are plain Request -> Response functions; the Supabase auth client is
 * passed in (`makeAuth`) so tests use a fake. Session cookies go through a jar the client reads and writes; whatever it
 * writes comes back on the response as Set-Cookie (with Supabase's no-store headers).
 *
 * No `server-only` here: proxy.ts imports this module too. It holds nothing secret (the anon key is public).
 */
import { createServerClient, parseCookieHeader, serializeCookieHeader } from "@supabase/ssr";
import type { CookieOptions } from "@supabase/ssr";
import { envAllowed, envInviteBook, inviteOnly, mayUse, verifiedEmail } from "@/lib/app/invites";
import type { OpenBook } from "@/lib/app/invites";
import { studyMode } from "@/lib/app/store/types";
import { foreignOrigin } from "@/lib/app/same-origin";

type Env = Record<string, string | undefined>;

export type AuthError = { message: string; name?: string; status?: number; code?: string };

/** The login page's messages by code: the address can pick one but never put its own words on the page. */
export const LOGIN_ERRORS: Record<string, string> = {
  email: "Enter a valid email address.",
  send: "The sign-in email could not be sent just now. Wait a minute and try again.",
  "email-limit": "Too many sign-in emails were sent; try again within the hour.",
  link: "That sign-in link has expired or was already used. Ask for a new one below.",
  google: "Google sign-in could not start. Try again, or use an email link.",
  config: "Sign-in is not set up on this server yet (NEXT_PUBLIC_SITE_URL is missing).",
  invite: "This app is invite-only for now. Ask the owner for an invite.",
  check: "Your invite could not be checked just now. Try again in a moment.",
};
type Res = { error: AuthError | null };

/** The part of `supabase.auth` the app uses. The real client fits it; tests pass a fake. */
export type AuthApi = {
  getClaims(): Promise<{ data: { claims: { sub?: string; email?: string } } | null; error: AuthError | null }>;
  getUser(): Promise<{ data: { user: { id: string; email?: string; email_confirmed_at?: string | null } | null }; error: AuthError | null }>;
  signInWithOtp(credentials: { email: string; options: { emailRedirectTo: string } }): Promise<Res>;
  signInWithOAuth(credentials: { provider: "google"; options: { redirectTo: string } }): Promise<{ data: { url: string | null }; error: AuthError | null }>;
  exchangeCodeForSession(code: string): Promise<Res>;
  verifyOtp(params: { type: "magiclink" | "email" | "signup"; token_hash: string }): Promise<Res>;
  signOut(options?: { scope?: "global" | "local" | "others" }): Promise<Res>;
};

export type CookieToSet = { name: string; value: string; options: CookieOptions };
/** Where the auth client reads the request's cookies and writes the ones to send back (with the headers that must go with them). */
export type CookieJar = {
  getAll(): { name: string; value: string }[];
  setAll(cookies: CookieToSet[], headers: Record<string, string>): void;
};
export type MakeAuth = (jar: CookieJar) => AuthApi;

/** `invites`: the invite list (default: the invites table on the service client, or none without SUPABASE_KEY). */
export type AuthDeps = { env?: Env; makeAuth?: MakeAuth; invites?: OpenBook };

/** May this address use the app? "check" when the invite list could not be read. */
async function access(env: Env, email: string | null | undefined, deps: AuthDeps): Promise<"yes" | "no" | "check"> {
  try {
    return (await mayUse(env, email, deps.invites ?? envInviteBook(env))) ? "yes" : "no";
  } catch {
    return "check";
  }
}

export const LOGIN_PATH = "/login";
export const CALLBACK_PATH = "/auth/callback";

/** Is this server in hosted mode? (Local mode keeps the LAN gate and has no sign-in.) */
export function isHosted(env: Env): boolean {
  const mode = studyMode(env);
  return mode.error === null && mode.data === "hosted";
}

/** Supabase's project URL and anon key from the env; throws when either is missing. */
export function supabasePublicEnv(env: Env): { url: string; anon: string } {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anon = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !anon) throw new Error("STUDY_MODE=hosted needs NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.");
  return { url, anon };
}

/** The real auth client: @supabase/ssr's server client over the given cookie jar. One per request. */
export function supabaseAuth(env: Env = process.env): MakeAuth {
  const { url, anon } = supabasePublicEnv(env);
  return (jar) => createServerClient(url, anon, { cookies: jar }).auth as unknown as AuthApi;
}

/** "Continue with Google" is offered only when NEXT_PUBLIC_AUTH_GOOGLE=1 (the provider must be set up in Supabase first). */
export function googleEnabled(env: Env): boolean {
  return env.NEXT_PUBLIC_AUTH_GOOGLE?.trim() === "1";
}

/** Allowed by the env alone (SIGNUPS=open, ADMIN_EMAILS or ALLOWED_EMAILS); the invites table is checked by `mayUse`. */
export const emailAllowed = envAllowed;
export { inviteOnly };

const BASE = "http://next.invalid";

/**
 * Where to go after signing in: a path on this site, or "/" when `raw` is missing or could lead anywhere else
 * (`//host`, `https://host`, backslashes, which browsers read as slashes, and control or space characters, which URL parsers drop).
 */
export function safeNext(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/";
  if (/[\\\u0000- \u007f]/.test(raw)) return "/";
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return "/";
  }
  if (decoded.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(decoded)) return "/";
  let url: URL;
  try {
    url = new URL(raw, BASE);
  } catch {
    return "/";
  }
  if (url.origin !== BASE) return "/";
  return url.pathname + url.search + url.hash;
}

/** The login page's address with `next` (and a message code or "sent" flag). Codes, not text, so a link cannot put words on the page. */
export function loginPath(next: string, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams(extra);
  const safe = safeNext(next);
  if (safe !== "/") params.set("next", safe);
  const query = params.toString();
  return query ? `${LOGIN_PATH}?${query}` : LOGIN_PATH;
}

/** The callback address the emailed link (or Google) returns to, on NEXT_PUBLIC_SITE_URL; null when that is unset or not http(s). */
export function callbackUrl(env: Env, next: string): string | null {
  const raw = env.NEXT_PUBLIC_SITE_URL?.trim();
  if (!raw) return null;
  let site: URL;
  try {
    site = new URL(raw);
  } catch {
    return null;
  }
  if (site.protocol !== "https:" && site.protocol !== "http:") return null;
  return `${site.origin}${CALLBACK_PATH}?next=${encodeURIComponent(safeNext(next))}`;
}

/** A jar over the request's Cookie header that collects what the client writes. */
export function requestJar(request: Request): CookieJar & { out: CookieToSet[]; headers: Record<string, string> } {
  const header = request.headers.get("cookie") ?? "";
  const jar = {
    out: [] as CookieToSet[],
    headers: {} as Record<string, string>,
    getAll: () => parseCookieHeader(header).map((c) => ({ name: c.name, value: c.value ?? "" })),
    setAll: (cookies: CookieToSet[], headers: Record<string, string>) => {
      jar.out.push(...cookies);
      Object.assign(jar.headers, headers);
    },
  };
  return jar;
}

/** A 303 to `location` carrying the jar's cookies. Never cached: it may carry a session. */
export function redirect(location: string, jar?: { out: CookieToSet[]; headers: Record<string, string> }): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const [k, v] of Object.entries(jar?.headers ?? {})) headers.set(k, v);
  for (const c of jar?.out ?? []) headers.append("set-cookie", serializeCookieHeader(c.name, c.value, c.options));
  return new Response(null, { status: 303, headers });
}

const text = (body: string, status: number) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
const NOT_HERE = () => text("Not found.\n", 404);

/** Refuses a form post another site made from the user's browser (a cross-site fetch, or an Origin that is not this host). */
export function foreignPost(request: Request): Response | null {
  if (request.headers.get("sec-fetch-site") === "cross-site") return text("Use the app's own page.\n", 403);
  const host = request.headers.get("host") ?? new URL(request.url).host;
  if (foreignOrigin(request, host)) return text("Use the app's own page.\n", 403);
  return null;
}

async function formFields(request: Request): Promise<URLSearchParams> {
  try {
    const data = await request.formData();
    const out = new URLSearchParams();
    for (const [k, v] of data) if (typeof v === "string") out.set(k, v);
    return out;
  } catch {
    return new URLSearchParams();
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** POST /auth/login (form: email, next): emails a magic link to the callback, then shows "check your inbox". */
export async function sendLinkRoute(request: Request, deps: AuthDeps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  if (!isHosted(env)) return NOT_HERE();
  const refused = foreignPost(request);
  if (refused) return refused;
  const fields = await formFields(request);
  const next = safeNext(fields.get("next"));
  const email = (fields.get("email") ?? "").trim();
  if (email.length > 254 || !EMAIL.test(email)) return redirect(loginPath(next, { error: "email" }));
  // Invite-only: checked before Supabase is asked for anything, so an uninvited address never gets a link or an account.
  const may = await access(env, email, deps);
  if (may !== "yes") return redirect(loginPath(next, { error: may === "no" ? "invite" : "check" }));
  const emailRedirectTo = callbackUrl(env, next);
  if (!emailRedirectTo) return redirect(loginPath(next, { error: "config" }));
  const jar = requestJar(request);
  const auth = (deps.makeAuth ?? supabaseAuth(env))(jar);
  const { error } = await auth.signInWithOtp({ email, options: { emailRedirectTo } });
  // Supabase's project-wide email quota resets hourly; other send failures pass in a minute or so.
  if (error) return redirect(loginPath(next, { error: error.code === "over_email_send_rate_limit" ? "email-limit" : "send" }), jar);
  // The PKCE verifier cookie written here must reach the browser, so the link works when opened in the same browser.
  return redirect(loginPath(next, { sent: "1" }), jar);
}

/** POST /auth/google (form: next): sends the browser to Google through Supabase. Only when NEXT_PUBLIC_AUTH_GOOGLE=1. */
export async function googleRoute(request: Request, deps: AuthDeps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  if (!isHosted(env) || !googleEnabled(env)) return NOT_HERE();
  const refused = foreignPost(request);
  if (refused) return refused;
  const next = safeNext((await formFields(request)).get("next"));
  const redirectTo = callbackUrl(env, next);
  if (!redirectTo) return redirect(loginPath(next, { error: "config" }));
  const jar = requestJar(request);
  const auth = (deps.makeAuth ?? supabaseAuth(env))(jar);
  const { data, error } = await auth.signInWithOAuth({ provider: "google", options: { redirectTo } });
  if (error || !data.url) return redirect(loginPath(next, { error: "google" }), jar);
  return redirect(data.url, jar);
}

const OTP_TYPES = new Set(["magiclink", "email", "signup"]);

/**
 * GET /auth/callback: the emailed link (or Google) lands here with `code` (PKCE) or `token_hash` + `type` (an email
 * template that links straight here). Exchanges it for a session, writes the session cookies and goes to `next`
 * (same-site paths only). Anything else goes back to the login page with error=link.
 */
export async function callbackRoute(request: Request, deps: AuthDeps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  if (!isHosted(env)) return NOT_HERE();
  const params = new URL(request.url).searchParams;
  const next = safeNext(params.get("next"));
  const code = params.get("code");
  const tokenHash = params.get("token_hash");
  const type = params.get("type") ?? "";
  if (!code && !(tokenHash && OTP_TYPES.has(type))) return redirect(loginPath(next, { error: "link" }));
  const jar = requestJar(request);
  const auth = (deps.makeAuth ?? supabaseAuth(env))(jar);
  const { error } = code
    ? await auth.exchangeCodeForSession(code)
    : await auth.verifyOtp({ type: type as "magiclink" | "email" | "signup", token_hash: tokenHash! });
  if (error) return redirect(loginPath(next, { error: "link" }), jar);
  // Invite-only: Google, or a link sent before an invite was removed, can still make a session; end it here for anyone not
  // invited, and delete an account Google just made for them if it holds nothing.
  if (inviteOnly(env)) {
    let user: { id: string; email?: string; email_confirmed_at?: string | null } | null = null;
    let may: "yes" | "no" | "check";
    try {
      const { data, error } = await auth.getUser();
      user = data.user;
      // Auth could not say who this is: try again later, rather than telling an invited user they are not invited.
      may = error ? "check" : await access(env, verifiedEmail(user), deps);
    } catch {
      may = "check";
    }
    if (may !== "yes") {
      await auth.signOut({ scope: "local" });
      const uid = user?.id;
      if (may === "no" && uid) {
        try {
          await (deps.invites ?? envInviteBook(env))()?.dropIfUnused(uid);
        } catch {
          // The session is already ended; an empty account left behind cannot sign in while uninvited.
        }
      }
      return redirect(loginPath(next, { error: may === "no" ? "invite" : "check" }), jar);
    }
  }
  return redirect(next, jar);
}

/** POST /auth/sign-out: ends the session and clears its cookies. */
export async function signOutRoute(request: Request, deps: AuthDeps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  if (!isHosted(env)) return NOT_HERE();
  const refused = foreignPost(request);
  if (refused) return refused;
  const jar = requestJar(request);
  const auth = (deps.makeAuth ?? supabaseAuth(env))(jar);
  // Even if Supabase cannot be reached, the client clears the local session cookies, so the browser is signed out here.
  await auth.signOut();
  return redirect(LOGIN_PATH, jar);
}

/**
 * Is there a session? "in" or "out"; "unknown" when Supabase Auth could not be asked (network, outage), so callers do not
 * mistake an outage for being signed out. Reading the claims also refreshes an expired session through the jar.
 */
export async function sessionState(auth: AuthApi): Promise<"in" | "out" | "unknown"> {
  return (await sessionClaims(auth)).state;
}

/** As sessionState, with the session's email when signed in. */
export async function sessionClaims(auth: AuthApi): Promise<{ state: "in" | "out" | "unknown"; email: string | null }> {
  try {
    const { data, error } = await auth.getClaims();
    if (data?.claims?.sub) return { state: "in", email: data.claims.email ?? null };
    if (!error) return { state: "out", email: null };
    return { state: signedOutError(error) ? "out" : "unknown", email: null };
  } catch (e) {
    return { state: e && typeof e === "object" && signedOutError(e as AuthError) ? "out" : "unknown", email: null };
  }
}

/** An auth error that means "no valid session" (missing, expired, revoked), as opposed to Auth being unreachable. */
export function signedOutError(error: AuthError): boolean {
  if (error.name === "AuthSessionMissingError" || error.name === "AuthInvalidJwtError") return true;
  return error.status === 400 || error.status === 401 || error.status === 403;
}
