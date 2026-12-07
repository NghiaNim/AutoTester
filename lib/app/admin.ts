import { foreignPost, isHosted, redirect, requestJar, signedOutError, supabaseAuth } from "@/lib/app/auth";
import type { MakeAuth } from "@/lib/app/auth";
import { MAX_CAP_USD, envInviteBook, grantedBy, isAdmin, normalEmail, verifiedEmail } from "@/lib/app/invites";
import type { Invite, InviteBook, OpenBook, SignedUpUser } from "@/lib/app/invites";

/**
 * The owner's /admin page and its routes (hosted only): add and remove invites, see who has signed up. Admins are the
 * addresses on ADMIN_EMAILS; to anyone else every admin route is a 404 (proxy.ts answers the same before these run).
 */

type Env = Record<string, string | undefined>;

export const ADMIN_PATH = "/admin";
export { MAX_CAP_USD };
const MAX_NOTE = 200;

export type AdminDeps = { env?: Env; makeAuth?: MakeAuth; invites?: OpenBook };

const text = (body: string, status: number) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
const NOT_HERE = () => text("Not found.\n", 404);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function openBook(env: Env, deps: AdminDeps): InviteBook {
  const book = (deps.invites ?? envInviteBook(env))();
  if (!book) throw new Error("STUDY_MODE=hosted needs SUPABASE_KEY (the service key, server only) to manage invites.");
  return book;
}

async function fields(request: Request): Promise<URLSearchParams> {
  try {
    const out = new URLSearchParams();
    for (const [k, v] of await request.formData()) if (typeof v === "string") out.set(k, v);
    return out;
  } catch {
    return new URLSearchParams();
  }
}

/**
 * The checks every admin post shares: hosted, same-site, a session Supabase vouches for (getUser) whose email is an
 * admin. Returns the response to send, or the admin's email and the form.
 */
async function adminPost(request: Request, deps: AdminDeps): Promise<Response | { email: string; form: URLSearchParams; jar: ReturnType<typeof requestJar> }> {
  const env = deps.env ?? process.env;
  if (!isHosted(env)) return NOT_HERE();
  const refused = foreignPost(request);
  if (refused) return refused;
  const jar = requestJar(request);
  const auth = (deps.makeAuth ?? supabaseAuth(env))(jar);
  let email: string | undefined;
  try {
    const { data, error } = await auth.getUser();
    if (error && !signedOutError(error)) return text("Your sign-in could not be checked just now. Try again in a moment.\n", 503);
    // Only a confirmed email can be an admin.
    email = verifiedEmail(data.user) ?? undefined;
  } catch {
    return text("Your sign-in could not be checked just now. Try again in a moment.\n", 503);
  }
  if (!email || !isAdmin(env, email)) return NOT_HERE();
  return { email: email.trim().toLowerCase(), form: await fields(request), jar };
}

/** The cap override from the form: null when empty, a number in (0, MAX_CAP_USD], or "bad". */
function capField(raw: string | null): number | null | "bad" {
  const v = (raw ?? "").trim();
  if (v === "") return null;
  if (!/^\d+(\.\d+)?$/.test(v)) return "bad";
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= MAX_CAP_USD ? n : "bad";
}

/** POST /api/admin/invites (form: email, note?, cap?): adds or replaces an invite, then back to /admin. */
export async function adminAddRoute(request: Request, deps: AdminDeps = {}): Promise<Response> {
  const checked = await adminPost(request, deps);
  if (checked instanceof Response) return checked;
  const { email: admin, form, jar } = checked;
  const email = normalEmail(form.get("email"));
  if (!email) return redirect(`${ADMIN_PATH}?error=email`, jar);
  const cap = capField(form.get("cap"));
  if (cap === "bad") return redirect(`${ADMIN_PATH}?error=cap`, jar);
  const note = (form.get("note") ?? "").trim().slice(0, MAX_NOTE);
  try {
    await openBook(deps.env ?? process.env, deps).add({ email, note: note === "" ? null : note, capUsd: cap, invitedBy: admin });
  } catch (e) {
    return text(`The invite could not be saved: ${message(e)}\n`, 500);
  }
  return redirect(`${ADMIN_PATH}?ok=added`, jar);
}

/** POST /api/admin/invites/remove (form: email): removes the invite; that user is signed out on their next request. */
export async function adminRemoveRoute(request: Request, deps: AdminDeps = {}): Promise<Response> {
  const checked = await adminPost(request, deps);
  if (checked instanceof Response) return checked;
  const { form, jar } = checked;
  const email = normalEmail(form.get("email"));
  if (!email) return redirect(`${ADMIN_PATH}?error=email`, jar);
  const env = deps.env ?? process.env;
  try {
    await openBook(env, deps).remove(email);
  } catch (e) {
    return text(`The invite could not be removed: ${message(e)}\n`, 500);
  }
  // ADMIN_EMAILS or ALLOWED_EMAILS still lets this address in, so removing the invite does not sign them out.
  return redirect(`${ADMIN_PATH}?ok=${grantedBy(env, email) ? "removed_env" : "removed"}`, jar);
}

export type AdminPage = {
  invites: Invite[];
  users: SignedUpUser[];
  /** The message to send someone just invited. */
  message(email: string): string;
  /** "admin" / "allowed" when ADMIN_EMAILS / ALLOWED_EMAILS lets this address in whatever the invites say; else null. */
  grantedBy(email: string): "admin" | "allowed" | null;
};

/** The site's origin from NEXT_PUBLIC_SITE_URL, or a placeholder when it is not set. */
function siteOrigin(env: Env): string {
  try {
    return new URL(env.NEXT_PUBLIC_SITE_URL?.trim() ?? "").origin;
  } catch {
    return "https://<site>";
  }
}

/** What /admin shows; null for anyone but an admin. Throws when the lists cannot be read. */
export async function adminPage(env: Env, email: string | null | undefined, invites?: OpenBook): Promise<AdminPage | null> {
  if (!isAdmin(env, email)) return null;
  const book = openBook(env, { invites });
  const [list, users] = await Promise.all([book.list(), book.users()]);
  const site = siteOrigin(env);
  return {
    invites: list,
    users,
    grantedBy: (to) => grantedBy(env, to),
    message: (to) => `You're invited to Mock Test Studio: open ${site}/login and sign in with ${to}.`,
  };
}
