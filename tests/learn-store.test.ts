import { readdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openLearnStore } from "@/lib/learn/store";
import { IsoDateTimeSchema } from "@/lib/schemas";
import { VIEW_EXAM, VIEW_KEY, VIEW_SET, tempDir, tinyReport } from "./helpers/learn";

const bytes = (...values: number[]) => new Uint8Array(values);
const pdf = (name: string, data = bytes(1, 2, 3)) => ({ name, mime: "application/pdf", bytes: data });

/** Every file under `dir`, as paths relative to it. */
async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)));
}

let root: string;
let cleanup: () => Promise<void>;
let dir: string;

beforeEach(async () => {
  ({ root, cleanup } = await tempDir("mts-learn-store-"));
  dir = path.join(root, "learn");
});
afterEach(async () => cleanup());

describe("openLearnStore", () => {
  it("starts with an empty library in a new folder", async () => {
    const store = openLearnStore(dir);
    expect(store.dir).toBe(dir);
    const library = await store.library();
    expect(library.materials).toEqual([]);
    expect(library.quizzes).toEqual([]);
    expect(library.organize).toMatchObject({ state: "idle", error: null });
    expect(await store.materialSet()).toBeNull();
    expect(await store.inputs()).toEqual([]);
  });

  it("stores a material and gives back its bytes", async () => {
    const store = openLearnStore(dir);
    const material = await store.addMaterial(pdf("Lecture 5.pdf", bytes(9, 8, 7, 6)));
    expect(material).toMatchObject({ name: "Lecture 5.pdf", mime: "application/pdf", size: 4 });
    expect(material.id.length).toBeGreaterThan(0);
    expect(IsoDateTimeSchema.safeParse(material.added_at).success).toBe(true);

    expect((await store.library()).materials).toEqual([material]);
    const file = await store.materialFile(material.id);
    expect(file?.material).toEqual(material);
    expect([...file!.bytes]).toEqual([9, 8, 7, 6]);
    expect(await store.materialFile("no-such-id")).toBeNull();
  });

  it("keeps what it stored when opened again", async () => {
    const material = await openLearnStore(dir).addMaterial(pdf("a.pdf"));
    const again = openLearnStore(dir);
    expect((await again.library()).materials).toEqual([material]);
  });

  it("makes repeated names unique", async () => {
    const store = openLearnStore(dir);
    const names = [];
    for (let i = 0; i < 3; i++) names.push((await store.addMaterial(pdf("deck.pdf"))).name);
    expect(names).toEqual(["deck.pdf", "deck (2).pdf", "deck (3).pdf"]);
  });

  it("strips path separators from a name, so the file lands inside the folder", async () => {
    const store = openLearnStore(dir);
    const material = await store.addMaterial(pdf("../../x.pdf"));
    expect(material.name).toBe("x.pdf");
    const top = await readdir(root);
    expect(top).toEqual(["learn"]);
    expect((await filesUnder(root)).length).toBeGreaterThan(0);
    expect((await filesUnder(root)).every((f) => f.startsWith(`learn${path.sep}`))).toBe(true);
    expect([...(await store.materialFile(material.id))!.bytes]).toEqual([1, 2, 3]);
  });

  it("loses no material when many are added at once", async () => {
    const store = openLearnStore(dir);
    const added = await Promise.all(Array.from({ length: 10 }, (_, i) => store.addMaterial(pdf(`file-${i}.pdf`, bytes(i)))));
    const library = await store.library();
    expect(library.materials).toHaveLength(10);
    expect(new Set(added.map((m) => m.id)).size).toBe(10);
    expect(library.materials.map((m) => m.name).sort()).toEqual(added.map((m) => m.name).sort());

    const same = await Promise.all(Array.from({ length: 4 }, () => store.addMaterial(pdf("same.pdf"))));
    expect(new Set(same.map((m) => m.name)).size).toBe(4);
    expect((await store.library()).materials).toHaveLength(14);
  });

  it("removes a material and its file", async () => {
    const store = openLearnStore(dir);
    const a = await store.addMaterial(pdf("a.pdf"));
    const b = await store.addMaterial(pdf("b.pdf"));
    expect(await store.removeMaterial(a.id)).toBe(true);
    expect((await store.library()).materials).toEqual([b]);
    expect(await store.materialFile(a.id)).toBeNull();
    expect(await store.removeMaterial(a.id)).toBe(false);
    expect(await store.removeMaterial("no-such-id")).toBe(false);
  });

  it("gives the materials as pipeline inputs in the order they were added", async () => {
    const store = openLearnStore(dir);
    await store.addMaterial(pdf("first.pdf", bytes(1)));
    await store.addMaterial({ name: "second.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", bytes: bytes(2, 2) });
    const inputs = await store.inputs();
    expect(inputs.map((f) => [f.name, f.mime, [...f.bytes]])).toEqual([
      ["first.pdf", "application/pdf", [1]],
      ["second.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", [2, 2]],
    ]);
  });

  it("records the organize status", async () => {
    const store = openLearnStore(dir);
    await store.setOrganize({ state: "failed", error: "model down" });
    const { organize } = await store.library();
    expect(organize).toMatchObject({ state: "failed", error: "model down" });
    expect(IsoDateTimeSchema.safeParse(organize.updated_at).success).toBe(true);
    await store.setOrganize({ state: "ready", error: null });
    expect((await store.library()).organize).toMatchObject({ state: "ready", error: null });
  });

  it("saves and clears the material set", async () => {
    const store = openLearnStore(dir);
    await store.saveMaterialSet(VIEW_SET);
    expect(await openLearnStore(dir).materialSet()).toEqual(VIEW_SET);
    await store.saveMaterialSet(null);
    expect(await store.materialSet()).toBeNull();
  });

  it("creates quizzes q1, q2, … as running and updates their status", async () => {
    const store = openLearnStore(dir);
    const q1 = await store.createQuiz({ title: "Quiz: A", chunk_ids: ["c1", "c2"], size: 5, version: 1 });
    const q2 = await store.createQuiz({ title: "Quiz: B", chunk_ids: ["c3"], size: 10, version: 1 });
    expect([q1.id, q2.id]).toEqual(["q1", "q2"]);
    expect(q1).toMatchObject({ title: "Quiz: A", chunk_ids: ["c1", "c2"], size: 5, version: 1, status: { state: "running", error: null } });
    expect(IsoDateTimeSchema.safeParse(q1.created_at).success).toBe(true);

    await store.setQuizStatus("q1", { state: "failed", error: "writer down" });
    const quizzes = (await store.library()).quizzes;
    expect(quizzes.map((q) => q.id)).toEqual(["q1", "q2"]);
    expect(quizzes[0]!.status).toMatchObject({ state: "failed", error: "writer down" });
    expect(quizzes[1]!.status.state).toBe("running");
  });

  it("keeps a quiz's exam and key apart and gives them back", async () => {
    const store = openLearnStore(dir);
    const quiz = await store.createQuiz({ title: "Quiz: A", chunk_ids: ["c1"], size: 5, version: 1 });
    expect(await store.quizExam(quiz.id)).toBeNull();
    expect(await store.quizKey(quiz.id)).toBeNull();
    await store.saveQuiz(quiz.id, VIEW_EXAM, VIEW_KEY);
    expect(await store.quizExam(quiz.id)).toEqual(VIEW_EXAM);
    expect(await store.quizKey(quiz.id)).toEqual(VIEW_KEY);
    expect(await store.quizExam("q99")).toBeNull();
  });

  it("numbers attempts 1, 2, … and lists them", async () => {
    const store = openLearnStore(dir);
    const quiz = await store.createQuiz({ title: "Quiz: A", chunk_ids: ["c1"], size: 5, version: 1 });
    const first = await store.addAttempt(quiz.id, { answers: { "1": "B" }, report: tinyReport("ex-store", "a1", 1) });
    const second = await store.addAttempt(quiz.id, { answers: { "1": "C" }, report: tinyReport("ex-store", "a2", 0) });
    expect([first.number, second.number]).toEqual([1, 2]);
    expect(IsoDateTimeSchema.safeParse(first.submitted_at).success).toBe(true);
    const attempts = await openLearnStore(dir).attempts(quiz.id);
    expect(attempts).toEqual([first, second]);
    expect(attempts[1]).toMatchObject({ answers: { "1": "C" }, report: tinyReport("ex-store", "a2", 0) });
    expect(await store.attempts("q99")).toEqual([]);
  });
});
