import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";
import type { Browser, Page } from "puppeteer-core";
import type { LayoutManifest } from "@/lib/schemas";
import { Result, err, ok } from "@/lib/utils/result";

type PageQuestions = LayoutManifest["pages"][number]["questions"];

const CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

/** The Chrome executable: `CHROME_PATH`, else a usual install location; null when none exists. */
export function chromePath(): string | null {
  const fromEnv = process.env.CHROME_PATH?.trim();
  if (fromEnv) return existsSync(fromEnv) ? fromEnv : null;
  return CANDIDATES.find((p) => existsSync(p)) ?? null;
}

/**
 * Chrome's flags. `CHROME_NO_SANDBOX=1` drops Chrome's own sandbox, which cannot start inside a container under the
 * default seccomp profile; only the worker's image sets it (the container is its isolation). Local runs keep the sandbox.
 */
export function chromeArgs(env: Record<string, string | undefined> = process.env): string[] {
  const args = ["--no-first-run", "--no-default-browser-check", "--disable-extensions"];
  return env.CHROME_NO_SANDBOX?.trim() === "1" ? [...args, "--no-sandbox"] : args;
}

/**
 * Starts headless Chrome. Chrome's start-up occasionally stalls on a busy Mac (about one launch in fifty
 * never prints its WebSocket URL, even on an idle machine); a second attempt then succeeds in about a second.
 * Only the start-up is retried, never the work done with the browser, so a real rendering failure still surfaces.
 */
async function launchChrome(executablePath: string): Promise<Browser> {
  const options = { executablePath, headless: true, timeout: 20_000, args: chromeArgs() };
  try {
    return await puppeteer.launch(options);
  } catch {
    return await puppeteer.launch(options);
  }
}

/** Runs `fn` with a headless Chrome that is always closed afterwards. */
export async function withChrome<T>(fn: (browser: Browser) => Promise<T>): Promise<Result<T>> {
  const executablePath = chromePath();
  if (!executablePath) return err("Chrome not found; set CHROME_PATH", 500);
  let browser: Browser;
  try {
    browser = await launchChrome(executablePath);
  } catch (e) {
    return err(`Could not start Chrome: ${e instanceof Error ? e.message : String(e)}`, 500);
  }
  try {
    return ok(await fn(browser));
  } catch (e) {
    return err(`Rendering in Chrome failed: ${e instanceof Error ? e.message : String(e)}`, 500);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** Opens `html` from a temporary file (so KaTeX's fonts load from disk), waits for fonts, runs `fn`, cleans up. */
export async function onPage<T>(html: string, browser: Browser | undefined, scale: number, fn: (page: Page) => Promise<T>): Promise<T> {
  if (!browser) {
    const result = await withChrome((b) => onPage(html, b, scale, fn));
    if (result.error !== null) throw new Error(result.error);
    return result.data;
  }
  const dir = await mkdtemp(path.join(tmpdir(), "mts-render-"));
  const page = await browser.newPage();
  try {
    const file = path.join(dir, "page.html");
    await writeFile(file, html, "utf8");
    await page.setViewport({ width: 900, height: 1200, deviceScaleFactor: scale });
    await page.goto(pathToFileURL(file).href, { waitUntil: "load" });
    await page.evaluate("document.fonts.ready.then(() => true)");
    return await fn(page);
  } finally {
    await page.close().catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
}

// Scripts are passed as strings: a compiled function can carry bundler helpers that do not exist in the page.
const MEASURE = `(() => ({
  header: document.querySelector(".exam-header")?.getBoundingClientRect().height ?? 0,
  blocks: [...document.querySelectorAll("[data-block]")].map((el) => el.getBoundingClientRect().height),
}))()`;

const BOXES = `(() => [...document.querySelectorAll(".page")].map((page) => {
  const origin = page.getBoundingClientRect();
  return [...page.querySelectorAll(".question[data-q]")].map((q) => ({
    number: Number(q.dataset.q),
    answer_boxes: [...q.querySelectorAll(".answer-area")].flatMap((area) => {
      const rows = [...area.querySelectorAll("[data-part]")];
      return rows.length > 0 ? rows : [area];
    }).map((el) => {
      const r = el.getBoundingClientRect();
      return { part: el.dataset.part || null, x: (r.left - origin.left) * 0.75, y: (r.top - origin.top) * 0.75, width: r.width * 0.75, height: r.height * 0.75 };
    }),
  }));
}))()`;

/** Heights in CSS px of the exam header and of every `[data-block]`, in document order. */
export async function measureBlocks(html: string, browser?: Browser): Promise<{ header: number; blocks: number[] }> {
  return onPage(html, browser, 1, (page) => page.evaluate(MEASURE) as Promise<{ header: number; blocks: number[] }>);
}

export async function printPdf(html: string, browser?: Browser): Promise<Uint8Array> {
  return onPage(html, browser, 1, async (page) => new Uint8Array(await page.pdf({ preferCSSPageSize: true, printBackground: true })));
}

/** One PNG per `.page`, at `dpi` dots per inch. */
export async function screenshotPages(html: string, dpi = 150, browser?: Browser): Promise<Uint8Array[]> {
  return onPage(html, browser, dpi / 96, async (page) => {
    const shots: Uint8Array[] = [];
    for (const element of await page.$$(".page")) shots.push(new Uint8Array(await element.screenshot({ type: "png" })));
    return shots;
  });
}

/** Where each question's answer areas sit on each `.page`, in PDF points from the page's top-left corner. */
export async function boxesPerPage(html: string, browser?: Browser): Promise<PageQuestions[]> {
  return onPage(html, browser, 1, (page) => page.evaluate(BOXES) as Promise<PageQuestions[]>);
}
