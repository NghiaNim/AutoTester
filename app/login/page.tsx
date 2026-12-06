import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { googleEnabled, isHosted, safeNext } from "@/lib/app/auth";

/** Fixed messages by code: the address can pick one but never put its own words on the page. */
const ERRORS: Record<string, string> = {
  email: "Enter a valid email address.",
  send: "The sign-in email could not be sent just now. Wait a minute and try again.",
  link: "That sign-in link has expired or was already used. Ask for a new one below.",
  google: "Google sign-in could not start. Try again, or use an email link.",
  config: "Sign-in is not set up on this server yet (NEXT_PUBLIC_SITE_URL is missing).",
  invite: "This app is invite-only for now. Ask the owner for an invite.",
  check: "Your invite could not be checked just now. Try again in a moment.",
};

const field = "w-full rounded border border-black/20 px-3 py-2 dark:border-white/25 dark:bg-transparent";
const button = "rounded bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500";

type Search = Promise<Record<string, string | string[] | undefined>>;

export default function LoginScreen({ searchParams }: { searchParams: Search }) {
  return (
    <main className="mx-auto w-full max-w-md px-4 py-8 sm:py-12">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Sign in</h1>
      <Suspense fallback={null}>
        <Login searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function Login({ searchParams }: { searchParams: Search }) {
  await connection();
  if (!isHosted(process.env)) {
    return (
      <p className="mt-6 leading-7">
        This copy of the app runs on your own computer, so there is nothing to sign in to.{" "}
        <Link href="/" className="text-blue-700 hover:underline dark:text-blue-400">
          Go to your courses
        </Link>
        .
      </p>
    );
  }
  const params = await searchParams;
  const next = safeNext(one(params.next));
  const error = ERRORS[one(params.error) ?? ""];
  const sent = one(params.sent) === "1";
  return (
    <div className="mt-6 flex flex-col gap-6">
      {error && (
        <p role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
          {error}
        </p>
      )}
      {sent ? (
        <p role="status" className="rounded border border-green-300 bg-green-50 p-3 leading-7 text-green-900 dark:border-green-800 dark:bg-green-950 dark:text-green-200">
          Check your email for a sign-in link. Open it in this browser. You can close this tab.
        </p>
      ) : null}
      <form action="/auth/login" method="post" className="flex flex-col gap-3">
        <input type="hidden" name="next" value={next} />
        <label htmlFor="email" className="font-medium">
          Email
        </label>
        <input id="email" name="email" type="email" autoComplete="email" required className={field} />
        <button type="submit" className={button}>
          {sent ? "Send another link" : "Email me a sign-in link"}
        </button>
      </form>
      {googleEnabled(process.env) && (
        <form action="/auth/google" method="post">
          <input type="hidden" name="next" value={next} />
          <button type="submit" className="w-full rounded border border-black/20 px-4 py-2 font-medium hover:bg-black/5 dark:border-white/25 dark:hover:bg-white/10">
            Continue with Google
          </button>
        </form>
      )}
    </div>
  );
}
