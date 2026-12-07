import Link from "next/link";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-4 px-4 py-16">
      <h1 className="text-3xl font-semibold tracking-tight">Mock Test Studio</h1>
      <p className="text-base leading-7 opacity-80">
        Turns your past tests and new study materials into printable, timed mock tests, then grades the
        handwritten result.
      </p>
      <Link href="/learn" className="self-start rounded-md bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700">
        Learn from your slides
      </Link>
      <p className="text-sm leading-6 opacity-60">
        The pipeline and its evals are being built first. The screens arrive in milestone M6; see PROGRESS.md.
      </p>
    </main>
  );
}
