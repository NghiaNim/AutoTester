import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CourseSchema, classify, discoverCourse } from "@/lib/study/course";
import { prep } from "@/lib/study/commands";
import { pastQuestionTexts } from "@/lib/study/past-questions";
import { isOwnerEdited, openWorkspace, writeGenerated } from "@/lib/study/workspace";
import { COURSE_NAME, MATERIALS, SAMPLES, makeCourse, studyIo } from "./helpers/study-course";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((c) => c()));
});
async function course(extra: Record<string, string | Uint8Array> = {}) {
  const made = await makeCourse(extra);
  cleanups.push(made.cleanup);
  return made.dir;
}

describe("classify", () => {
  it("classifies exams and lectures by name", () => {
    expect(classify("fall25-bio101-final.pdf")).toBe("sample");
    expect(classify("fall26-bio101-lecture5.pdf")).toBe("material");
    expect(classify(".DS_Store")).toBeNull();
    expect(classify("notes.key")).toBeNull();
  });

  it("reads - _ and . as word breaks, and ignores hidden files, course.json and the study folder", () => {
    expect(classify("2024_midterm.pdf")).toBe("sample");
    expect(classify("practice.test.docx")).toBe("sample");
    expect(classify("quiz-3.txt")).toBeNull();
    expect(classify("week1-slides.pdf")).toBe("material");
    expect(classify("latest-slides.pdf")).toBe("material");
    expect(classify(".hidden-final.pdf")).toBeNull();
    expect(classify("course.json")).toBeNull();
    expect(classify("study/mock-1/exam.pdf")).toBeNull();
    expect(classify("study/final.pdf")).toBeNull();
  });
});

describe("discoverCourse", () => {
  it("discoverCourse ignores the study folder and course.json", async () => {
    const dir = await course({
      "course.json": "{}",
      ".DS_Store": "x",
      "notes.key": "x",
      "study/old-final.pdf": "x",
      "study/mock-1/exam.pdf": "x",
    });
    const found = await discoverCourse(dir);
    expect(CourseSchema.safeParse(found).success).toBe(true);
    expect(found.name).toBe(COURSE_NAME);
    expect(found.samples).toEqual(SAMPLES);
    expect(found.materials).toEqual(MATERIALS);
  });
});

describe("pastQuestionTexts", () => {
  it("keeps blocks of 8 or more words, split on blank lines", () => {
    const long = "Which of the following statements about the frobnicator is true in general?";
    const texts = pastQuestionTexts([
      { page: 1, text: `Name and student number\n\n${long}\nA. one\nB. two\n\nPage 1 of 4` },
      { page: 2, text: `\n\n${long.replace("frobnicator", "gizmo")}` },
    ]);
    expect(texts.some((t) => t.includes(long))).toBe(true);
    expect(texts.some((t) => t.includes("gizmo"))).toBe(true);
    expect(texts.some((t) => t.includes("Name and student number"))).toBe(false);
    expect(texts.some((t) => t.includes("Page 1 of 4"))).toBe(false);
  });
});

describe("workspace", () => {
  it("records what it generated and notices an owner edit", async () => {
    const dir = await course();
    const ws = openWorkspace(dir);
    expect(ws.dir).toBe(dir);
    expect(ws.study).toBe(path.join(dir, "study"));
    expect(ws.mockDir(2)).toBe(path.join(dir, "study", "mock-2"));
    expect(await isOwnerEdited(ws, "style.json")).toBe(false); // absent
    await writeGenerated(ws, "style.json", "{}");
    expect(existsSync(path.join(ws.study, ".generated.json"))).toBe(true);
    expect(await isOwnerEdited(ws, "style.json")).toBe(false);
    await writeFile(path.join(ws.study, "style.json"), '{"edited":true}');
    expect(await isOwnerEdited(ws, "style.json")).toBe(true);
    await writeGenerated(ws, "style.json", "{}");
    expect(await isOwnerEdited(ws, "style.json")).toBe(false);
  });
});

describe("course.json", () => {
  it("a file the owner moved in course.json stays where they put it on the next prep", async () => {
    const dir = await course();
    const first = studyIo();
    const made = await prep(dir, first.io, {});
    expect(made.error).toBeNull();
    const courseFile = path.join(dir, "course.json");
    const written = CourseSchema.parse(JSON.parse(await readFile(courseFile, "utf8")));
    expect(written).toMatchObject({ schema_version: 1, name: COURSE_NAME, samples: SAMPLES, materials: MATERIALS });

    // The owner decides the midterm is lecture material, not a sample.
    await writeFile(courseFile, JSON.stringify({ ...written, samples: ["2024-final.pdf"], materials: [...written.materials, "2025-midterm.pdf"] }, null, 2));
    const second = studyIo();
    const again = await prep(dir, second.io, { redo: true });
    expect(again.error).toBeNull();
    const after = CourseSchema.parse(JSON.parse(await readFile(courseFile, "utf8")));
    expect(after.samples).toEqual(["2024-final.pdf"]);
    expect(after.materials).toContain("2025-midterm.pdf");
    const materials = JSON.parse(await readFile(path.join(dir, "study", "materials.json"), "utf8")) as { chunks: { source: { file?: string } }[] };
    expect(materials.chunks.some((c) => c.source.file === "2025-midterm.pdf")).toBe(true);
    const style = JSON.parse(await readFile(path.join(dir, "study", "style.json"), "utf8")) as { source_samples: string[] };
    expect(style.source_samples).toEqual(["2024-final.pdf"]);
  });
});
