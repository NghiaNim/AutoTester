import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import type { Browser, HTTPRequest } from "puppeteer-core";
import { withChrome } from "@/lib/render/chrome";
import { Result, err, ok } from "@/lib/utils/result";

/** Long edge of a rendered page, in pixels: about 150 dpi on a letter page, enough for slide and lecture text. */
const MAX_EDGE_PX = 1650;
const SCALE = 150 / 72;

/** A made-up origin whose requests are answered from pdfjs-dist on disk; nothing leaves the machine. */
const ORIGIN = "http://pdfjs.invalid";

/** pdfjs-dist's folder. Inside a Next.js server bundle require.resolve gives a module id, not a path; there the app runs from the package root. */
function pdfjsDir(): string {
  const resolved: unknown = createRequire(import.meta.url).resolve("pdfjs-dist/package.json");
  return typeof resolved === "string" ? path.dirname(resolved) : path.join(process.cwd(), "node_modules", "pdfjs-dist");
}

const TYPES: Record<string, string> = { ".mjs": "text/javascript", ".js": "text/javascript", ".html": "text/html", ".wasm": "application/wasm", ".json": "application/json" };

// Runs in the page. pdf.js renders on the main thread (its worker module is loaded into the page as `pdfjsWorker`), so
// every file it asks for is a page request answered below.
const RENDER = `async ([maxPages, scale, maxEdge]) => {
  const pdfjs = await import("${ORIGIN}/build/pdf.min.mjs");
  globalThis.pdfjsWorker = await import("${ORIGIN}/build/pdf.worker.min.mjs");
  const task = pdfjs.getDocument({
    url: "${ORIGIN}/input.pdf",
    standardFontDataUrl: "${ORIGIN}/standard_fonts/",
    cMapUrl: "${ORIGIN}/cmaps/",
    cMapPacked: true,
    wasmUrl: "${ORIGIN}/wasm/",
    iccUrl: "${ORIGIN}/iccs/",
    isEvalSupported: false,
  });
  const doc = await task.promise;
  const pages = doc.numPages;
  if (pages > maxPages) {
    await task.destroy();
    return { pages, images: [] };
  }
  const images = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(scale, maxEdge / Math.max(base.width, base.height)) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: context, canvas, viewport }).promise;
    images.push(canvas.toDataURL("image/png").slice("data:image/png;base64,".length));
    page.cleanup();
  }
  await task.destroy();
  return { pages, images };
}`;

async function render(browser: Browser, pdf: Uint8Array, maxPages: number): Promise<{ pages: number; images: string[] }> {
  const dir = pdfjsDir();
  const page = await browser.newPage();
  try {
    await page.setRequestInterception(true);
    page.on("request", (request: HTTPRequest) => {
      void (async () => {
        const url = new URL(request.url());
        if (url.origin !== ORIGIN) return request.abort();
        if (url.pathname === "/") return request.respond({ status: 200, contentType: "text/html", body: "<!doctype html><title>pdf</title>" });
        if (url.pathname === "/input.pdf") return request.respond({ status: 200, contentType: "application/pdf", body: Buffer.from(pdf) });
        const file = path.resolve(/*turbopackIgnore: true*/ dir, `.${decodeURIComponent(url.pathname)}`);
        if (!file.startsWith(dir + path.sep)) return request.respond({ status: 404, body: "" });
        try {
          const body = await readFile(file);
          return request.respond({ status: 200, contentType: TYPES[path.extname(file)] ?? "application/octet-stream", body });
        } catch {
          return request.respond({ status: 404, body: "" });
        }
      })().catch(() => undefined);
    });
    await page.goto(`${ORIGIN}/`, { waitUntil: "load" });
    return (await page.evaluate(`(${RENDER})(${JSON.stringify([maxPages, SCALE, MAX_EDGE_PX])})`)) as { pages: number; images: string[] };
  } finally {
    await page.close().catch(() => undefined);
  }
}

/**
 * Renders every page of a PDF to a PNG, in page order, with pdf.js in headless Chrome (the Chrome the exam renders use).
 * For model services that take images but not PDF files. Refuses a PDF with more than `maxPages` pages.
 */
export async function rasterizePdf(pdf: Uint8Array, maxPages: number): Promise<Result<Uint8Array[]>> {
  const result = await withChrome((browser) => render(browser, pdf, maxPages));
  if (result.error !== null) return err(`the PDF could not be turned into page images: ${result.error}`, 422);
  const { pages, images } = result.data;
  if (pages > maxPages) return err(`the PDF has ${pages} pages; at most ${maxPages} can be sent in one request`, 413);
  return ok(images.map((b64) => new Uint8Array(Buffer.from(b64, "base64"))));
}
