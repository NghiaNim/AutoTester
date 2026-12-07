import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jobAction, makeMockAction, prepAction } from "@/lib/app/actions";
import type { ActionEnv } from "@/lib/app/actions";
import { courseIdFromPageParam, coursePage, styleSummary, topicShares } from "@/lib/app/course-page";
import { prep } from "@/lib/study/commands";
import { StyleProfileSchema } from "@/lib/schemas";
import { ok } from "@/lib/utils/result";
import { COURSE_NAME, FAKE_STYLE, makeCourse, studyIo } from "./helpers/study-course";

const cleanups: (() => Promise<void>)[] = [];
beforeEach(() => {
  (globalThis as Record<string, unknown>).__studyAppJobs = undefined;
  vi.stubEnv("STUDY_SPEND_CAP_USD", "4.5");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(cleanups.splice(0).map((c) => c()));
});

/** A temp course folder (intro-course) under its own root; `prepared` runs the real prep with the scripted model. */
async function course(prepared: boolean) {
  const made = await makeCourse();
  cleanups.push(made.cleanup);
  if (prepared) expect((await prep(made.dir, studyIo().io, {})).error).toBeNull();
  const capRoot = await mkdtemp(path.join(tmpdir(), "mts-cap-"));
  cleanups.push(() => rm(capRoot, { recursive: true, force: true }));
  return { dir: made.dir, root: path.dirname(made.dir), capRoot };
}

const gate = () => {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
};

/** Env for the handlers: the scripted model instead of the real one, so no job can make a paid call. */
function env(root: string, extra: Partial<ActionEnv> = {}): ActionEnv {
  return { root, makeIo: () => ok({ deps: studyIo().io.deps, cap_usd: 4.5 }), ...extra };
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost:3000/api/c/x/action", {
    method: "POST",
    headers: { "content-type": "application/json", host: "localhost:3000", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const jobFiles = async (dir: string) => (existsSync(path.join(dir, "study", "jobs")) ? readdir(path.join(dir, "study", "jobs")) : []);

describe("action route handlers", () => {
  it("make-mock starts a job and a second press is refused", async () => {
    const { dir, root, capRoot } = await course(true);
    const g = gate();
    const calls: unknown[] = [];
    const e = env(root, {
      commands: {
        exam: async (courseDir, io, opts) => {
          calls.push({ courseDir, opts });
          io.log("write questions");
          await g.wait;
          return ok({ number: 1, pdf: "study/mock-1/exam.pdf", pages: 2 });
        },
      },
    });

    const first = await makeMockAction(post({ questions: 5, minutes: 20 }), COURSE_NAME, e);
    expect(first.status).toBe(202);
    const { id } = (await first.json()) as { id: string };
    expect(id).toMatch(/^[A-Za-z0-9-]+$/);

    const second = await makeMockAction(post({}), COURSE_NAME, e);
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: string }).error).toMatch(/already running/);

    const running = await jobAction(COURSE_NAME, id, e);
    expect(running.status).toBe(200);
    expect(await running.json()).toMatchObject({ id, kind: "exam", status: "running", lines: ["write questions"], cap_usd: 4.5 });
    expect((await coursePage(root, COURSE_NAME, capRoot))!.being_made).toBe(true);

    g.open();
    await vi.waitFor(async () => expect(((await (await jobAction(COURSE_NAME, id, e)).json()) as { status: string }).status).toBe("done"));
    expect(calls).toEqual([{ courseDir: path.join(root, COURSE_NAME), opts: { questions: 5, minutes: 20 } }]);
    expect(await jobFiles(dir)).toHaveLength(1);
    expect((await coursePage(root, COURSE_NAME, capRoot))!.being_made).toBe(false);
  });

  it("Read my course runs prep as a job with the scripted model, then the course offers make-mock", async () => {
    const { root, capRoot } = await course(false);
    const e = env(root);
    const res = await prepAction(post({}), COURSE_NAME, e);
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    await vi.waitFor(async () => expect(((await (await jobAction(COURSE_NAME, id, e)).json()) as { status: string }).status).toBe("done"), { timeout: 30_000 });
    const page = (await coursePage(root, COURSE_NAME, capRoot))!;
    expect(page.actions).toEqual(["make_mock"]);
    expect(page.overview?.topics.length).toBeGreaterThan(0);
  });

  it("make-mock on an unprepared course is refused without starting a job", async () => {
    const { dir, root } = await course(false);
    const exam = vi.fn();
    const res = await makeMockAction(post({}), COURSE_NAME, env(root, { commands: { exam } }));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/Read my course/);
    expect(exam).not.toHaveBeenCalled();
    expect(await jobFiles(dir)).toEqual([]);
  });

  it("a course id that is unknown or escapes STUDY_ROOT is 404 for every action", async () => {
    const { root } = await course(false);
    const prepRun = vi.fn();
    const e = env(path.join(root), { commands: { prep: prepRun, exam: prepRun } });
    for (const id of ["missing", "..", "../" + COURSE_NAME, "a%2Fb", "%2e%2e", ""]) {
      expect((await prepAction(post({}), id, e)).status).toBe(404);
      expect((await makeMockAction(post({}), id, e)).status).toBe(404);
      expect((await jobAction(id, "x", e)).status).toBe(404);
    }
    expect(prepRun).not.toHaveBeenCalled();
  });

  it("bad options are refused with 400 before a job starts", async () => {
    const { dir, root } = await course(true);
    const exam = vi.fn();
    const e = env(root, { commands: { exam } });
    for (const body of [{ questions: 0 }, { minutes: -5 }, { questions: 2.5 }, { minutes: "20" }, { cost: 1 }, "{not json", "[1]"]) {
      const res = await makeMockAction(post(body), COURSE_NAME, e);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBeTruthy();
    }
    expect((await prepAction(post({ redo: true, extra: 1 }), COURSE_NAME, e)).status).toBe(400);
    expect(exam).not.toHaveBeenCalled();
    expect(await jobFiles(dir)).toEqual([]);
  });

  it("a POST from another site or without a JSON body type starts nothing", async () => {
    const { dir, root } = await course(true);
    const exam = vi.fn();
    const e = env(root, { commands: { exam, prep: exam } });
    expect((await makeMockAction(post({}, { origin: "http://evil.example" }), COURSE_NAME, e)).status).toBe(403);
    expect((await makeMockAction(post({}, { "sec-fetch-site": "cross-site" }), COURSE_NAME, e)).status).toBe(403);
    expect((await prepAction(post({}, { "content-type": "text/plain" }), COURSE_NAME, e)).status).toBe(415);
    // a page whose name was re-pointed at this computer (DNS rebinding) is same-origin to the browser, so the Host decides
    expect((await makeMockAction(post({}, { host: "evil.com:3000", origin: "http://evil.com:3000" }), COURSE_NAME, e)).status).toBe(403);
    expect((await prepAction(post({}, { host: "evil.com:3000" }), COURSE_NAME, e)).status).toBe(403);
    expect((await prepAction(post({}, { host: "192.168.1.20:3000" }), COURSE_NAME, e)).status).toBe(403);
    expect(exam).not.toHaveBeenCalled();
    expect(await jobFiles(dir)).toEqual([]);
    // the app's own page posting to itself is fine
    const same = await makeMockAction(post({}, { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" }), COURSE_NAME, env(root, { commands: { exam: async () => ok({ number: 1, pdf: "p", pages: 1 }) } }));
    expect(same.status).toBe(202);
    const sameId = ((await same.json()) as { id: string }).id;
    await vi.waitFor(async () => expect(((await (await jobAction(COURSE_NAME, sameId, e)).json()) as { status: string }).status).toBe("done"));
    // the phone, on the LAN address the server printed
    const phone = await makeMockAction(post({}, { host: "192.168.1.20:3000", origin: "http://192.168.1.20:3000" }), COURSE_NAME, env(root, { lanHost: "192.168.1.20", commands: { exam: async () => ok({ number: 2, pdf: "p", pages: 1 }) } }));
    expect(phone.status).toBe(202);
  });

  it("an unknown job id is 404", async () => {
    const { root } = await course(false);
    const res = await jobAction(COURSE_NAME, "2026-01-01T00-00-00-000Z-abcdef", env(root));
    expect(res.status).toBe(404);
    expect((await jobAction(COURSE_NAME, "../../x", env(root))).status).toBe(404);
  });
});

describe("route files", () => {
  it("the route files serve the courses under STUDY_ROOT (every real POST here is refused before a job)", async () => {
    const { root } = await course(true);
    vi.stubEnv("STUDY_ROOT", root);
    const { POST: prepPost } = await import("@/app/api/c/[course]/prep/route");
    const { POST: mockPost } = await import("@/app/api/c/[course]/make-mock/route");
    const { GET: jobGet } = await import("@/app/api/c/[course]/jobs/[id]/route");
    const { POST: cancelPost } = await import("@/app/api/c/[course]/jobs/[id]/cancel/route");
    const params = <T,>(p: T) => ({ params: Promise.resolve(p) });
    // Cancelling a queued job is hosted only: the local app has no queue.
    expect((await cancelPost(post({}), params({ course: COURSE_NAME, id: "x" }))).status).toBe(404);
    expect((await prepPost(post({}), params({ course: "missing" }))).status).toBe(404);
    expect((await mockPost(post({}), params({ course: "../" + COURSE_NAME }))).status).toBe(404);

    // A job started with the scripted env holds the course; the real routes then see it and refuse a second one.
    const g = gate();
    const started = await makeMockAction(post({}), COURSE_NAME, env(root, { commands: { exam: async () => (await g.wait, ok({ number: 1, pdf: "p", pages: 1 })) } }));
    expect(started.status).toBe(202);
    const { id } = (await started.json()) as { id: string };
    expect((await mockPost(post({}), params({ course: COURSE_NAME }))).status).toBe(409);
    expect((await prepPost(post({}), params({ course: COURSE_NAME }))).status).toBe(409);
    const shown = await jobGet(new Request("http://localhost:3000/x"), params({ course: COURSE_NAME, id }));
    expect(shown.status).toBe(200);
    expect(shown.headers.get("cache-control")).toBe("no-store");
    expect(await shown.json()).toMatchObject({ id, status: "running" });
    expect((await jobGet(new Request("http://localhost:3000/x"), params({ course: COURSE_NAME, id: "nope" }))).status).toBe(404);
    g.open();
    await vi.waitFor(async () => expect(((await (await jobGet(new Request("http://localhost:3000/x"), params({ course: COURSE_NAME, id }))).json()) as { status: string }).status).toBe("done"));
  });
});

describe("course page data", () => {
  it("course page data for an unprepared course offers prep only", async () => {
    const { root, capRoot } = await course(false);
    const page = (await coursePage(root, COURSE_NAME, capRoot))!;
    expect(page).toMatchObject({ id: COURSE_NAME, actions: ["prep"], overview: null, cap: { usd: 4.5 }, job: null, being_made: false });
  });

  it("a prepared course offers make-mock only, with its style, topics and mocks", async () => {
    const { root, capRoot } = await course(true);
    const page = (await coursePage(root, COURSE_NAME, capRoot))!;
    expect(page.actions).toEqual(["make_mock"]);
    expect(page.overview!.style.name).toBe("Fake course style");
    expect(page.overview!.topics.map((t) => t.title)).toEqual(["Alpha basics", "Alpha limits", "Beta basics", "Beta limits"]);
    expect(page.overview!.mocks).toEqual([]);
  });

  it("a course whose prep stopped half way offers prep again, not make-mock", async () => {
    const { dir, root, capRoot } = await course(true);
    await rm(path.join(dir, "study", "past-questions.json"));
    expect((await coursePage(root, COURSE_NAME, capRoot))!.actions).toEqual(["prep"]);
  });

  it("an unknown or escaping course id gives no page", async () => {
    const { root, capRoot } = await course(false);
    for (const id of ["missing", "..", "a%2Fb"]) expect(await coursePage(root, id, capRoot)).toBeNull();
  });

  it("a page's course param arrives percent-encoded and is decoded once, never into a path", async () => {
    const { root, capRoot } = await course(false);
    await mkdir(path.join(root, "Second course"));
    expect(courseIdFromPageParam("Second%20course")).toBe("Second course");
    expect(courseIdFromPageParam("Second course")).toBe("Second course");
    expect(courseIdFromPageParam("100%")).toBe("100%");
    expect((await coursePage(root, courseIdFromPageParam("Second%20course"), capRoot))?.id).toBe("Second course");
    for (const raw of ["..%2F" + COURSE_NAME, "%2e%2e", "a%252Fb", "%252e%252e"]) expect(await coursePage(root, courseIdFromPageParam(raw), capRoot)).toBeNull();
  });

  it("a bad spend cap is shown as a problem, not a number", async () => {
    const { root, capRoot } = await course(false);
    vi.stubEnv("STUDY_SPEND_CAP_USD", "lots");
    expect((await coursePage(root, COURSE_NAME, capRoot))!.cap).toMatchObject({ error: expect.stringMatching(/STUDY_SPEND_CAP_USD/) });
  });

  it("the style summary counts question types and points per section and overall", () => {
    const style = StyleProfileSchema.parse({ ...FAKE_STYLE, sections: [{ ...FAKE_STYLE.sections[0], title_template: "Part A ({points} points)" }, FAKE_STYLE.sections[1]] });
    expect(styleSummary(style)).toEqual({
      name: "Fake course style",
      minutes: 30,
      total_points: 20,
      paper: "letter paper, 1 column",
      sections: [
        { title: "Part A (10 points)", points: 10, runs: [{ label: "multiple choice", count: 3, points: 6 }, { label: "short answer", count: 1, points: 4 }] },
        { title: "Applications", points: 10, runs: [{ label: "multiple choice", count: 3, points: 6 }, { label: "short answer", count: 1, points: 4 }] },
      ],
      question_types: [{ label: "multiple choice", count: 6, points: 12 }, { label: "short answer", count: 2, points: 8 }],
    });
  });

  it("a section title's {topic} placeholder shows as [topic], not as words that read like part of the title", () => {
    const style = StyleProfileSchema.parse({ ...FAKE_STYLE, sections: [{ ...FAKE_STYLE.sections[0], title_template: "Unit Quiz {topic}" }, FAKE_STYLE.sections[1]] });
    expect(styleSummary(style).sections[0]!.title).toBe("Unit Quiz [topic]");
  });

  it("topic weights show as each topic's share of the total, in whole percent", () => {
    const shares = topicShares([
      { id: "a", title: "A", weight: 0.11764705882352941 },
      { id: "b", title: "B", weight: 0.058823529411764705 },
      { id: "c", title: "C", weight: 0.8235294117647058 },
    ]);
    expect(shares).toEqual({ a: "12%", b: "6%", c: "82%" });
    // Raw weights that do not sum to 1 are shares too.
    expect(topicShares([{ id: "a", title: "A", weight: 1 }, { id: "b", title: "B", weight: 3 }])).toEqual({ a: "25%", b: "75%" });
    expect(topicShares([{ id: "a", title: "A", weight: 1 }, { id: "b", title: "B", weight: 999 }])).toEqual({ a: "<1%", b: "100%" });
    // Equal weights say nothing, so none are shown.
    expect(topicShares([{ id: "a", title: "A", weight: 0.5 }, { id: "b", title: "B", weight: 0.5 }])).toBeNull();
    expect(topicShares([{ id: "a", title: "A" }])).toBeNull();
  });
});
