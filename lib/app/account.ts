import "server-only";
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { foreignPost, isHosted, redirect, requestJar, signedOutError, supabaseAuth, supabasePublicEnv } from "@/lib/app/auth";
import type { MakeAuth } from "@/lib/app/auth";
import type { HostedContext } from "@/lib/app/store/supabase";

/**
 * The hosted account page and "delete my data". Deleting goes, in order: cancel the user's queued jobs (no worker has
 * them yet) and refuse while one is running; remove every Storage object under `<user id>/`; keep the user's spend in the
 * spend ledger (by email hash, so signing up again does not reset the cap) and delete the user's rows; ask the worker to
 * remove its cached answers for the user (a delete_requests row it drains, since only the worker can reach
 * CALL_CACHE_DIR); delete the auth user; sign this browser out.
 * Every step can be repeated, so a failure part-way leaves the account in place and the user can simply try again.
 */

type Env = Record<string, string | undefined>;

const BUCKET = "courses";
const PAGE = 1000;
const REMOVE_BATCH = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The word the user types to confirm. */
export const CONFIRM_WORD = "delete";
export const DELETED_PATH = "/auth/deleted";

/** The service-side steps of deleting one user's data. The real one runs on the service client; tests pass a fake. */
export interface AccountAdmin {
  /** Stops the user's queued jobs (queued -> stopped; a worker has not claimed them). Returns how many. */
  cancelQueued(uid: string): Promise<number>;
  /** Does the user have a running job? */
  runningJob(uid: string): Promise<boolean>;
  /** Every Storage object name under `<uid>/` in the courses bucket. */
  listObjects(uid: string): Promise<string[]>;
  removeObjects(names: string[]): Promise<void>;
  /** Records the user's spend in the spend ledger, then deletes their attempts, jobs, courses, upload signs and spend rows. */
  deleteRows(uid: string): Promise<void>;
  /** Inserts a delete_requests row: the worker removes CALL_CACHE_DIR/<uid>/. */
  requestCacheDelete(uid: string): Promise<void>;
  deleteAuthUser(uid: string): Promise<void>;
}

const fail = (what: string, error: { message: string } | null) => {
  if (error) throw new Error(`${what}: ${error.message}`);
};

export function supabaseAccountAdmin(db: SupabaseClient): AccountAdmin {
  const bucket = () => db.storage.from(BUCKET);
  /** Storage lists one folder level at a time, in pages; folders come back without an id. */
  async function walk(folder: string): Promise<string[]> {
    const out: string[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await bucket().list(folder, { limit: PAGE, offset, sortBy: { column: "name", order: "asc" } });
      fail(`Could not list ${folder}`, error);
      for (const item of data ?? []) {
        const name = `${folder}/${item.name}`;
        if (item.id === null) out.push(...(await walk(name)));
        else out.push(name);
      }
      if (!data || data.length < PAGE) return out;
    }
  }
  return {
    async cancelQueued(uid) {
      const { data, error } = await db
        .from("jobs")
        .update({ status: "stopped", error: "Cancelled: you deleted your data.", finished_at: new Date().toISOString() })
        .eq("user_id", uid)
        .eq("status", "queued")
        .select("id");
      fail("Could not cancel your queued jobs", error);
      return data?.length ?? 0;
    },
    async runningJob(uid) {
      const { data, error } = await db.from("jobs").select("id").eq("user_id", uid).eq("status", "running").limit(1);
      fail("Could not check your jobs", error);
      return (data?.length ?? 0) > 0;
    },
    listObjects: (uid) => walk(uid),
    async removeObjects(names) {
      const { error } = await bucket().remove(names);
      fail("Could not delete your files", error);
    },
    async deleteRows(uid) {
      // The spend outlives the account (spend_ledger, by email hash), so deleting cannot reset the per-user cap.
      const ledger = await db.rpc("record_spend_ledger", { u: uid });
      fail("Could not keep your spend total", ledger.error);
      // Courses cascade to jobs and attempts; deleting those first as well keeps this correct even without the cascade.
      for (const table of ["attempts", "jobs", "courses", "upload_signs", "spend"]) {
        const { error } = await db.from(table).delete().eq("user_id", uid);
        fail(`Could not delete your ${table}`, error);
      }
    },
    async requestCacheDelete(uid) {
      const { error } = await db.from("delete_requests").insert({ user_id: uid });
      fail("Could not ask the worker to delete your cached answers", error);
    },
    async deleteAuthUser(uid) {
      const { error } = await db.auth.admin.deleteUser(uid);
      fail("Could not delete your account", error);
    },
  };
}

/** The service-role admin from the env (server only); throws when SUPABASE_KEY is missing. */
function envAdmin(env: Env): AccountAdmin {
  const { url } = supabasePublicEnv(env);
  const key = env.SUPABASE_KEY?.trim();
  if (!key) throw new Error("STUDY_MODE=hosted needs SUPABASE_KEY (the service key, server only) to delete data.");
  return supabaseAccountAdmin(createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }));
}

export type AccountDeps = { env?: Env; makeAuth?: MakeAuth; admin?: () => AccountAdmin };

const text = (body: string, status: number) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function confirmField(request: Request): Promise<string> {
  try {
    const value = (await request.formData()).get("confirm");
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

/** Only names under `<uid>/` with no `.` or `..` segment: nothing another user owns can be removed, whatever a listing returns. */
function ownObject(uid: string, name: string): boolean {
  if (!name.startsWith(`${uid}/`)) return false;
  return name.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/**
 * POST /api/account/delete (form: confirm). Hosted only. The session is verified with Supabase Auth (getUser) before the
 * service key is used, and every service step is scoped to that user's id.
 */
export async function deleteDataRoute(request: Request, deps: AccountDeps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  if (!isHosted(env)) return text("Not found.\n", 404);
  const refused = foreignPost(request);
  if (refused) return refused;

  const jar = requestJar(request);
  const auth = (deps.makeAuth ?? supabaseAuth(env))(jar);
  let uid: string;
  try {
    const { data, error } = await auth.getUser();
    if (error && !signedOutError(error)) return text("Your sign-in could not be checked just now. Try again in a moment.\n", 503);
    if (!data.user?.id) return text("Sign in first.\n", 401);
    uid = data.user.id;
  } catch {
    return text("Your sign-in could not be checked just now. Try again in a moment.\n", 503);
  }
  if (!UUID.test(uid)) return text("Your account id is not valid.\n", 400);

  if ((await confirmField(request)).trim().toLowerCase() !== CONFIRM_WORD) return redirect("/account?error=confirm", jar);

  try {
    const admin = (deps.admin ?? (() => envAdmin(env)))();
    await admin.cancelQueued(uid);
    if (await admin.runningJob(uid)) return text("A job is still running. Wait for it to finish, then delete your data.\n", 409);
    const names = (await admin.listObjects(uid)).filter((n) => ownObject(uid, n));
    for (let i = 0; i < names.length; i += REMOVE_BATCH) await admin.removeObjects(names.slice(i, i + REMOVE_BATCH));
    await admin.deleteRows(uid);
    await admin.requestCacheDelete(uid);
    await admin.deleteAuthUser(uid);
  } catch (e) {
    return text(`Not everything could be deleted: ${message(e)}. Your account is still there; go back and try again.\n`, 500);
  }
  // The user no longer exists, so a global sign-out would fail at Auth: clear this browser's session cookies only.
  try {
    await auth.signOut({ scope: "local" });
  } catch {
    // Cookies are cleared locally before the call to Auth.
  }
  return redirect(DELETED_PATH, jar);
}

export type AccountPage = {
  email: string;
  spentUsd: number;
  capUsd: number;
  courses: { id: string; name: string }[];
  /** A job is running, so deleting is refused until it ends (queued jobs are cancelled when deleting). */
  busy: boolean;
};

/** What the account page shows, read as the user (RLS). Null when no one is signed in; throws when Supabase cannot be read. */
export async function accountPage(ctx: HostedContext): Promise<AccountPage | null> {
  const db = ctx.userDb();
  const { data, error } = await db.auth.getUser();
  if (error) {
    if (signedOutError(error)) return null;
    throw new Error(`Supabase auth: ${error.message}`);
  }
  const user = data.user;
  if (!user?.id) return null;
  const uid = user.id;

  const spend = await db.from("spend").select("total_usd").eq("user_id", uid).limit(1);
  fail("Could not read your spend", spend.error);
  const courses = await db.from("courses").select("id, name, user_id").eq("user_id", uid).order("name", { ascending: true });
  fail("Could not list your courses", courses.error);
  const jobs = await db.from("jobs").select("id").eq("user_id", uid).eq("status", "running").limit(1);
  fail("Could not check your jobs", jobs.error);

  const spentRow = (spend.data as { total_usd: unknown }[] | null)?.[0];
  const spentUsd = spentRow ? Number(spentRow.total_usd) : 0;
  return {
    email: user.email ?? "",
    spentUsd: Number.isFinite(spentUsd) ? spentUsd : 0,
    capUsd: ctx.userCapFor ? await ctx.userCapFor(uid) : ctx.userCapUsd,
    courses: ((courses.data as { id: unknown; name: unknown; user_id: unknown }[] | null) ?? [])
      .filter((r) => r.user_id === uid)
      .map((r) => ({ id: String(r.id), name: String(r.name) })),
    busy: (jobs.data?.length ?? 0) > 0,
  };
}
