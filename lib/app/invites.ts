/**
 * Invite-only access for the hosted app. Who may use it: admins (ADMIN_EMAILS, env only; no database row can make an
 * admin), addresses on ALLOWED_EMAILS (the env bootstrap list) and addresses in the `invites` table
 * (supabase/migrations/0002_invites.sql, service role only), which admins manage on /admin. SIGNUPS=open lets anyone in.
 *
 * No `server-only` here: proxy.ts reaches this module through lib/app/auth. Nothing secret is in it; the service key is
 * read from the env only when the real book is made.
 */
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";

type Env = Record<string, string | undefined>;

/** Largest per-user cap override an invite may set, in USD (also a check in 0002_invites.sql). */
export const MAX_CAP_USD = 500;
/** A refused sign-in's account is deleted only when it is this new (and holds no courses or jobs). */
const FRESH_ACCOUNT_MS = 10 * 60 * 1000;

/** The part of a Supabase Auth user these checks read. */
export type AuthUser = { id?: string; email?: string | null; email_confirmed_at?: string | null };

/**
 * The user's email when Supabase has confirmed it, else null. Admin, invite and cap decisions all key off the email, so
 * an unconfirmed address (one nobody has proved they own) never counts.
 */
export function verifiedEmail(user: AuthUser | null | undefined): string | null {
  if (!user?.email || !user.email_confirmed_at) return null;
  return user.email;
}

export type Invite = { email: string; note: string | null; capUsd: number | null; invitedBy: string | null; createdAt: string };
export type SignedUpUser = { id: string; email: string; createdAt: string; lastSignInAt: string | null; spentUsd: number };

/** The invites table and the user listing, on the service client. Tests pass a fake. */
export interface InviteBook {
  /** Is this (lowercased) address in `invites`? */
  invited(email: string): Promise<boolean>;
  /** Every invite, newest first. */
  list(): Promise<Invite[]>;
  /** Adds or replaces the invite for `invite.email` (lowercased). */
  add(invite: Omit<Invite, "createdAt">): Promise<void>;
  remove(email: string): Promise<void>;
  /** Everyone who has signed up, with their spend so far. */
  users(): Promise<SignedUpUser[]>;
  /** Deletes the auth user when it has no courses and no jobs (an account a refused sign-in just made); true when deleted. */
  dropIfUnused(uid: string): Promise<boolean>;
}

/** Opens the book; null when there is none (no service key), so only admins and ALLOWED_EMAILS get in. */
export type OpenBook = () => InviteBook | null;

const list = (raw: string | undefined) =>
  (raw ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e !== "");

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The address lowercased and trimmed, or null when it is not a plausible email (or longer than 254 characters). */
export function normalEmail(raw: string | null | undefined): string | null {
  const email = (raw ?? "").trim().toLowerCase();
  if (email.length === 0 || email.length > 254 || !EMAIL.test(email)) return null;
  return email;
}

/** Is this address on ADMIN_EMAILS (comma-separated, any case)? */
export function isAdmin(env: Env, email: string | null | undefined): boolean {
  const wanted = email?.trim().toLowerCase();
  return !!wanted && list(env.ADMIN_EMAILS).includes(wanted);
}

/** SIGNUPS: `open` lets anyone sign in; anything else (the default, `invite`) only admins and invited addresses. */
export function inviteOnly(env: Env): boolean {
  return env.SIGNUPS?.trim().toLowerCase() !== "open";
}

/** Which env list lets this address in regardless of the invites table: "admin", "allowed" (ALLOWED_EMAILS) or null. */
export function grantedBy(env: Env, email: string | null | undefined): "admin" | "allowed" | null {
  const wanted = email?.trim().toLowerCase();
  if (!wanted) return null;
  if (isAdmin(env, wanted)) return "admin";
  return list(env.ALLOWED_EMAILS).includes(wanted) ? "allowed" : null;
}

/** Allowed by the env alone: SIGNUPS=open, an admin, or ALLOWED_EMAILS. */
export function envAllowed(env: Env, email: string | null | undefined): boolean {
  if (!inviteOnly(env)) return true;
  const wanted = email?.trim().toLowerCase();
  if (!wanted) return false;
  return isAdmin(env, wanted) || list(env.ALLOWED_EMAILS).includes(wanted);
}

/**
 * May this address use the app? The env first (no database call for admins, ALLOWED_EMAILS or SIGNUPS=open), then the
 * invites table. Throws when the table cannot be read, so callers can tell "not invited" from "could not check".
 */
export async function mayUse(env: Env, email: string | null | undefined, book: OpenBook): Promise<boolean> {
  if (envAllowed(env, email)) return true;
  const wanted = normalEmail(email);
  if (!wanted) return false;
  const opened = book();
  return opened ? opened.invited(wanted) : false;
}

const fail = (what: string, error: { message: string } | null) => {
  if (error) throw new Error(`${what}: ${error.message}`);
};

type Row = Record<string, unknown>;
const USERS_PAGE = 1000;

export function supabaseInviteBook(db: SupabaseClient, opts: { now?: () => Date } = {}): InviteBook {
  const now = opts.now ?? (() => new Date());
  return {
    async invited(email) {
      const { data, error } = await db.from("invites").select("email_lower").eq("email_lower", email).maybeSingle();
      fail("Could not read the invite list", error);
      return data !== null;
    },
    async list() {
      const { data, error } = await db.from("invites").select("email_lower, note, cap_usd, invited_by, created_at").order("created_at", { ascending: false });
      fail("Could not read the invite list", error);
      return ((data as Row[] | null) ?? []).map((r) => ({
        email: String(r.email_lower),
        note: r.note === null || r.note === undefined ? null : String(r.note),
        capUsd: r.cap_usd === null || r.cap_usd === undefined ? null : Number(r.cap_usd),
        invitedBy: r.invited_by === null || r.invited_by === undefined ? null : String(r.invited_by),
        createdAt: String(r.created_at),
      }));
    },
    async add(invite) {
      const { error } = await db
        .from("invites")
        .upsert({ email_lower: invite.email, note: invite.note, cap_usd: invite.capUsd, invited_by: invite.invitedBy }, { onConflict: "email_lower" });
      fail("Could not save the invite", error);
    },
    async remove(email) {
      const { error } = await db.from("invites").delete().eq("email_lower", email);
      fail("Could not remove the invite", error);
    },
    async users() {
      const out: SignedUpUser[] = [];
      for (let page = 1; ; page++) {
        const { data, error } = await db.auth.admin.listUsers({ page, perPage: USERS_PAGE });
        fail("Could not list users", error);
        const batch = data?.users ?? [];
        for (const u of batch) {
          out.push({ id: u.id, email: u.email ?? "", createdAt: u.created_at, lastSignInAt: u.last_sign_in_at ?? null, spentUsd: 0 });
        }
        if (batch.length < USERS_PAGE) break;
      }
      const { data, error } = await db.from("spend").select("user_id, total_usd");
      fail("Could not read spend", error);
      const spent = new Map(((data as Row[] | null) ?? []).map((r) => [String(r.user_id), Number(r.total_usd)]));
      for (const u of out) {
        const v = spent.get(u.id);
        u.spentUsd = v !== undefined && Number.isFinite(v) ? v : 0;
      }
      return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async dropIfUnused(uid) {
      // Only an account made moments ago (by the refused sign-in itself); never an older one, even if it is empty.
      const found = await db.auth.admin.getUserById(uid);
      fail("Could not read the account", found.error);
      const created = Date.parse(found.data?.user?.created_at ?? "");
      if (!Number.isFinite(created) || now().getTime() - created > FRESH_ACCOUNT_MS) return false;
      for (const table of ["courses", "jobs"]) {
        const { data, error } = await db.from(table).select("id").eq("user_id", uid).limit(1);
        fail(`Could not check ${table}`, error);
        if ((data?.length ?? 0) > 0) return false;
      }
      // Keep any spend under the email hash first (the spend row goes with the user), so the cap cannot be reset.
      const ledger = await db.rpc("record_spend_ledger", { u: uid });
      fail("Could not keep the spend total", ledger.error);
      const { error } = await db.auth.admin.deleteUser(uid);
      fail("Could not delete the account", error);
      return true;
    },
  };
}

/** PostgREST's "function not found" (PGRST202) and Postgres's undefined_function (42883). */
const MISSING_FUNCTION = new Set(["PGRST202", "42883"]);

/** A user's invite cap override (invite_cap_for_user, service role): a positive number, or null when none is set. */
export async function inviteCap(db: Pick<SupabaseClient, "rpc">, uid: string): Promise<number | null> {
  const { data, error } = await db.rpc("invite_cap_for_user", { u: uid });
  // 0002 not applied yet: no override, so paid steps keep the default cap instead of failing.
  if (error && MISSING_FUNCTION.has((error as { code?: string }).code ?? "")) return null;
  fail("Could not read the invite's spend cap", error);
  const n = data === null || data === undefined ? NaN : Number(data);
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_CAP_USD) : null;
}

/** The service client from the env; null when SUPABASE_KEY is not set. */
export function serviceFromEnv(env: Env): SupabaseClient | null {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = env.SUPABASE_KEY?.trim();
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** The real book on the service client, or null without SUPABASE_KEY (then only admins and ALLOWED_EMAILS get in). */
export function envInviteBook(env: Env): OpenBook {
  return () => {
    const db = serviceFromEnv(env);
    return db ? supabaseInviteBook(db) : null;
  };
}
