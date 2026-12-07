import Link from "next/link";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { CONFIRM_WORD, accountPage } from "@/lib/app/account";
import { isHosted } from "@/lib/app/auth";
import { hostedContext } from "@/lib/app/store";

type Search = Promise<Record<string, string | string[] | undefined>>;

const link = "text-blue-700 hover:underline dark:text-blue-400";
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default function AccountScreen({ searchParams }: { searchParams: Search }) {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-12">
      <p className="text-sm">
        <Link href="/" className={link}>
          ← Your courses
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">Account</h1>
      <Suspense fallback={<p className="mt-6 opacity-70">Reading your account…</p>}>
        <Account searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Account({ searchParams }: { searchParams: Search }) {
  await connection();
  if (!isHosted(process.env)) {
    return <p className="mt-6 leading-7">This copy of the app runs on your own computer, so there is no account. Your courses are folders on this computer.</p>;
  }
  const page = await accountPage(hostedContext(async () => (await cookies()).getAll().map((c) => ({ name: c.name, value: c.value }))));
  if (!page) {
    return (
      <p className="mt-6 leading-7">
        <Link href="/login?next=%2Faccount" className={link}>
          Sign in
        </Link>{" "}
        to see your account.
      </p>
    );
  }
  const confirmError = one((await searchParams).error) === "confirm";
  return (
    <div className="mt-6 flex flex-col gap-8">
      <section className="flex flex-col gap-1 leading-7">
        <p>
          Signed in as <span className="font-medium break-all">{page.email}</span>
        </p>
        <p>
          Spent so far: <span className="font-medium">${page.spentUsd.toFixed(2)}</span> of your ${page.capUsd.toFixed(2)} spend cap
        </p>
        <form action="/auth/sign-out" method="post" className="mt-2">
          <button type="submit" className="rounded border border-black/20 px-3 py-1.5 text-sm hover:bg-black/5 dark:border-white/25 dark:hover:bg-white/10">
            Sign out
          </button>
        </form>
      </section>

      <section>
        <h2 className="text-lg font-semibold">Your courses</h2>
        {page.courses.length === 0 ? (
          <p className="mt-2 opacity-75">No courses yet.</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-1">
            {page.courses.map((c) => (
              <li key={c.id}>
                <Link href={`/c/${encodeURIComponent(c.id)}`} className={link}>
                  {c.name}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-lg border border-red-300 p-4 dark:border-red-800">
        <h2 className="text-lg font-semibold">Delete my data</h2>
        <p className="mt-2 leading-7">
          Deletes your courses, uploaded files, mocks, results and cached answers, then your account, and cancels any job still waiting
          to start. This cannot be undone. The amount you have spent is kept under a one-way hash of your email, so the spending limit
          carries over if you sign up again.
        </p>
        {confirmError && (
          <p role="alert" className="mt-3 rounded border border-red-300 bg-red-50 p-3 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
            Type the word {CONFIRM_WORD} to confirm.
          </p>
        )}
        {page.busy ? (
          <p role="status" className="mt-3 leading-7">
            A job is running. Wait for it to finish, then come back to delete your data.
          </p>
        ) : (
          <form action="/api/account/delete" method="post" className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="flex flex-1 flex-col gap-1">
              <span>
                Type <span className="font-mono font-medium">{CONFIRM_WORD}</span> to confirm
              </span>
              <input
                name="confirm"
                required
                autoComplete="off"
                className="rounded border border-black/20 px-3 py-2 dark:border-white/25 dark:bg-transparent"
              />
            </label>
            <button type="submit" className="rounded bg-red-700 px-4 py-2 font-medium text-white hover:bg-red-800 dark:bg-red-600 dark:hover:bg-red-500">
              Delete my data
            </button>
          </form>
        )}
      </section>
    </div>
  );
}
