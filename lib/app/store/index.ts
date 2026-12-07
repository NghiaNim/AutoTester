import "server-only";
import { createServerClient, parseCookieHeader } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { appEnv } from "@/lib/app/actions";
import { signedOutError, supabasePublicEnv } from "@/lib/app/auth";
import type { CookieJar, CookieToSet } from "@/lib/app/auth";
import { inviteCap } from "@/lib/app/invites";
import { DEFAULT_MAX_CALL_USD } from "@/lib/app/spend-rule";
import { folderStore } from "@/lib/app/store/folder";
import { supabaseStore } from "@/lib/app/store/supabase";
import type { HostedContext } from "@/lib/app/store/supabase";
import { studyMode } from "@/lib/app/store/types";
import type { CourseStore } from "@/lib/app/store/types";

type Cookie = { name: string; value: string };
type Env = Record<string, string | undefined>;

function positive(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  const value = raw === undefined || raw.trim() === "" ? fallback : Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number, got "${raw}"`);
  return value;
}

type CookieWriter = (cookies: CookieToSet[]) => void | Promise<void>;
type HostedDeps = {
  /** The user client over a cookie jar (tests pass a fake). Default: @supabase/ssr's server client. */
  userClient?: (jar: CookieJar) => SupabaseClient;
  /** Where refreshed session cookies go. Default: next/headers cookies(), which can write only in a route handler. */
  writeCookies?: CookieWriter;
};

/** Writes refreshed session cookies in a route handler. A server component cannot set cookies; there proxy.ts has already refreshed them. */
async function nextCookieWriter(list: CookieToSet[]): Promise<void> {
  try {
    const jar = await cookies();
    for (const c of list) jar.set(c.name, c.value, c.options);
  } catch {
    // Rendering a page: cookies are read-only here, and proxy.ts wrote the refreshed ones on this request's response.
  }
}

/**
 * The real hosted context for one request, from its cookies. The user client carries the session (anon key + the
 * user's JWT), so RLS applies; the service client is made only when a server-written row is needed. A session refreshed
 * here (proxy.ts normally refreshes it first) is written back through `writeCookies`.
 */
export function hostedContext(readCookies: () => Cookie[] | Promise<Cookie[]>, env: Env = process.env, deps: HostedDeps = {}): HostedContext {
  const { url, anon } = supabasePublicEnv(env);
  const write = deps.writeCookies ?? nextCookieWriter;
  let user: SupabaseClient | null = null;
  let service: SupabaseClient | null = null;
  const pending: Promise<void>[] = [];
  const jar = {
    getAll: readCookies,
    setAll: (list: CookieToSet[]) => {
      pending.push(Promise.resolve(write(list)));
    },
  } as unknown as CookieJar;
  const makeUser = deps.userClient ?? ((j: CookieJar) => createServerClient(url, anon, { cookies: j }) as unknown as SupabaseClient);
  const userDb = () => (user ??= makeUser(jar));
  const serviceDb = () => {
    const key = env.SUPABASE_KEY?.trim();
    if (!key) throw new Error("STUDY_MODE=hosted needs SUPABASE_KEY (the service key, server only) to save jobs and attempts.");
    return (service ??= createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }));
  };
  const userCapUsd = positive(env, "USER_SPEND_CAP_USD", 5);
  return {
    userDb,
    serviceDb,
    // An invite's cap override (supabase/migrations/0002_invites.sql) replaces USER_SPEND_CAP_USD, as in the worker.
    userCapFor: async (uid) => (await inviteCap(serviceDb(), uid)) ?? userCapUsd,
    // No session, or a token Supabase rejects (400/401/403: missing, expired, revoked), is "not signed in" (401); any other
    // failure means the session could not be checked (503).
    getUser: async () => {
      const { data, error } = await userDb().auth.getUser();
      await Promise.all(pending.splice(0));
      if (error) {
        if (signedOutError(error)) return null;
        throw new Error(`Supabase auth: ${error.message}`);
      }
      return data.user?.id ?? null;
    },
    userCapUsd,
    jobCapUsd: positive(env, "JOB_SPEND_CAP_USD", 2),
    maxCallUsd: positive(env, "MAX_CALL_USD", DEFAULT_MAX_CALL_USD),
  };
}

function store(readCookies: () => Cookie[] | Promise<Cookie[]>): CourseStore {
  const mode = studyMode(process.env);
  if (mode.error !== null) throw new Error(mode.error);
  if (mode.data === "local") return folderStore({ ...appEnv(), capRoot: process.cwd() });
  return supabaseStore(hostedContext(readCookies));
}

/** The store for an API route: chosen by STUDY_MODE; hosted, it acts as the user whose session cookies came with the request. */
export function storeFor(request: Request): CourseStore {
  return store(() => parseCookieHeader(request.headers.get("cookie") ?? "").map((c) => ({ name: c.name, value: c.value ?? "" })));
}

/** The store for a screen (server component): as storeFor, with the cookies of the page request. */
export function pageStore(): CourseStore {
  return store(async () => (await cookies()).getAll().map((c) => ({ name: c.name, value: c.value })));
}
