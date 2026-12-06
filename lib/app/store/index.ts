import "server-only";
import { createServerClient, parseCookieHeader } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { appEnv } from "@/lib/app/actions";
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

/**
 * The real hosted context for one request, from its cookies. The user client carries the session (anon key + the
 * user's JWT), so RLS applies; the service client is made only when a server-written row is needed. Refreshed session
 * cookies are not written back here: login and session refresh come with H3.
 */
function hostedContext(readCookies: () => Cookie[] | Promise<Cookie[]>, env: Env = process.env): HostedContext {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anon = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !anon) throw new Error("STUDY_MODE=hosted needs NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.");
  let user: SupabaseClient | null = null;
  let service: SupabaseClient | null = null;
  const userDb = () => (user ??= createServerClient(url, anon, { cookies: { getAll: async () => readCookies(), setAll: () => undefined } }) as unknown as SupabaseClient);
  return {
    userDb,
    serviceDb: () => {
      const key = env.SUPABASE_KEY?.trim();
      if (!key) throw new Error("STUDY_MODE=hosted needs SUPABASE_KEY (the service key, server only) to save jobs and attempts.");
      return (service ??= createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }));
    },
    // No session, or a token Supabase rejects, is "not signed in" (401); any other failure means the session could not be checked (503).
    getUser: async () => {
      const { data, error } = await userDb().auth.getUser();
      if (error) {
        if (error.name === "AuthSessionMissingError" || error.status === 401 || error.status === 403) return null;
        throw new Error(`Supabase auth: ${error.message}`);
      }
      return data.user?.id ?? null;
    },
    userCapUsd: positive(env, "USER_SPEND_CAP_USD", 5),
    jobCapUsd: positive(env, "JOB_SPEND_CAP_USD", 2),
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
