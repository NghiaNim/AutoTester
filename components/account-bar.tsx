import { cookies } from "next/headers";
import { connection } from "next/server";
import Link from "next/link";
import { isHosted, supabaseAuth } from "@/lib/app/auth";
import { isAdmin, verifiedEmail } from "@/lib/app/invites";

/** The signed-in email (from Supabase Auth, not the raw cookie), or null. A page render cannot write cookies; proxy.ts refreshes them. */
async function signedInEmail(): Promise<{ shown: string; admin: boolean } | null> {
  const jar = await cookies();
  try {
    const auth = supabaseAuth()({ getAll: () => jar.getAll().map((c) => ({ name: c.name, value: c.value })), setAll: () => undefined });
    const { data } = await auth.getUser();
    if (!data.user) return null;
    // The Admin link only for a confirmed admin address (the same rule as /admin itself).
    return { shown: data.user.email ?? "Signed in", admin: isAdmin(process.env, verifiedEmail(data.user)) };
  } catch {
    return null;
  }
}

/** Hosted mode: a strip with the signed-in email and Sign out. Local mode (no sign-in): nothing. */
export async function AccountBar() {
  await connection();
  if (!isHosted(process.env)) return null;
  const user = await signedInEmail();
  if (!user) return null;
  return (
    <header className="border-b border-black/10 dark:border-white/15">
      <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-end gap-3 px-4 py-2 text-sm">
        <span className="min-w-0 truncate opacity-80">{user.shown}</span>
        {user.admin && (
          <Link href="/admin" className="text-blue-700 hover:underline dark:text-blue-400">
            Admin
          </Link>
        )}
        <form action="/auth/sign-out" method="post">
          <button type="submit" className="rounded border border-black/15 px-2 py-1 hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10">
            Sign out
          </button>
        </form>
      </div>
    </header>
  );
}
