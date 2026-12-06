import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { courseDir, courseOverview, listCourses, studyRoot } from "@/lib/app/courses";
import { FAKE_STYLE } from "./helpers/study-course";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "mts-app-")); });
afterEach(() => rm(root, { recursive: true, force: true }));

const put = async (rel: string, data: unknown) => {
  const file = path.join(root, rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof data === "string" ? data : JSON.stringify(data));
};
const topics = { schema_version: 1, id: "m", chunks: [{ id: "c1", text: "t", source: { file: "a.pdf", page: 1 } }], topic_list_only: false, topics: [{ id: "t1", name: "Limits", weight: 2, chunk_ids: ["c1"], excluded: false, unit: "u" }] };

describe("studyRoot", () => {
  it("uses STUDY_ROOT, else ex under the cwd", () => {
    expect(studyRoot({ STUDY_ROOT: "/data/courses" }, "/repo")).toBe("/data/courses");
    expect(studyRoot({}, "/repo")).toBe(path.join("/repo", "ex"));
  });
});

describe("courseDir", () => {
  it("a course id with .. or an encoded slash is refused", async () => {
    await mkdir(path.join(root, "algebra"));
    await mkdir(path.join(root, "..", "outside-" + path.basename(root)), { recursive: true });
    expect(courseDir(root, "algebra")).toBe(path.join(root, "algebra"));
    for (const id of ["..", "../algebra", "algebra/../..", "a%2Fb", "%2e%2e", "a%5Cb", "a/b", "", "missing"]) expect(courseDir(root, id)).toBeNull();
    await rm(path.join(root, "..", "outside-" + path.basename(root)), { recursive: true });
  });
  it("a symlink that leaves the root is refused", async () => {
    const other = await mkdtemp(path.join(tmpdir(), "mts-other-"));
    await symlink(other, path.join(root, "link"));
    expect(courseDir(root, "link")).toBeNull();
    await rm(other, { recursive: true, force: true });
  });
});

describe("listCourses", () => {
  it("listCourses reports prepared and mock counts from files", async () => {
    await put("alpha/study/style.json", FAKE_STYLE);
    await put("alpha/study/materials.json", topics);
    await put("alpha/study/mock-1/exam.json", { time_limit_minutes: 30, total_points: 20 });
    await put("alpha/study/mock-2/exam.json", { time_limit_minutes: 30, total_points: 20 });
    await put("alpha/study/mock-2/grade.json", { total_points: 14, max_points: 20 });
    await put("alpha/study/mock-3/notes.txt", "no exam yet");
    await mkdir(path.join(root, "beta"));
    await put("stray.txt", "x");
    const list = await listCourses(root);
    expect(list).toEqual([
      { id: "alpha", prepared: true, mocks: 2, last_result: { mock: 2, total: 14, max: 20 } },
      { id: "beta", prepared: false, mocks: 0, last_result: null },
    ]);
  });
  it("is empty when the root does not exist", async () => {
    expect(await listCourses(path.join(root, "nope"))).toEqual([]);
  });
});

describe("courseOverview", () => {
  it("mock status follows the files present", async () => {
    const dir = path.join(root, "c");
    await put("c/study/style.json", FAKE_STYLE);
    await put("c/study/materials.json", topics);
    const exam = { time_limit_minutes: 45, total_points: 30 };
    for (const n of [1, 2, 3, 4, 5, 6]) await put(`c/study/mock-${n}/exam.json`, exam);
    const attempt = { id: "mock-2", exam_id: "e", minutes: 45, extra_time_factor: 1, started_at: "2026-01-01T00:00:00Z", deadline: "2026-01-01T00:45:00Z", time_up_at: null };
    await put("c/study/mock-2/attempt.json", attempt);
    await put("c/study/mock-3/attempt.json", { ...attempt, id: "mock-3", time_up_at: "2026-01-01T00:45:00Z" });
    await put("c/study/mock-4/attempt.json", attempt);
    await put("c/study/mock-4/uploads/p1.jpg", "x");
    await put("c/study/mock-5/readings.json", {});
    await put("c/study/mock-6/grade.json", { total_points: 21, max_points: 30 });
    await put("c/study/mock-6/key.pdf", "pdf");
    const res = await courseOverview(dir);
    expect(res.error).toBeNull();
    const m = res.data!.mocks;
    expect(m.map((x) => x.status)).toEqual(["ready", "sitting", "time_up", "submitted", "read", "graded"]);
    expect(m[0]).toMatchObject({ n: 1, minutes: 45, total_points: 30, result: null, has_key_pdf: false });
    expect(m[5]).toMatchObject({ result: { total: 21, max: 30 }, has_key_pdf: true });
    expect(res.data!.topics).toEqual([{ id: "t1", title: "Limits", weight: 2 }]);
    expect(res.data!.style.name).toBe("Fake course style");
  });
  it("says so when the course is not prepared", async () => {
    await mkdir(path.join(root, "c"));
    const res = await courseOverview(path.join(root, "c"));
    expect(res.error).toMatch(/prep/);
  });
});

describe("mocks being made", () => {
  it("a mock folder without exam.json (being made, or empty) is not listed and is not an error", async () => {
    await put("c/study/style.json", FAKE_STYLE);
    await put("c/study/materials.json", topics);
    await put("c/study/mock-1/exam.json", { time_limit_minutes: 30, total_points: 20 });
    await put("c/study/mock-2/blueprint.json", { version: 2 });
    await put("c/study/mock-2/rounds.json", { 3: 2 });
    await mkdir(path.join(root, "c/study/mock-3"), { recursive: true });
    const res = await courseOverview(path.join(root, "c"));
    expect(res.data!.mocks.map((m) => [m.n, m.status])).toEqual([[1, "ready"]]);
    expect((await listCourses(root))[0]).toMatchObject({ id: "c", mocks: 1 });
  });
});

describe("unreadable files", () => {
  it("a corrupt attempt.json gives status error, not ready", async () => {
    await put("c/study/style.json", FAKE_STYLE);
    await put("c/study/materials.json", topics);
    await put("c/study/mock-1/exam.json", { time_limit_minutes: 30, total_points: 20 });
    await put("c/study/mock-1/attempt.json", "{not json");
    await put("c/study/mock-2/exam.json", { time_limit_minutes: 30, total_points: 20 });
    await put("c/study/mock-2/grade.json", "oops");
    const res = await courseOverview(path.join(root, "c"));
    expect(res.data!.mocks.map((m) => m.status)).toEqual(["error", "error"]);
    expect(res.data!.mocks[0]!.message).toMatch(/attempt\.json is unreadable/);
  });
});
