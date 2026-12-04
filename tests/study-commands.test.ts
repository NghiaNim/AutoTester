import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chromePath } from "@/lib/render/chrome";
import { AnswerKeySchema, MaterialSetSchema, RenderedExamSchema, StyleProfileSchema } from "@/lib/schemas";
import { exam, key, prep } from "@/lib/study/commands";
import { CourseSchema } from "@/lib/study/course";
import { err } from "@/lib/utils/result";
import { MATERIALS, SAMPLES, makeCourse, pastBlock, studyIo, SHORT_BLOCK } from "./helpers/study-course";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((c) => c()));
});
async function course() {
  const made = await makeCourse();
  cleanups.push(made.cleanup);
  return made.dir;
}
const readJson = async (file: string) => JSON.parse(await readFile(file, "utf8")) as unknown;
const mockFile = (dir: string, n: number, file: string) => path.join(dir, "study", `mock-${n}`, file);
const hasChrome = chromePath() !== null;

describe("prep", () => {
  it("prep writes course.json, style.json, materials.json and past-questions.json", async () => {
    const dir = await course();
    const { io, lines } = studyIo();
    const result = await prep(dir, io, {});
    expect(result.error).toBeNull();
    expect(CourseSchema.parse(await readJson(path.join(dir, "course.json")))).toMatchObject({ samples: SAMPLES, materials: MATERIALS });
    expect(StyleProfileSchema.safeParse(await readJson(path.join(dir, "study", "style.json"))).success).toBe(true);
    const materials = MaterialSetSchema.parse(await readJson(path.join(dir, "study", "materials.json")));
    expect(materials.chunks.length).toBe(4);
    const past = JSON.stringify(await readJson(path.join(dir, "study", "past-questions.json")));
    for (const sample of SAMPLES) expect(past).toContain(pastBlock(sample));
    expect(past).not.toContain(SHORT_BLOCK);
    expect(result.data!.style.name).toBeTruthy();
    expect(result.data!.materials.topics).toHaveLength(4);
    expect(lines.some((l) => /^ok \S.* \(\d+(\.\d+)?s\)$/.test(l))).toBe(true);
    expect(lines.some((l) => l.includes("the first sample is primary; reorder `course.json` to change it"))).toBe(true);
  });

  it("prep prints each ignored file", async () => {
    const made = await makeCourse({ "notes.txt": "hello", ".DS_Store": "x", "study/old.pdf": "x" });
    cleanups.push(made.cleanup);
    const { io, lines } = studyIo();
    expect((await prep(made.dir, io, {})).error).toBeNull();
    expect(lines).toContain("ignored: notes.txt (unsupported type)");
    expect(lines.filter((l) => l.startsWith("ignored:"))).toHaveLength(1);
  });

  it("prep prints the structure and units", async () => {
    const dir = await course();
    const { io, lines } = studyIo();
    expect((await prep(dir, io, {})).error).toBeNull();
    const has = (text: string) => lines.some((l) => l.includes(text));
    expect(has("Concepts: multiple_choice×3, short_answer×1 (10 points)")).toBe(true);
    expect(has("Applications: multiple_choice×3, short_answer×1 (10 points)")).toBe(true);
    expect(has("total 20 points, 30 minutes, primary sample 2024-final.pdf")).toBe(true);
    expect(has("unit 1: Foundations (2 topics, 2 pages)")).toBe(true);
    expect(has("unit 2: Applications of the method (2 topics, 2 pages)")).toBe(true);
  });

  it("an owner-edited style.json survives prep, and --redo replaces it", async () => {
    const dir = await course();
    expect((await prep(dir, studyIo().io, {})).error).toBeNull();
    const styleFile = path.join(dir, "study", "style.json");
    const generated = await readFile(styleFile, "utf8");
    const edited = JSON.stringify({ ...(JSON.parse(generated) as object), general_instructions: "OWNER EDIT" }, null, 2);
    await writeFile(styleFile, edited);

    expect((await prep(dir, studyIo().io, {})).error).toBeNull();
    expect(await readFile(styleFile, "utf8")).toBe(edited);

    expect((await prep(dir, studyIo().io, { redo: true })).error).toBeNull();
    expect(await readFile(styleFile, "utf8")).toBe(generated);
  });
});

describe.skipIf(!hasChrome)("exam and key", () => {
  it(
    "exam writes mock-1 with exam.pdf, exam.json and key.json, and exam.json holds no key fields",
    async () => {
      const dir = await course();
      const { io, lines } = studyIo();
      expect((await prep(dir, io, {})).error).toBeNull();
      const result = await exam(dir, io, {});
      expect(result.error).toBeNull();
      expect(result.data!.number).toBe(1);
      expect(result.data!.pages).toBeGreaterThan(0);
      expect(existsSync(path.resolve(dir, result.data!.pdf))).toBe(true);
      for (const file of ["exam.pdf", "exam.json", "key.json", "blueprint.json"]) expect(existsSync(mockFile(dir, 1, file))).toBe(true);
      expect((await readFile(mockFile(dir, 1, "exam.pdf"))).subarray(0, 4).toString()).toBe("%PDF");

      const raw = await readFile(mockFile(dir, 1, "exam.json"), "utf8");
      const rendered = RenderedExamSchema.parse(JSON.parse(raw));
      expect(rendered.questions).toHaveLength(8);
      expect(rendered.total_points).toBe(20);
      for (const q of rendered.questions) {
        expect(Object.keys(q)).not.toEqual(expect.arrayContaining(["rubric"]));
        for (const field of ["answer", "rubric", "reference_solution_md", "common_mistakes"]) expect(q).not.toHaveProperty(field);
      }
      expect(raw).not.toMatch(/REFSOL-|RUBRIC-/);
      const keyFile = AnswerKeySchema.parse(await readJson(mockFile(dir, 1, "key.json")));
      expect(keyFile.entries).toHaveLength(8);
      expect(keyFile.entries.at(-1)!.rubric).not.toBeNull();

      expect(lines.some((l) => l.startsWith("mock 1: 8 questions, ") && l.includes("study/mock-1/exam.pdf"))).toBe(true);
    },
    180_000,
  );

  it(
    "a second exam writes mock-2 and avoids mock-1's questions",
    async () => {
      const dir = await course();
      const { io, llm } = studyIo();
      expect((await prep(dir, io, {})).error).toBeNull();
      expect((await exam(dir, io, {})).error).toBeNull();
      const mock1 = RenderedExamSchema.parse(await readJson(mockFile(dir, 1, "exam.json")));
      const before = llm.requests.length;
      const second = await exam(dir, io, {});
      expect(second.error).toBeNull();
      expect(second.data!.number).toBe(2);
      for (const file of ["exam.pdf", "exam.json", "key.json"]) expect(existsSync(mockFile(dir, 2, file))).toBe(true);

      const writers = llm.requests.slice(before).filter((r) => r.schema_name === "written_question").map((r) => llm.textOf(r));
      expect(writers.length).toBeGreaterThan(0);
      for (const q of mock1.questions) expect(writers.some((text) => text.includes(q.prompt_md))).toBe(true);
      // The past exams' own questions are avoided too.
      for (const sample of SAMPLES) expect(writers.every((text) => text.includes(pastBlock(sample)))).toBe(true);
      const mock2 = RenderedExamSchema.parse(await readJson(mockFile(dir, 2, "exam.json")));
      const first = new Set(mock1.questions.map((q) => q.prompt_md));
      expect(mock2.questions.every((q) => !first.has(q.prompt_md))).toBe(true);
    },
    240_000,
  );

  it(
    "exam honours the question count and the minutes",
    async () => {
      const dir = await course();
      const { io } = studyIo();
      expect((await prep(dir, io, {})).error).toBeNull();
      const result = await exam(dir, io, { questions: 4, minutes: 15 });
      expect(result.error).toBeNull();
      const rendered = RenderedExamSchema.parse(await readJson(mockFile(dir, 1, "exam.json")));
      expect(rendered.questions).toHaveLength(4);
      expect(rendered.time_limit_minutes).toBe(15);
    },
    180_000,
  );

  it(
    "a failed exam keeps mock-1's number, records round 2 for the failed slot, and the rerun asks for round 2 only for that slot",
    async () => {
      const dir = await course();
      const { io, llm, control, lines } = studyIo();
      expect((await prep(dir, io, {})).error).toBeNull();

      control.failApplicationsShortAnswer = true;
      const failed = await exam(dir, io, {});
      expect(failed.error).not.toBeNull();
      expect(existsSync(mockFile(dir, 1, "exam.pdf"))).toBe(false);
      expect(existsSync(mockFile(dir, 1, "exam.json"))).toBe(false);
      expect(await readJson(mockFile(dir, 1, "rounds.json"))).toEqual({ "8": 2 });
      expect(lines.some((l) => l.startsWith("question 8 failed:") && l.endsWith("(rerun to try again)"))).toBe(true);

      control.failApplicationsShortAnswer = false;
      const before = llm.requests.length;
      const rerun = await exam(dir, io, {});
      expect(rerun.error).toBeNull();
      expect(rerun.data!.number).toBe(1);
      expect(existsSync(mockFile(dir, 1, "exam.pdf"))).toBe(true);
      expect(existsSync(path.join(dir, "study", "mock-2"))).toBe(false);

      const writers = llm.requests.slice(before).filter((r) => r.schema_name === "written_question");
      const round2 = writers.filter((r) => /Round 2/.test(llm.textOf(r)));
      expect(round2.length).toBeGreaterThan(0);
      for (const r of round2) expect(r.system).toMatch(/- Type: short answer[\s\S]*- Section: Applications/);
      const others = writers.filter((r) => !round2.includes(r));
      expect(others.length).toBeGreaterThanOrEqual(7);
      for (const r of others) expect(llm.textOf(r)).not.toMatch(/Round \d/);
    },
    240_000,
  );

  it(
    "a re-made mock avoids every other mock, not only lower-numbered ones",
    async () => {
      const dir = await course();
      const { io, llm } = studyIo();
      expect((await prep(dir, io, {})).error).toBeNull();
      expect((await exam(dir, io, {})).error).toBeNull();
      expect((await exam(dir, io, {})).error).toBeNull();
      const mock2 = RenderedExamSchema.parse(await readJson(mockFile(dir, 2, "exam.json")));
      await rm(mockFile(dir, 1, "exam.json"));
      const before = llm.requests.length;
      const again = await exam(dir, io, {});
      expect(again.data?.number).toBe(1);
      const writers = llm.requests.slice(before).filter((r) => r.schema_name === "written_question").map((r) => llm.textOf(r));
      for (const q of mock2.questions) expect(writers.some((text) => text.includes(q.prompt_md))).toBe(true);
    },
    300_000,
  );

  it(
    "a mock keeps its sources: key works from sources.json, and falls back to materials.json for an older mock",
    async () => {
      const dir = await course();
      const { io } = studyIo();
      expect((await prep(dir, io, {})).error).toBeNull();
      expect((await exam(dir, io, {})).error).toBeNull();
      const rendered = RenderedExamSchema.parse(await readJson(mockFile(dir, 1, "exam.json")));
      const sources = MaterialSetSchema.shape.chunks.parse(await readJson(mockFile(dir, 1, "sources.json")));
      const cited = new Set(rendered.questions.flatMap((q) => q.source_chunk_ids));
      expect(sources.length).toBeGreaterThan(0);
      expect(sources.map((c) => c.id).sort()).toEqual([...cited].sort());

      const materialsFile = path.join(dir, "study", "materials.json");
      const kept = await readFile(materialsFile);
      await rm(materialsFile);
      expect((await key(dir, 1, io)).error).toBeNull();
      await writeFile(materialsFile, kept);
      await rm(mockFile(dir, 1, "sources.json"));
      expect((await key(dir, 1, io)).error).toBeNull();
    },
    240_000,
  );

  it(
    "key writes key.pdf",
    async () => {
      const dir = await course();
      const { io } = studyIo();
      expect((await prep(dir, io, {})).error).toBeNull();
      expect((await exam(dir, io, {})).error).toBeNull();
      expect(existsSync(mockFile(dir, 1, "key.pdf"))).toBe(false);
      const result = await key(dir, 1, io);
      expect(result.error).toBeNull();
      expect(existsSync(path.resolve(dir, result.data!.pdf))).toBe(true);
      expect(existsSync(mockFile(dir, 1, "key.pdf"))).toBe(true);
      expect((await readFile(mockFile(dir, 1, "key.pdf"))).subarray(0, 4).toString()).toBe("%PDF");
    },
    180_000,
  );
});

describe("exam failures need no browser", () => {
  it("a failed exam writes no exam.json or exam.pdf and records round 2 for the failed slot", async () => {
    const dir = await course();
    const { io, control, lines } = studyIo();
    expect((await prep(dir, io, {})).error).toBeNull();
    control.failApplicationsShortAnswer = true;
    const failed = await exam(dir, io, {});
    expect(failed.error).not.toBeNull();
    expect(existsSync(mockFile(dir, 1, "exam.pdf"))).toBe(false);
    expect(existsSync(mockFile(dir, 1, "exam.json"))).toBe(false);
    expect(await readJson(mockFile(dir, 1, "rounds.json"))).toEqual({ "8": 2 });
    expect(lines.some((l) => l.startsWith("question 8 failed:") && l.endsWith("(rerun to try again)"))).toBe(true);
  }, 60_000);

  it("a spend-cap stop does not bump rounds", async () => {
    const dir = await course();
    const { io, llm } = studyIo();
    expect((await prep(dir, io, {})).error).toBeNull();
    const stopped = {
      ...llm,
      structured: async <T,>(request: Parameters<typeof llm.structured<T>>[0]) =>
        request.schema_name === "written_question" && /- Section: Applications/.test(request.system) && /- Type: short answer/.test(request.system)
          ? err<never>("spend cap reached", 402)
          : llm.structured(request),
    };
    const result = await exam(dir, { ...io, deps: { ...io.deps, llm: stopped } }, {});
    expect(result.error).not.toBeNull();
    expect(existsSync(mockFile(dir, 1, "exam.json"))).toBe(false);
    expect(existsSync(mockFile(dir, 1, "rounds.json"))).toBe(false);
  }, 60_000);

  it("key for a mock that does not exist is an error", async () => {
    const dir = await course();
    const { io } = studyIo();
    expect((await prep(dir, io, {})).error).toBeNull();
    expect((await key(dir, 7, io)).error).not.toBeNull();
  });
});
