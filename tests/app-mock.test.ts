import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mockFileAction, mockNumberFromParam, mockPage, startAction, timeAction, timeUpAction } from "@/lib/app/mock";
import type { MockEnv } from "@/lib/app/mock";
import { formatRemaining, pickOffset, sitTick } from "@/lib/app/sit-clock";
import { estimateOffset } from "@/lib/timer/timer";
import type { Attempt } from "@/lib/timer/store";
import { ok } from "@/lib/utils/result";
import { COURSE_NAME, makeCourse } from "./helpers/study-course";

const MIN = 60_000;
const T0 = new Date("2026-12-05T09:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((c) => c()));
});

/** A temp course with mock 1 written by hand (exam.json with a 30 minute limit and a stand-in exam.pdf); no model, no Chrome. */
async function courseWithMock() {
  const made = await makeCourse();
  cleanups.push(made.cleanup);
  const mockDir = path.join(made.dir, "study", "mock-1");
  await mkdir(mockDir, { recursive: true });
  await writeFile(path.join(mockDir, "exam.json"), JSON.stringify({ id: "exam-abc", time_limit_minutes: 30, total_points: 20 }));
  await writeFile(path.join(mockDir, "exam.pdf"), "%PDF-exam");
  return { dir: made.dir, root: path.dirname(made.dir), mockDir };
}

/** Env with a clock the test moves. */
function env(root: string, clock: { now: Date }, extra: Partial<MockEnv> = {}): MockEnv {
  return { root, now: () => clock.now, ...extra };
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost:3000/api/c/x/m/1/start", {
    method: "POST",
    headers: { "content-type": "application/json", host: "localhost:3000", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const attemptOf = async (res: Response) => ((await res.json()) as { attempt: Attempt }).attempt;

describe("mock page and sit screen", () => {
  it("start creates one attempt; pressing again returns the same attempt (no restart)", async () => {
    const { root, mockDir } = await courseWithMock();
    const clock = { now: T0 };
    const first = await startAction(post({ factor: 1.5 }), COURSE_NAME, "1", env(root, clock));
    expect(first.status).toBe(200);
    const a = await attemptOf(first);
    expect(a.started_at).toBe(T0.toISOString());
    expect(a.deadline).toBe(at(45 * MIN).toISOString()); // 30 minutes x 1.5
    expect(a.exam_id).toBe("exam-abc");

    clock.now = at(7 * MIN);
    const again = await startAction(post({ factor: 2 }), COURSE_NAME, "1", env(root, clock));
    expect(again.status).toBe(200);
    expect(await attemptOf(again)).toEqual(a);
    expect(JSON.parse(await readFile(path.join(mockDir, "attempt.json"), "utf8"))).toEqual(a);
  });

  it("start takes only the allowed extra-time factors and refuses a cross-site post", async () => {
    const { root, mockDir } = await courseWithMock();
    const clock = { now: T0 };
    for (const factor of [3, 0, "2", 1.1]) {
      expect((await startAction(post({ factor }), COURSE_NAME, "1", env(root, clock))).status).toBe(400);
    }
    expect((await startAction(post({ factor: 1 }, { origin: "http://evil.example" }), COURSE_NAME, "1", env(root, clock))).status).toBe(403);
    expect((await startAction(post("x", { "content-type": "text/plain" }), COURSE_NAME, "1", env(root, clock))).status).toBe(415);
    expect(existsSync(path.join(mockDir, "attempt.json"))).toBe(false);
    const plain = await startAction(post(""), COURSE_NAME, "1", env(root, clock));
    expect(plain.status).toBe(200);
    expect((await attemptOf(plain)).deadline).toBe(at(30 * MIN).toISOString());
  });

  it("remaining time after reload is the same within 1 s (injected clock)", async () => {
    const { root } = await courseWithMock();
    const clock = { now: T0 };
    await startAction(post({}), COURSE_NAME, "1", env(root, clock));

    // Twelve minutes later the page is reloaded on this computer (clock 40 s fast) and opened on a phone (clock 3 min slow).
    clock.now = at(12 * MIN);
    const expected = 18 * MIN;
    for (const skew of [40_000, -3 * MIN]) {
      const page = await mockPage(root, COURSE_NAME, "1");
      expect(page?.attempt).not.toBeNull();
      const sentAt = new Date(clock.now.getTime() + skew - 120);
      const server = (await (await timeAction(env(root, clock))).json()) as { now: string };
      const receivedAt = new Date(clock.now.getTime() + skew + 80);
      const offset = estimateOffset(new Date(server.now), sentAt, receivedAt);
      const shown = sitTick(page!.attempt!, new Date(clock.now.getTime() + skew), offset, new Set()).remainingMs;
      expect(Math.abs(shown - expected)).toBeLessThanOrEqual(1000);
    }
  });

  it("time-up endpoint marks time up once under concurrent calls", async () => {
    const { root, mockDir } = await courseWithMock();
    const clock = { now: T0 };
    await startAction(post({}), COURSE_NAME, "1", env(root, clock));

    clock.now = at(10 * MIN);
    const early = await timeUpAction(post({}), COURSE_NAME, "1", env(root, clock));
    expect(early.status).toBe(409);

    clock.now = at(30 * MIN + 500);
    const replies = await Promise.all(Array.from({ length: 8 }, () => timeUpAction(post({}), COURSE_NAME, "1", env(root, clock))));
    expect(replies.map((r) => r.status)).toEqual(Array(8).fill(200));
    const bodies = (await Promise.all(replies.map((r) => r.json()))) as { marked: boolean; time_up_at: string }[];
    expect(bodies.filter((b) => b.marked)).toHaveLength(1);
    expect(new Set(bodies.map((b) => b.time_up_at))).toEqual(new Set([clock.now.toISOString()]));
    expect(JSON.parse(await readFile(path.join(mockDir, "attempt.json"), "utf8")).time_up_at).toBe(clock.now.toISOString());
  });

  it("the client countdown is computed from timestamps with the clock offset", () => {
    const attempt: Attempt = { id: "mock-1", exam_id: "e", minutes: 60, extra_time_factor: 1, started_at: T0.toISOString(), deadline: at(60 * MIN).toISOString(), time_up_at: null };
    // The client clock is 5 minutes behind the server: offset +5 min.
    const offset = 5 * MIN;
    const clientNow = at(20 * MIN - offset);
    const tick = sitTick(attempt, clientNow, offset, new Set());
    expect(tick.remainingMs).toBe(40 * MIN);
    expect(tick.label).toBe("40:00");
    expect(tick.timeUp).toBe(false);
    expect(tick.newWarnings).toEqual([]);
    // Same instant seen a second later, no tick counting involved.
    expect(sitTick(attempt, new Date(clientNow.getTime() + 1000), offset, new Set()).remainingMs).toBe(40 * MIN - 1000);

    const half = sitTick(attempt, at(31 * MIN - offset), offset, new Set());
    expect(half.newWarnings).toEqual(["half"]);
    expect(sitTick(attempt, at(31 * MIN - offset), offset, new Set(["half"])).newWarnings).toEqual([]);
    expect(sitTick(attempt, at(56 * MIN - offset), offset, new Set(["half"])).newWarnings).toEqual(["ten", "five"]);

    const end = sitTick(attempt, at(61 * MIN - offset), offset, new Set(["half", "ten", "five"]));
    expect(end).toMatchObject({ remainingMs: 0, label: "0:00", timeUp: true });
    expect(formatRemaining(2 * 3_600_000 + 5 * MIN + 7_400)).toBe("2:05:08");
    expect(formatRemaining(59_001)).toBe("1:00");
    expect(pickOffset([
      { server: at(1000), sentAt: at(0), receivedAt: at(3000) },
      { server: at(5050), sentAt: at(5000), receivedAt: at(5100) },
    ])).toBe(0);
  });

  it("key.pdf is 404 before grading", async () => {
    const { root, mockDir } = await courseWithMock();
    const e = env(root, { now: T0 });
    await writeFile(path.join(mockDir, "key.pdf"), "%PDF-key");
    await writeFile(path.join(mockDir, "report.html"), "<p>report</p>");
    expect((await mockFileAction(COURSE_NAME, "1", "key.pdf", e)).status).toBe(404);
    expect((await mockFileAction(COURSE_NAME, "1", "report.html", e)).status).toBe(404);
    expect((await mockPage(root, COURSE_NAME, "1"))?.key).toBe(false);
    // The local app makes the free score sheet on request, so its link is offered (hosted hides it).
    expect((await mockPage(root, COURSE_NAME, "1"))?.score_sheet).toBe(true);

    const exam = await mockFileAction(COURSE_NAME, "1", "exam.pdf", e);
    expect(exam.status).toBe(200);
    expect(exam.headers.get("content-type")).toBe("application/pdf");
    expect(await exam.text()).toBe("%PDF-exam");
    // Only the allowlist is served, whatever is in the folder.
    expect((await mockFileAction(COURSE_NAME, "1", "exam.json", e)).status).toBe(404);
    expect((await mockFileAction(COURSE_NAME, "1", "attempt.json", e)).status).toBe(404);

    await writeFile(path.join(mockDir, "grade.json"), JSON.stringify({ total_points: 15, max_points: 20 }));
    const key = await mockFileAction(COURSE_NAME, "1", "key.pdf", e);
    expect(key.status).toBe(200);
    expect(await key.text()).toBe("%PDF-key");
    expect((await mockFileAction(COURSE_NAME, "1", "report.html", e)).status).toBe(200);
    const page = await mockPage(root, COURSE_NAME, "1");
    expect(page).toMatchObject({ key: true, report: true, summary: { status: "graded", result: { total: 15, max: 20 } } });
  });

  it("the score sheet is made on first download, for free", async () => {
    const { dir, root, mockDir } = await courseWithMock();
    const calls: unknown[] = [];
    const e = env(root, { now: T0 }, {
      sheet: async (courseDir, n) => {
        calls.push({ courseDir, n });
        await writeFile(path.join(mockDir, "score-sheet.pdf"), "%PDF-sheet");
        return ok({ pdf: "study/mock-1/score-sheet.pdf", csv: "study/mock-1/score-sheet.csv" });
      },
    });
    const first = await mockFileAction(COURSE_NAME, "1", "score-sheet.pdf", e);
    expect(first.status).toBe(200);
    expect(await first.text()).toBe("%PDF-sheet");
    expect((await mockFileAction(COURSE_NAME, "1", "score-sheet.pdf", e)).status).toBe(200);
    expect(calls).toEqual([{ courseDir: dir, n: 1 }]);
  });

  it("two concurrent score-sheet downloads run sheet() once", async () => {
    const { root, mockDir } = await courseWithMock();
    let calls = 0;
    let open!: () => void;
    const wait = new Promise<void>((r) => (open = r));
    const e = env(root, { now: T0 }, {
      sheet: async () => {
        calls++;
        await wait;
        await writeFile(path.join(mockDir, "score-sheet.pdf"), "%PDF-sheet");
        return ok({ pdf: "study/mock-1/score-sheet.pdf", csv: "study/mock-1/score-sheet.csv" });
      },
    });
    const both = Promise.all([mockFileAction(COURSE_NAME, "1", "score-sheet.pdf", e), mockFileAction(COURSE_NAME, "1", "score-sheet.pdf", e)]);
    await new Promise((r) => setTimeout(r, 20));
    open();
    const replies = await both;
    expect(replies.map((r) => r.status)).toEqual([200, 200]);
    expect(await Promise.all(replies.map((r) => r.text()))).toEqual(["%PDF-sheet", "%PDF-sheet"]);
    expect(calls).toBe(1);
  });

  it("a mock number like ../1 or 1abc is refused", async () => {
    const { root, mockDir } = await courseWithMock();
    const e = env(root, { now: T0 });
    for (const bad of ["../1", "..%2F1", "1abc", "0", "-1", "01", "1.0", " 1", "", "2"]) {
      if (bad !== "2") expect(mockNumberFromParam(bad)).toBeNull();
      expect((await startAction(post({}), COURSE_NAME, bad, e)).status).toBe(404);
      expect((await timeUpAction(post({}), COURSE_NAME, bad, e)).status).toBe(404);
      expect((await mockFileAction(COURSE_NAME, bad, "exam.pdf", e)).status).toBe(404);
      expect(await mockPage(root, COURSE_NAME, bad)).toBeNull();
    }
    expect((await mockFileAction("..", "1", "exam.pdf", e)).status).toBe(404);
    expect(mockNumberFromParam("12")).toBe(12);
    expect(existsSync(path.join(mockDir, "attempt.json"))).toBe(false);
  });
});
