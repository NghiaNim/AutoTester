import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import QRCode from "qrcode";
import { SubmitPages } from "@/components/submit-pages";
import { accessToken } from "@/lib/app/access";
import { courseIdFromPageParam } from "@/lib/app/course-page";
import { LAN_HOST_ENV, PORT_ENV } from "@/lib/app/gate";
import { pageStore } from "@/lib/app/store";
import { phoneLink, viewerIsLocal } from "@/lib/app/submit";

// Unknown course or mock: the not-found screen (HTTP 200 in production builds; see DECISIONS.md).
export const instant = false;

/** The QR code and link for opening this page on a phone: only for a viewer on this computer, so the token never shows on a phone. */
async function phone(id: string, n: number): Promise<{ link: string; svg: string } | null> {
  if (!viewerIsLocal(await headers())) return null;
  const lanHost = process.env[LAN_HOST_ENV] || null;
  if (!lanHost) return null;
  const link = phoneLink({ local: true, lanHost, port: Number(process.env[PORT_ENV] ?? process.env.PORT ?? 3000), token: await accessToken(process.cwd()), course: id, n });
  if (!link) return null;
  return { link, svg: await QRCode.toString(link, { type: "svg", errorCorrectionLevel: "M", margin: 2 }) };
}

/** Phone-first: photograph or choose the answer pages, see the free page checklist, then read and grade (paid). */
export default async function SubmitScreen({ params }: { params: Promise<{ course: string; n: string }> }) {
  const { course, n } = await params;
  await connection();
  const id = courseIdFromPageParam(course);
  const store = pageStore();
  const page = await store.submitPage(id, n);
  if (!page) notFound();
  const cap = await store.spendCap();
  // The phone link carries the local access token; hosted, the phone simply signs in.
  const qr = store.mode === "local" ? await phone(id, page.n) : null;
  return (
    <main className="mx-auto w-full max-w-xl px-4 py-6">
      <Link href={`/c/${encodeURIComponent(id)}/m/${page.n}`} className="text-sm text-blue-700 hover:underline dark:text-blue-400">
        ← Mock {page.n}
      </Link>
      <h1 className="mt-3 text-2xl font-semibold">Submit pages</h1>
      {page.title && <p className="mt-1 opacity-75">{page.title}</p>}
      {qr && (
        <details className="mt-4 rounded-lg border border-black/10 p-3 dark:border-white/15">
          <summary className="cursor-pointer font-medium">Open this page on your phone</summary>
          <div className="mt-3 flex flex-col items-center gap-2">
            {/* The SVG comes from the qrcode package, made from our own link. */}
            <div className="w-56 bg-white p-2" dangerouslySetInnerHTML={{ __html: qr.svg }} />
            <p className="break-all text-center text-sm">
              Scan it with the phone&apos;s camera (same Wi-Fi), or open: <span className="font-mono">{qr.link}</span>
            </p>
          </div>
        </details>
      )}
      <SubmitPages course={id} n={page.n} checklist={page.checklist} read={page.read} stale={page.stale} graded={page.graded} graded_current={page.graded_current} job={page.job} cap={cap} direct={store.mode === "hosted"} />
    </main>
  );
}
