import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { MAX_CAP_USD, adminPage } from "@/lib/app/admin";
import { isHosted, supabaseAuth } from "@/lib/app/auth";
import { isAdmin, verifiedEmail } from "@/lib/app/invites";

type Search = Promise<Record<string, string | string[] | undefined>>;

const link = "text-blue-700 hover:underline dark:text-blue-400";
const field = "rounded border border-black/20 px-3 py-2 dark:border-white/25 dark:bg-transparent";
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Fixed messages by code: the address can pick one but never put its own words on the page. */
const ERRORS: Record<string, string> = {
  email: "Enter a valid email address.",
  cap: `The spend cap must be a number above 0 and at most $${MAX_CAP_USD}.`,
};
const DONE: Record<string, string> = {
  added: "Invite saved.",
  removed: "Invite removed. That person is signed out on their next visit.",
  removed_env: "Invite removed. ADMIN_EMAILS or ALLOWED_EMAILS still lets that address in, so they stay signed in.",
};
const GRANT: Record<"admin" | "allowed", string> = { admin: "admin (ADMIN_EMAILS)", allowed: "on ALLOWED_EMAILS" };

/** The signed-in email, checked with Supabase Auth (not the raw cookie); null when signed out or Auth cannot be reached. */
async function signedInEmail(): Promise<string | null> {
  const jar = await cookies();
  try {
    const auth = supabaseAuth()({ getAll: () => jar.getAll().map((c) => ({ name: c.name, value: c.value })), setAll: () => undefined });
    const { data } = await auth.getUser();
    return verifiedEmail(data.user);
  } catch {
    return null;
  }
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "never");

export default function AdminScreen({ searchParams }: { searchParams: Search }) {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-12">
      <p className="text-sm">
        <Link href="/" className={link}>
          ← Your courses
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">Admin</h1>
      <Suspense fallback={<p className="mt-6 opacity-70">Reading the invite list…</p>}>
        <Admin searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Admin({ searchParams }: { searchParams: Search }) {
  await connection();
  // proxy.ts already answers 404 to anyone but an admin; this is the same check again at the page.
  if (!isHosted(process.env)) notFound();
  const email = await signedInEmail();
  if (!isAdmin(process.env, email)) notFound();
  const page = await adminPage(process.env, email);
  if (!page) notFound();
  const params = await searchParams;
  const error = ERRORS[one(params.error) ?? ""];
  const done = DONE[one(params.ok) ?? ""];
  const sample = page.invites[0]?.email ?? "their@email.com";
  return (
    <div className="mt-6 flex flex-col gap-8">
      {error && (
        <p role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="rounded border border-green-300 bg-green-50 p-3 text-green-900 dark:border-green-800 dark:bg-green-950 dark:text-green-200">
          {done}
        </p>
      )}

      <section>
        <h2 className="text-lg font-semibold">Invite someone</h2>
        <p className="mt-1 text-sm opacity-75">Only invited addresses (and admins) can sign in. Leave the cap empty to use the default spend cap.</p>
        <form action="/api/admin/invites" method="post" className="mt-3 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
          <label className="flex flex-1 flex-col gap-1">
            <span>Email</span>
            <input name="email" type="email" required autoComplete="off" className={field} />
          </label>
          <label className="flex flex-1 flex-col gap-1">
            <span>Note (optional)</span>
            <input name="note" maxLength={200} autoComplete="off" className={field} />
          </label>
          <label className="flex w-full flex-col gap-1 sm:w-32">
            <span>Cap, USD (optional)</span>
            <input name="cap" inputMode="decimal" autoComplete="off" className={field} />
          </label>
          <button type="submit" className="rounded bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500">
            Add invite
          </button>
        </form>
      </section>

      <section>
        <h2 className="text-lg font-semibold">Invite message</h2>
        <p className="mt-1 text-sm opacity-75">Copy this and send it yourself; the app sends no invite email.</p>
        <textarea readOnly rows={2} className={`${field} mt-2 w-full font-mono text-sm`} value={page.message(sample)} />
      </section>

      <section>
        <h2 className="text-lg font-semibold">Invites ({page.invites.length})</h2>
        {page.invites.length === 0 ? (
          <p className="mt-2 opacity-75">No invites yet.</p>
        ) : (
          <ul className="mt-2 flex flex-col divide-y divide-black/10 dark:divide-white/15">
            {page.invites.map((i) => (
              <li key={i.email} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="font-medium break-all">{i.email}</p>
                  <p className="text-sm opacity-75">
                    Added {day(i.createdAt)}
                    {i.capUsd !== null && <> · cap ${i.capUsd.toFixed(2)}</>}
                    {i.note && <> · {i.note}</>}
                  </p>
                  {page.grantedBy(i.email) && (
                    <p className="text-sm opacity-75">
                      Also {GRANT[page.grantedBy(i.email)!]}: removing this invite does not sign them out.
                    </p>
                  )}
                </div>
                <form action="/api/admin/invites/remove" method="post">
                  <input type="hidden" name="email" value={i.email} />
                  <button type="submit" className="rounded border border-black/20 px-3 py-1.5 text-sm hover:bg-black/5 dark:border-white/25 dark:hover:bg-white/10">
                    Remove
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="text-lg font-semibold">Signed-up users ({page.users.length})</h2>
        {page.users.length === 0 ? (
          <p className="mt-2 opacity-75">Nobody has signed up yet.</p>
        ) : (
          <ul className="mt-2 flex flex-col divide-y divide-black/10 dark:divide-white/15">
            {page.users.map((u) => (
              <li key={u.id} className="py-2">
                <p className="font-medium break-all">
                  {u.email || u.id}
                  {page.grantedBy(u.email) && <span className="ml-2 text-sm font-normal opacity-75">{GRANT[page.grantedBy(u.email)!]}</span>}
                </p>
                <p className="text-sm opacity-75">
                  Joined {day(u.createdAt)} · last sign-in {day(u.lastSignInAt)} · spent ${u.spentUsd.toFixed(2)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
