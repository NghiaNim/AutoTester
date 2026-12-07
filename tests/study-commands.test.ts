import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromePath } from "@/lib/render/chrome";
import { AnswerKeySchema, MaterialSetSchema, ReadingSetSchema, RenderedExamSchema, StyleProfileSchema } from "@/lib/schemas";
import { renderFilledPages, simulateResponses } from "@/evals/lib/simulate-submission";
import { checkPages, exam, grade, gradeMock, key, mockSources, prep, readMock, saveConfirmedReadings, structureLine } from "@/lib/study/commands";
import { isOwnerEdited, openWorkspace, writeConfirmed, writeGenerated } from "@/lib/study/workspace";
import { CourseSchema } from "@/lib/study/course";
import { err } from "@/lib/utils/result";
import type { FakeReply } from "./helpers/fake-llm";
import { FAKE_STYLE, MATERIALS, SAMPLES, makeCourse, pastBlock, studyIo, SHORT_BLOCK } from "./helpers/study-course";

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

  it("a section title template is printed with its points filled in and its topic marked, not as raw placeholders", () => {
    expect(structureLine("I. {topic} ({points} points)", "multiple_choice×8, short_answer×2", 25)).toBe("I. <topic> (25 points): multiple_choice×8, short_answer×2");
    expect(structureLine("Concepts", "multiple_choice×3, short_answer×1", 10)).toBe("Concepts: multiple_choice×3, short_answer×1 (10 points)");
  });

  it("prep says which files are past exams and which are materials, and names each unit's topics", async () => {
    const dir = await course();
    const { io, lines } = studyIo();
    expect((await prep(dir, io, {})).error).toBeNull();
    expect(lines).toContain(`past exams: ${SAMPLES.join(", ")}`);
    expect(lines).toContain(`materials: ${MATERIALS.join(", ")}`);
    const unit1 = lines.findIndex((l) => l.startsWith("unit 1: Foundations"));
    const unit2 = lines.findIndex((l) => l.startsWith("unit 2: Applications of the method"));
    expect(lines.slice(unit1 + 1, unit2)).toEqual(["  - Alpha basics", "  - Alpha limits"]);
    expect(lines.slice(unit2 + 1, unit2 + 3)).toEqual(["  - Beta basics", "  - Beta limits"]);
  });

  it("prep stops before any model call when a past exam is given as several photos", async () => {
    const made = await makeCourse({ "2023-final-p1.jpg": "x", "2023-final-p2.jpeg": "x", "2022-quiz.png": "x" });
    cleanups.push(made.cleanup);
    const { io, llm } = studyIo();
    const result = await prep(made.dir, io, {});
    expect(result.error).toBe(
      "past exams given as photos: 2022-quiz.png, 2023-final-p1.jpg, 2023-final-p2.jpeg. Combine each exam's pages into one PDF (one file per exam), then rerun prep.",
    );
    expect(llm.requests).toHaveLength(0);
  });

  it("prep's advice for a PDF range the reader keeps failing names the --fresh command, in one clean sentence", async () => {
    const dir = await course();
    const { io } = studyIo({
      pdf_pages: (request) => {
        const text = request.user.map((p) => (p.type === "text" ? p.text : "")).join("\n");
        const [, file = "", count = "1"] = /File (\S+), pages \d+ to \d+: this file has (\d+) page/.exec(text) ?? [];
        const all = Array.from({ length: Number(count) }, (_, i) => ({ page: i + 1, text: `Page ${i + 1} text of ${file} with several words in it.` }));
        return { pages: file.includes("week1") ? all.slice(1) : all };
      },
    });
    const result = await prep(dir, io, {});
    expect(result.error).toMatch(/^materials\.json: week1-slides\.pdf: pages 1.\d+ could not be read: missing page\(s\) 1; the reader's failing answers are cached/);
    expect(result.error).toContain("Rerun with `npm run study -- prep <course folder> --fresh`; --fresh reads every file prep reads again, about the cost of the first prep.");
    expect(result.error).not.toContain("..");
    expect(result.error).not.toMatch(/Fix the lecture files/);
  });

  it("a single photo of a past exam is still allowed", async () => {
    const made = await makeCourse({ "2022-quiz.png": "x" });
    cleanups.push(made.cleanup);
    const { io } = studyIo({ image_text: { text: "Past quiz question: explain why the frobnicator converges as the step size shrinks.", has_content: true } });
    const result = await prep(made.dir, io, {});
    expect(result.error).toBeNull();
    expect(CourseSchema.parse(await readJson(path.join(made.dir, "course.json"))).samples).toContain("2022-quiz.png");
  });

  it("prep refuses a course.json entry outside the course folder, before any model call", async () => {
    for (const entry of ["../outside.pdf", path.join(path.sep, "tmp", "elsewhere.pdf")]) {
      const dir = await course();
      // The file exists beside the course folder, so only the folder check can stop it.
      await writeFile(path.join(path.dirname(dir), "outside.pdf"), await readFile(path.join(dir, MATERIALS[0]!)));
      await writeFile(path.join(dir, "course.json"), JSON.stringify({ schema_version: 1, name: "c", samples: SAMPLES, materials: [...MATERIALS, entry] }));
      const { io, llm } = studyIo();
      const result = await prep(dir, io, {});
      expect(result.error).toBe(`course.json lists ${entry}, which is outside the course folder`);
      expect(llm.requests).toHaveLength(0);
    }
  });

  it("prep and exam name supported files that course.json does not list", async () => {
    const dir = await course();
    expect((await prep(dir, studyIo().io, {})).error).toBeNull();
    await writeFile(path.join(dir, "week3-slides.pdf"), await readFile(path.join(dir, MATERIALS[0]!)));
    await writeFile(path.join(dir, "notes.txt"), "not a supported type");

    const again = studyIo();
    expect((await prep(dir, again.io, {})).error).toBeNull();
    expect(again.lines).toContain("not in course.json (not used): week3-slides.pdf");
    expect(again.lines.filter((l) => l.startsWith("not in course.json"))).toHaveLength(1);

    const writing = studyIo();
    writing.control.failApplicationsShortAnswer = true;
    await exam(dir, writing.io, {});
    expect(writing.lines).toContain("not in course.json (not used): week3-slides.pdf");
  }, 60_000);

  it("prep and exam warn when materials.json was built from other files than course.json lists, and a rebuild keeps style.json", async () => {
    const dir = await course();
    expect((await prep(dir, studyIo().io, {})).error).toBeNull();
    const styleFile = path.join(dir, "study", "style.json");
    const edited = JSON.stringify({ ...(JSON.parse(await readFile(styleFile, "utf8")) as object), general_instructions: "OWNER EDIT" }, null, 2);
    await writeFile(styleFile, edited);
    await writeFile(path.join(dir, "week3-slides.pdf"), await readFile(path.join(dir, MATERIALS[0]!)));
    await writeFile(path.join(dir, "course.json"), JSON.stringify({ schema_version: 1, name: "intro-course", samples: SAMPLES, materials: [...MATERIALS, "week3-slides.pdf"] }));
    const warning = `study/materials.json was built from ${MATERIALS.join(", ")}; course.json lists ${[...MATERIALS, "week3-slides.pdf"].join(", ")}. Delete study/materials.json and rerun prep to rebuild only the materials.`;

    const again = studyIo();
    expect((await prep(dir, again.io, {})).error).toBeNull();
    expect(again.lines).toContain(warning);

    const writing = studyIo();
    writing.control.failApplicationsShortAnswer = true;
    await exam(dir, writing.io, {});
    expect(writing.lines).toContain(warning);

    await rm(path.join(dir, "study", "materials.json"));
    const rebuilt = studyIo();
    expect((await prep(dir, rebuilt.io, {})).error).toBeNull();
    expect(rebuilt.lines.some((l) => l.startsWith("study/materials.json was built from"))).toBe(false);
    const files = new Set(MaterialSetSchema.parse(await readJson(path.join(dir, "study", "materials.json"))).chunks.flatMap((c) => (c.source.kind === "file" ? [c.source.file] : [])));
    expect(files.has("week3-slides.pdf")).toBe(true);
    expect(await readFile(styleFile, "utf8")).toBe(edited);
  }, 60_000);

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
    "a mock whose writer repeats an earlier mock's question word for word, options included, is rejected as a near-duplicate",
    async () => {
      const dir = await course();
      const { io, llm, control } = studyIo();
      expect((await prep(dir, io, {})).error).toBeNull();
      expect((await exam(dir, io, {})).error).toBeNull();
      const mock1 = RenderedExamSchema.parse(await readJson(mockFile(dir, 1, "exam.json")));
      const copied = mock1.questions.find((q) => q.options !== null)!;
      const target = copied.options!.find((o) => o.text_md.startsWith("Verum"))!.label;
      control.replayTarget = target;
      const before = llm.requests.length;
      const second = await exam(dir, io, {});
      expect(second.error).toBeNull();
      expect(control.replayTarget).toBeNull();
      const mock2 = RenderedExamSchema.parse(await readJson(mockFile(dir, 2, "exam.json")));
      expect(mock2.questions.some((q) => q.prompt_md === copied.prompt_md)).toBe(false);
      const writers = llm.requests.slice(before).filter((r) => r.schema_name === "written_question").map((r) => llm.textOf(r));
      // Avoid items are numbered past-exam blocks first, then mock 1's questions in order.
      const past = (await readJson(path.join(dir, "study", "past-questions.json"))) as { samples: { questions: string[] }[] };
      const index = past.samples.reduce((n, sample) => n + sample.questions.length, 0) + mock1.questions.indexOf(copied) + 1;
      expect(writers.some((text) => text.includes(`rejected because the question is a near-duplicate of text to avoid ${index} (`))).toBe(true);
    },
    300_000,
  );

  it(
    "exam honours the question count and the minutes",
    async () => {
      const dir = await course();
      const { io, lines } = studyIo();
      expect((await prep(dir, io, {})).error).toBeNull();
      const result = await exam(dir, io, { questions: 4, minutes: 15 });
      expect(result.error).toBeNull();
      const rendered = RenderedExamSchema.parse(await readJson(mockFile(dir, 1, "exam.json")));
      expect(rendered.questions).toHaveLength(4);
      expect(rendered.time_limit_minutes).toBe(15);
      // The time limit is printed with the page count.
      expect(lines).toContain(`mock 1: 4 questions, ${result.data!.pages} page${result.data!.pages === 1 ? "" : "s"}, 15 minutes → study/mock-1/exam.pdf`);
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
      const ws = openWorkspace(dir);
      const own = await mockSources(ws, ws.mockDir(1), "fix");
      expect(own.data).toEqual(sources);
      await rm(mockFile(dir, 1, "sources.json"));
      expect((await key(dir, 1, io)).error).toBeNull();
      // Without sources.json the key's sources are the chunks of materials.json, all of them.
      const fallback = await mockSources(ws, ws.mockDir(1), "fix");
      expect(fallback.error).toBeNull();
      expect(fallback.data).toEqual(MaterialSetSchema.parse(await readJson(materialsFile)).chunks);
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

describe.skipIf(!hasChrome)("read and grade as separate steps", () => {
  const textOf = (request: { user: { type: string; text?: string }[] }) => request.user.map((p) => (p.type === "text" ? p.text ?? "" : "")).join("\n");
  let dir = "";
  let cleanup: () => Promise<void> = async () => undefined;
  afterAll(async () => cleanup());
  let photos = "";
  let foreign = "";
  let io: ReturnType<typeof studyIo>;
  let simulated: Record<number, { option?: string; text?: string } | null> = {};
  const reads = () => io.llm.requests.filter((r) => r.schema_name === "page_reading").length;

  beforeAll(async () => {
    const made = await makeCourse();
    cleanup = made.cleanup;
    dir = made.dir;
    const extra: Record<string, FakeReply> = {
      page_reading: (request) => ({
        questions: [...textOf(request).matchAll(/Question (\d+)/g)].map((m) => {
          const number = Number(m[1]);
          const mark = simulated[number];
          return mark ? { number, state: "answered", selected_option: mark.option ?? null, transcription: mark.text ?? null, confidence: 0.95 } : { number, state: "blank", selected_option: null, transcription: null, confidence: 0.95 };
        }),
      }),
      open_grade: (request) => ({
        criteria: [...textOf(request).matchAll(/^Step \d+: (.+) \((\d+(?:\.\d+)?) points\)$/gm)].map((m) => ({ criterion_name: m[1]!, level: null, points_earned: Number(m[2]), reasoning: "complete" })),
        feedback: "FAKE-GRADER-FEEDBACK",
        confidence: 0.9,
      }),
    };
    io = studyIo(extra);
    expect((await prep(dir, io.io, {})).error).toBeNull();
    expect((await exam(dir, io.io, {})).error).toBeNull();
    const style = StyleProfileSchema.parse(await readJson(path.join(dir, "study", "style.json")));
    const mock = RenderedExamSchema.parse(await readJson(mockFile(dir, 1, "exam.json")));
    const answers = AnswerKeySchema.parse(await readJson(mockFile(dir, 1, "key.json")));
    const sim = simulateResponses(mock, answers);
    simulated = sim.responses;
    // A page of another exam, for the page check.
    expect((await exam(dir, io.io, {})).error).toBeNull();
    const other = RenderedExamSchema.parse(await readJson(mockFile(dir, 2, "exam.json")));
    const otherSim = simulateResponses(other, AnswerKeySchema.parse(await readJson(mockFile(dir, 2, "key.json"))));
    const otherPages = await renderFilledPages(other, style.layout, otherSim.responses);
    expect(otherPages.error).toBeNull();
    foreign = path.join(dir, "foreign-page.png");
    await writeFile(foreign, otherPages.data![0]!.bytes);
    const filled = await renderFilledPages(mock, style.layout, sim.responses);
    expect(filled.error).toBeNull();
    const pages = filled.data!;
    photos = path.join(dir, "photos");
    await mkdir(photos);
    // Page 2 is never photographed; page 1 is photographed twice.
    for (const file of [...pages.filter((p) => p.name !== "page-2.png"), { ...pages[0]!, name: "page-1-again.png" }]) await writeFile(path.join(photos, file.name), file.bytes);
  }, 600_000);

  const reset = async () => {
    for (const f of ["readings.json", "grade.json", "report.html"]) await rm(mockFile(dir, 1, f), { force: true });
    await rm(path.join(dir, "study", ".generated.json"), { force: true });
  };

  it(
    "grade still reads then grades (existing tests unchanged)",
    async () => {
      await reset();
      const lines: string[] = [];
      const result = await grade(dir, 1, [photos], { ...io.io, log: (l) => lines.push(l) });
      expect(result.error).toBeNull();
      for (const f of ["readings.json", "grade.json", "report.html", "key.pdf"]) expect(existsSync(mockFile(dir, 1, f))).toBe(true);
      const i = (re: RegExp) => lines.findIndex((l) => re.test(l));
      expect(i(/^ok read photos/)).toBeGreaterThanOrEqual(0);
      expect(lines.filter((l) => l.startsWith("pages: "))).toHaveLength(1);
      expect(i(/^ok read photos/)).toBeLessThan(i(/^pages: /));
      expect(i(/^pages: /)).toBeLessThan(i(/^ok grade/));
    },
    120_000,
  );

  it(
    "readMock then gradeMock gives the same report as grade",
    async () => {
      await reset();
      expect((await grade(dir, 1, [photos], io.io)).error).toBeNull();
      const viaGrade = await readFile(mockFile(dir, 1, "grade.json"), "utf8");
      const readingsViaGrade = await readFile(mockFile(dir, 1, "readings.json"), "utf8");
      await reset();
      const missing = await gradeMock(dir, 1, [photos], io.io);
      expect(missing.error).toMatch(/read the photos first/i);

      const read = await readMock(dir, 1, [photos], io.io);
      expect(read.error).toBeNull();
      expect(read.data!.readings.page_report).toMatchObject({ missing: [2], duplicate: [1] });
      expect(existsSync(mockFile(dir, 1, "grade.json"))).toBe(false);
      expect(await readFile(mockFile(dir, 1, "readings.json"), "utf8")).toBe(readingsViaGrade);

      const graded = await gradeMock(dir, 1, [photos], io.io, { time_used_minutes: null, minutes_late: 0 });
      expect(graded.error).toBeNull();
      expect(await readFile(mockFile(dir, 1, "grade.json"), "utf8")).toBe(viaGrade);
      expect(existsSync(mockFile(dir, 1, "report.html"))).toBe(true);
      expect(existsSync(mockFile(dir, 1, "key.pdf"))).toBe(true);
      expect(io.llm.requests.filter((r) => r.schema_name === "open_grade").every((r) => r.user.some((p) => p.type === "image"))).toBe(true);
    },
    120_000,
  );

  it(
    "confirmed readings are used by gradeMock without reading again, even when they equal what was read",
    async () => {
      await reset();
      expect((await readMock(dir, 1, [photos], io.io)).error).toBeNull();
      const same = ReadingSetSchema.parse(await readJson(mockFile(dir, 1, "readings.json")));
      expect((await saveConfirmedReadings(dir, 1, { ...same, exam_id: "someone-else" })).error).not.toBeNull();
      expect((await saveConfirmedReadings(dir, 1, { nope: true })).error).not.toBeNull();
      expect((await saveConfirmedReadings(dir, 1, same)).error).toBeNull();
      expect(await isOwnerEdited(openWorkspace(dir), "mock-1/readings.json")).toBe(true);

      const before = reads();
      expect((await gradeMock(dir, 1, [photos], io.io)).error).toBeNull();
      expect((await grade(dir, 1, [photos], io.io)).error).toBeNull();
      expect(reads()).toBe(before);
    },
    120_000,
  );

  it("checkPages finds a missing and a duplicate page without a model call", async () => {
    await reset();
    expect(existsSync(mockFile(dir, 1, "readings.json"))).toBe(false);
    const before = io.llm.requests.length;
    const checked = await checkPages(dir, 1, [photos, foreign]);
    expect(checked.error).toBeNull();
    expect(checked.data!.report).toMatchObject({ missing: [2], duplicate: [1] });
    expect(checked.data!.report.foreign).toHaveLength(1);
    expect(checked.data!.report.foreign[0]!.upload_index).toBe(checked.data!.pageForUpload.length - 1);
    expect(checked.data!.pageForUpload).toContain(null);
    expect(checked.data!.pageForUpload.filter((p) => p === 1)).toHaveLength(1);
    expect(checked.data!.pageForUpload.at(-1)).toBeNull();
    expect(io.llm.requests.length).toBe(before);
    expect((await checkPages(dir, 9, [photos])).error).not.toBeNull();
  }, 60_000);
});

describe("read and grade steps that need no browser", () => {
  const rd = (name: string) => readFile(path.join(name), "utf8");
  const box = { part: null, x: 72, y: 100, width: 400, height: 80 };
  const mockExam = RenderedExamSchema.parse({
    schema_version: 1,
    id: "ex-min1",
    title: "Minimal mock",
    version: 1,
    general_knowledge: false,
    time_limit_minutes: 30,
    general_instructions: "",
    total_points: 2,
    sections: [{ id: "s1", title: "Concepts", instructions: "Answer all." }],
    questions: [
      { number: 1, section_id: "s1", type: "multiple_choice", prompt_md: "Which?", options: ["A", "B", "C", "D"].map((label) => ({ label, text_md: `Choice ${label}` })), matching: null, parts: null, points: 2, answer_space: { kind: "mark_option", lines: 0 }, topic_id: "t1", source_chunk_ids: ["c1"] },
    ],
    layout_manifest: { paper_size: "letter", unit: "pt", page_count: 1, pages: [{ page: 1, qr_payload: "MTS1:ex-min1:1/1", questions: [{ number: 1, answer_boxes: [box] }] }] },
  });
  const mockKey = { schema_version: 1, exam_id: "ex-min1", entries: [{ number: 1, answer: { kind: "option", label: "B" }, reference_solution_md: "B", rubric: null, common_mistakes: [] }] };
  const mockMaterials = MaterialSetSchema.parse({
    schema_version: 1,
    id: "mat-1",
    chunks: [{ id: "c1", text: "chunk one", source: { kind: "file", file: "week1-slides.pdf", page: 1, slide: null } }],
    topics: [{ id: "t1", name: "Alpha", weight: 1, chunk_ids: ["c1"], excluded: false, unit: "Foundations" }],
    topic_list_only: false,
  });
  const validReadings = {
    schema_version: 1,
    exam_id: "ex-min1",
    page_report: { expected_pages: 1, missing: [], duplicate: [], foreign: [] },
    readings: [{ number: 1, state: "answered", transcription: null, selected_option: "B", confidence: 0.9, page: 1 }],
  };

  async function minimalCourse() {
    const dir = await mkdtemp(path.join(tmpdir(), "mts-min-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const study = path.join(dir, "study");
    await mkdir(path.join(study, "mock-1"), { recursive: true });
    await writeFile(path.join(study, "style.json"), JSON.stringify(StyleProfileSchema.parse(FAKE_STYLE)));
    await writeFile(path.join(study, "materials.json"), JSON.stringify(mockMaterials));
    await writeFile(path.join(study, "mock-1", "exam.json"), JSON.stringify(mockExam));
    await writeFile(path.join(study, "mock-1", "key.json"), JSON.stringify(mockKey));
    return dir;
  }

  it("gradeMock says to read the photos first when readings.json is missing", async () => {
    const dir = await minimalCourse();
    const io = studyIo();
    const result = await gradeMock(dir, 1, [], io.io);
    expect(result.error).toMatch(/read the photos first/i);
    expect(io.llm.requests).toHaveLength(0);
  });

  it("saveConfirmedReadings refuses an invalid payload readably and a wrong exam_id, and writes nothing", async () => {
    const dir = await minimalCourse();
    const file = mockFile(dir, 1, "readings.json");
    const bad = await saveConfirmedReadings(dir, 1, { nope: true });
    expect(bad.error).toMatch(/not valid/i);
    expect(bad.error).not.toMatch(/[{}[\]]/);
    const wrong = await saveConfirmedReadings(dir, 1, { ...validReadings, exam_id: "someone-else" });
    expect(wrong.error).toMatch(/someone-else/);
    expect(existsSync(file)).toBe(false);
    expect((await saveConfirmedReadings(dir, 1, validReadings)).error).toBeNull();
    expect(await isOwnerEdited(openWorkspace(dir), "mock-1/readings.json")).toBe(true);
  });

  it("writeConfirmed leaves other files' hash records intact, and drops only its own", async () => {
    const dir = await minimalCourse();
    const ws = openWorkspace(dir);
    await writeGenerated(ws, "mock-1/grade.json", "{}");
    await writeGenerated(ws, "mock-1/readings.json", "generated");
    expect(await isOwnerEdited(ws, "mock-1/readings.json")).toBe(false);
    await writeConfirmed(ws, "mock-1/readings.json", "generated");
    expect(await isOwnerEdited(ws, "mock-1/readings.json")).toBe(true);
    expect(await isOwnerEdited(ws, "mock-1/grade.json")).toBe(false);
    const record = JSON.parse(await rd(path.join(dir, "study", ".generated.json"))) as Record<string, string>;
    expect(Object.keys(record)).toEqual(["mock-1/grade.json"]);
  });

  it("checkPages and saveConfirmedReadings on a mock that does not exist are errors", async () => {
    const dir = await minimalCourse();
    const photo = path.join(dir, "p.png");
    await writeFile(photo, new Uint8Array([1, 2, 3]));
    expect((await checkPages(dir, 7, [photo])).error).toMatch(/mock 7 does not exist/);
    expect((await saveConfirmedReadings(dir, 7, validReadings)).error).toMatch(/mock 7 does not exist/);
    expect(existsSync(mockFile(dir, 7, "readings.json"))).toBe(false);
  });
});
