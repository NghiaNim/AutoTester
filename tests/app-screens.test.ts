import { spawn } from "node:child_process";
import { request } from "node:http";
import type { ChildProcess } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import path from "node:path";
import type { ConsoleMessage, HTTPResponse, Page } from "puppeteer-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromePath, withChrome } from "@/lib/render/chrome";
import { prep } from "@/lib/study/commands";
import { makePdf } from "./helpers/make-pdf";
import { COURSE_NAME, makeCourse, studyIo } from "./helpers/study-course";

/**
 * Starts the real app (server.ts, Next in development mode) on a temp STUDY_ROOT and looks at its screens in headless
 * Chrome. No paid button is pressed; the only POST is one the gate must refuse.
 */

const REPO = path.resolve(import.meta.dirname, "..");
const SHOTS = path.join(REPO, ".cache", "app-smoke");
const SECOND = "Second course";
const ANSI = /\u001b\[[0-9;]*m/g;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const port = (probe.address() as { port: number }).port;
      probe.close(() => resolve(port));
    });
  });
}

function lanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) return a.address;
  return null;
}

/** In a git worktree whose node_modules links to the main checkout's, Turbopack may only read below a root that holds both. */
function turbopackRootEnv(): Record<string, string> {
  const repo = realpathSync(REPO);
  const modules = realpathSync(path.join(REPO, "node_modules"));
  if (!path.relative(repo, modules).startsWith("..")) return {};
  let common = path.dirname(modules);
  while (path.relative(common, repo).startsWith("..")) common = path.dirname(common);
  return { NEXT_PRIVATE_OUTPUT_TRACE_ROOT: common };
}

describe.skipIf(chromePath() === null)("the app's screens", () => {
  let server: ChildProcess | null = null;
  let output = "";
  let base = "";
  let port = 0;
  let blocked: string | null = null;
  let cleanup: () => Promise<void> = async () => undefined;

  beforeAll(async () => {
    const made = await makeCourse();
    cleanup = made.cleanup;
    const root = path.dirname(made.dir);
    expect((await prep(made.dir, studyIo().io, {})).error).toBeNull();
    await mkdir(path.join(made.dir, "study", "mock-1"), { recursive: true });
    await writeFile(path.join(made.dir, "study", "mock-1", "exam.json"), JSON.stringify({ time_limit_minutes: 30, total_points: 20 }));
    await writeFile(path.join(made.dir, "study", "mock-1", "grade.json"), JSON.stringify({ total_points: 14, max_points: 20 }));
    await mkdir(path.join(root, SECOND));
    await writeFile(path.join(root, SECOND, "2023-final.pdf"), await makePdf(["page one"]));

    port = await freePort();
    base = `http://localhost:${port}`;
    server = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
      cwd: REPO,
      env: { ...process.env, ...turbopackRootEnv(), NODE_ENV: "development", PORT: String(port), STUDY_ROOT: root, STUDY_SPEND_CAP_USD: "3" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    server.stdout!.on("data", (d: Buffer) => (output += d.toString()));
    server.stderr!.on("data", (d: Buffer) => (output += d.toString()));
    const exited = new Promise<void>((resolve) => server!.once("exit", () => resolve()));
    const ready = (async () => {
      while (!output.includes("Study app ready.")) await new Promise((r) => setTimeout(r, 100));
    })();
    await Promise.race([ready, exited, new Promise((r) => setTimeout(r, 90_000))]);
    if (output.includes("Study app ready.")) return;
    const plain = output.replace(ANSI, "");
    // Next allows one dev server per project folder; one the owner is running is not a failure of the app.
    if (/Another next dev (server|process) is already running/.test(plain)) blocked = "another next dev server is running in this folder";
    else throw new Error(`the app did not start:\n${plain.replace(/t=[0-9a-f]+/g, "t=<token>")}`);
  }, 180_000);

  afterAll(async () => {
    if (server && server.exitCode === null) {
      const gone = new Promise<void>((resolve) => server!.once("exit", () => resolve()));
      server.kill("SIGTERM");
      await Promise.race([gone, new Promise((r) => setTimeout(r, 10_000))]);
      if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
    }
    await cleanup();
  }, 30_000);

  /** Opens a path, waits for `text`, and returns what went wrong in the browser (page errors, console errors, failed requests). */
  async function visit(page: Page, url: string, text: string): Promise<string[]> {
    const problems: string[] = [];
    const onError = (e: unknown) => problems.push(`page error: ${e instanceof Error ? e.message : String(e)}`);
    const onConsole = (m: ConsoleMessage) => {
      if (m.type() === "error") problems.push(`console error: ${m.text()}`);
    };
    const onResponse = (r: HTTPResponse) => {
      if (r.url().startsWith(base) && r.status() >= 400) problems.push(`HTTP ${r.status()} ${r.url()}`);
    };
    page.on("pageerror", onError);
    page.on("console", onConsole);
    page.on("response", onResponse);
    try {
      const res = await page.goto(url, { waitUntil: "load", timeout: 120_000 });
      expect(res?.status()).toBe(200);
      await page.waitForFunction((t: string) => document.body.innerText.includes(t), { timeout: 60_000 }, text);
      // let hydration finish and any late errors arrive
      await new Promise((r) => setTimeout(r, 1500));
      return problems;
    } finally {
      page.off("pageerror", onError);
      page.off("console", onConsole);
      page.off("response", onResponse);
    }
  }

  it("screenshot smoke (Chrome) of both pages on a temp course renders without errors", async (ctx) => {
    if (blocked) ctx.skip(blocked);
    await mkdir(SHOTS, { recursive: true });
    const result = await withChrome(async (browser) => {
      const page = await browser.newPage();
      await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });

      const listProblems = await visit(page, `${base}/`, "Your courses");
      const list = await page.evaluate(() => document.body.innerText);
      await page.screenshot({ path: path.join(SHOTS, "courses.png"), fullPage: true });

      const preparedProblems = await visit(page, `${base}/c/${COURSE_NAME}`, "The test");
      const prepared = await page.evaluate(() => document.body.innerText);
      await page.screenshot({ path: path.join(SHOTS, "course-prepared.png"), fullPage: true });

      // reached by clicking its row, as the owner would, so client navigation is covered too
      await page.goto(`${base}/`, { waitUntil: "load" });
      await page.waitForFunction((t: string) => document.body.innerText.includes(t), { timeout: 60_000 }, SECOND);
      await Promise.all([page.waitForFunction(() => document.body.innerText.includes("Read my course"), { timeout: 60_000 }), page.click(`a[href="/c/${encodeURIComponent(SECOND)}"]`)]);
      const unpreparedProblems = await visit(page, `${base}/c/${encodeURIComponent(SECOND)}`, "Read my course");
      const unprepared = await page.evaluate(() => document.body.innerText);
      await page.screenshot({ path: path.join(SHOTS, "course-unprepared.png"), fullPage: true });

      const escapedRes = await page.goto(`${base}/c/..%2F${COURSE_NAME}`, { waitUntil: "load" });
      await page.waitForFunction(() => document.body.innerText.includes("could not be found"), { timeout: 60_000 });
      const escaped = await page.evaluate(() => document.body.innerText);
      const escapedStatus = escapedRes?.status();
      const missingStatus = (await page.goto(`${base}/c/no-such-course`, { waitUntil: "load" }))?.status();

      await page.setViewport({ width: 1100, height: 900, deviceScaleFactor: 1 });
      await page.goto(`${base}/c/${COURSE_NAME}`, { waitUntil: "load" });
      await page.waitForFunction(() => document.body.innerText.includes("The test"), { timeout: 60_000 });
      await page.screenshot({ path: path.join(SHOTS, "course-prepared-wide.png"), fullPage: true });
      return { listProblems, preparedProblems, unpreparedProblems, list, prepared, unprepared, escaped, escapedStatus, missingStatus };
    });
    expect(result.error).toBeNull();
    const r = result.data!;
    expect([...r.listProblems, ...r.preparedProblems, ...r.unpreparedProblems]).toEqual([]);

    expect(r.list).toContain(COURSE_NAME);
    expect(r.list).toContain(SECOND);
    expect(r.list).toMatch(/1 mock · Last result: mock 1, 14 \/ 20 \(70%\)/);
    expect(r.list).toContain("Not read yet");

    expect(r.prepared).toContain("Make the next mock — uses the model (spend cap $3.00)");
    expect(r.prepared).not.toContain("Read my course");
    expect(r.prepared).toMatch(/30 minutes · 20 points · letter paper, 1 column/);
    expect(r.prepared).toContain("Concepts");
    expect(r.prepared).toMatch(/3 multiple choice \(6 points\), 1 short answer \(4 points\)/);
    expect(r.prepared).toContain("Alpha basics");
    expect(r.prepared).toMatch(/Mock 1\s+Graded · 30 min · 20 points · 14 \/ 20 \(70%\)/);

    expect(r.unprepared).toContain("Read my course — uses the model (spend cap $3.00)");
    expect(r.unprepared).not.toContain("Make the next mock");
    expect(r.escaped).not.toContain("Read my course");
    expect([r.escapedStatus, r.missingStatus]).toEqual([404, 404]);
    for (const shot of ["courses.png", "course-prepared.png", "course-unprepared.png", "course-prepared-wide.png"]) {
      expect((await readFile(path.join(SHOTS, shot))).length).toBeGreaterThan(10_000);
    }
  }, 240_000);

  it.skipIf(lanAddress() === null)("from another computer, nothing is served or started without the token", async (ctx) => {
    if (blocked) ctx.skip(blocked);
    const lan = `http://${lanAddress()}:${port}`;
    const page = await fetch(`${lan}/c/${COURSE_NAME}`);
    expect(page.status).toBe(403);
    expect(await page.text()).toMatch(/Open the link or QR code/);
    const start = await fetch(`${lan}/api/c/${COURSE_NAME}/make-mock`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(start.status).toBe(403);
    const token = (await readFile(path.join(REPO, ".cache", "app-token"), "utf8")).trim();
    const withLink = await fetch(`${lan}/c/${COURSE_NAME}?x=1&t=${token}`, { redirect: "manual" });
    expect(withLink.status).toBe(302);
    expect(withLink.headers.get("location")).toBe(`/c/${COURSE_NAME}?x=1`);
    expect(withLink.headers.get("referrer-policy")).toBe("same-origin");
    expect(withLink.headers.get("set-cookie")).toMatch(/^study_token=[0-9a-f]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=2592000$/);
    const withCookie = await fetch(`${lan}/c/${COURSE_NAME}`, { headers: { cookie: `study_token=${token}` } });
    expect(withCookie.status).toBe(200);
  }, 120_000);

  it("a page on another host name re-pointed at this computer (DNS rebinding) is refused", async (ctx) => {
    if (blocked) ctx.skip(blocked);
    const status = (host: string, method = "GET") =>
      new Promise<number>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port, path: method === "GET" ? `/c/${COURSE_NAME}` : `/api/c/${COURSE_NAME}/make-mock`, method, headers: { host, "content-type": "application/json" } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end(method === "GET" ? undefined : "{}");
      });
    expect(await status(`evil.example:${port}`)).toBe(403);
    expect(await status(`evil.example:${port}`, "POST")).toBe(403);
    expect(await status(`localhost:${port}`)).toBe(200);
  }, 120_000);
});
