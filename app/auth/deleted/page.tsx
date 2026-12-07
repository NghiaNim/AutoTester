import Link from "next/link";

/** Where "delete my data" ends. Under /auth/ so it opens without a session (the account no longer exists). */
export default function DeletedScreen() {
  return (
    <main className="mx-auto w-full max-w-md px-4 py-8 sm:py-12">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Your data is deleted</h1>
      <p className="mt-6 leading-7">
        Your courses, files, mocks, results and account are gone, and you are signed out. Cached answers on the worker are removed within a
        minute.
      </p>
      <p className="mt-4 leading-7">
        <Link href="/login" className="text-blue-700 hover:underline dark:text-blue-400">
          Sign in again
        </Link>{" "}
        to start fresh.
      </p>
    </main>
  );
}
