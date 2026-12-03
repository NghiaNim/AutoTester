import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeExam } from "@/lib/pipeline";
import { NEAR_DUPLICATE, similarity } from "@/lib/pipeline/similarity";
import { AnswerKeySchema, ExamSchema, StyleProfileSchema } from "@/lib/schemas";
import type { Blueprint, BlueprintSlot, MaterialSet, StyleProfile } from "@/lib/schemas";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";

const gold = JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "fixtures", "packs", "mc-quiz", "style.json"), "utf8"));
const style: StyleProfile = StyleProfileSchema.parse({
  ...gold,
  sections: [
    ...gold.sections,
    { id: "s2", basis: "format", title_template: "Part B", instructions: "", questions: [{ type: "short_answer", points: 5, parts: null }] },
    { id: "s3", basis: "format", title_template: "Part C", instructions: "", questions: [{ type: "numeric", points: 2, parts: null }] },
  ],
  question_types: [
    ...gold.question_types,
    { question_type: "short_answer", stem_words: { min: 8, max: 40 }, options: null, sub_parts: null, answer_space: { kind: "lines", lines: 6 }, show_work: false },
    { question_type: "numeric", stem_words: { min: 8, max: 40 }, options: null, sub_parts: null, answer_space: { kind: "box", lines: 1 }, show_work: true },
  ],
});

const FACTS = [
  "Mitochondria produce ATP through cellular respiration",
  "Ribosomes synthesize polypeptide chains from messenger RNA",
  "Lysosomes digest worn organelles using hydrolytic enzymes",
  "Chloroplasts capture light energy during photosynthesis",
  "Smooth endoplasmic reticulum makes lipids and detoxifies drugs",
  "Centrioles organize spindle fibers during mitosis",
  "Peroxisomes break down hydrogen peroxide with catalase",
  "Cilia beat rhythmically to move mucus along airways",
];

const materials: MaterialSet = {
  schema_version: 1,
  id: "ms-test",
  chunks: FACTS.map((text, i) => ({ id: `c${i + 1}`, text, source: { kind: "file", file: "deck.pptx", page: null, slide: i + 1 } })),
  topics: FACTS.map((fact, i) => ({ id: `t${i + 1}`, name: `Topic ${i + 1}`, weight: 1, chunk_ids: [`c${i + 1}`], excluded: false, unit: "Materials" })),
  topic_list_only: false,
};

function blueprint(slots: Partial<BlueprintSlot>[]): Blueprint {
  return {
    schema_version: 1,
    id: "bp-test",
    style_name: style.name,
    material_set_id: materials.id,
    version: 1,
    general_knowledge: false,
    time_limit_minutes: 25,
    sections: style.sections.map((s) => ({ id: s.id, title: s.title_template, instructions: s.instructions })),
    slots: slots.map((s, i) => ({ number: i + 1, section_id: "s1", type: "multiple_choice", points: 1, parts: null, difficulty: "recall", topic_id: `t${i + 1}`, chunk_ids: [`c${i + 1}`], ...s })),
  };
}

const OPTIONS = ["Nucleus", "Golgi apparatus", "Chloroplast", "Vacuole"];
function mc(fact: string, overrides: Record<string, unknown> = {}) {
  return {
    prompt_md: `${fact}?`,
    options: OPTIONS.map((text_md, i) => ({ label: "ABCD"[i]!, text_md })),
    matching: null,
    answer: { kind: "option", label: "B" },
    reference_solution_md: `REFSOL: ${fact}`,
    rubric: null,
    common_mistakes: [],
    ...overrides,
  };
}
const agree = { answer: "B", other_defensible: [], reasoning: "From the notes." };
const context = { style, materials, avoid: [] as string[] };
const writerRequests = (llm: ReturnType<typeof fakeLlm>) => llm.requests.filter((r) => r.schema_name === "written_question");

describe("similarity", () => {
  it("scores reworded questions as near-duplicates and unrelated ones far apart", () => {
    expect(similarity("The Golgi apparatus packages proteins", "Proteins are packaged by the Golgi apparatus")).toBeGreaterThan(NEAR_DUPLICATE);
    expect(similarity("Mitochondria produce ATP through cellular respiration", "Tectonic plates move over the asthenosphere")).toBeLessThan(0.2);
  });

  it("does not count question boilerplate as overlap", () => {
    expect(similarity("Which of the following is the function of the nucleus?", "Which of the following is the function of the ribosome?")).toBeLessThan(NEAR_DUPLICATE);
  });
});

describe("writeExam", () => {
  it("writes, verifies and assembles the exam and key in code", async () => {
    const llm = fakeLlm({
      written_question: (request) => mc(FACTS.find((f) => llm.textOf(request).includes(f))!),
      solved_question: agree,
    });
    const result = await writeExam(blueprint([{}, {}, {}]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    const { exam, key, regenerated_questions } = result.data!;
    ExamSchema.parse(exam);
    AnswerKeySchema.parse(key);

    expect(exam.questions.map((q) => q.number)).toEqual([1, 2, 3]);
    expect(exam.questions.map((q) => q.prompt_md)).toEqual(FACTS.slice(0, 3).map((f) => `${f}?`));
    expect(exam.questions[0]!.answer_space).toEqual({ kind: "mark_option", lines: 0 });
    expect(exam.questions[0]!.source_chunk_ids).toEqual(["c1"]);
    expect(exam.total_points).toBe(3);
    expect(exam.title).toBe(`${style.name} — Practice test, version 1`);
    expect(exam.id).toMatch(/^ex-/);
    expect(key.exam_id).toBe(exam.id);
    expect(key.entries.map((e) => e.answer)).toEqual([1, 2, 3].map(() => ({ kind: "option", label: "B" })));
    expect(regenerated_questions).toBe(0);

    const solver = llm.requests.filter((r) => r.role === "solve");
    expect(solver).toHaveLength(3);
    expect(solver.every((r) => !llm.textOf(r).includes("REFSOL"))).toBe(true);
    const writer = writerRequests(llm)[0]!;
    expect(writer.role).toBe("write");
    expect(llm.textOf(writer)).toMatch(/never copy/i);
    expect(llm.textOf(writer)).toContain(gold.exemplars[0].text.split("\n")[0]);
  });

  it("rejects a key that names an option the question does not have, then accepts the rewrite", async () => {
    const llm = fakeLlm({ written_question: [mc(FACTS[0]!, { answer: { kind: "option", label: "E" } }), mc(FACTS[0]!)], solved_question: agree });
    const result = await writeExam(blueprint([{}]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(1);
    const [first, second] = writerRequests(llm);
    // The retry must not be the same request, or the call cache would hand back the same rejected draft.
    expect(llm.textOf(second!)).not.toBe(llm.textOf(first!));
    expect(llm.textOf(second!)).toMatch(/rejected/i);
  });

  it("rejects repeated option texts", async () => {
    const repeated = mc(FACTS[0]!, { options: ["Mantle", "Crust", "mantle", "Core"].map((text_md, i) => ({ label: "ABCD"[i]!, text_md })) });
    const llm = fakeLlm({ written_question: [repeated, mc(FACTS[0]!)], solved_question: agree });
    const result = await writeExam(blueprint([{}]), context, fakeDeps(llm));
    expect(result.data!.regenerated_questions).toBe(1);
    expect(result.data!.exam.questions[0]!.options!.map((o) => o.text_md)).toEqual(OPTIONS);
  });

  it("rejects option labels that differ from the style's", async () => {
    const lower = mc(FACTS[0]!, { options: OPTIONS.map((text_md, i) => ({ label: "abcd"[i]!, text_md })), answer: { kind: "option", label: "b" } });
    const llm = fakeLlm({ written_question: [lower, mc(FACTS[0]!)], solved_question: agree });
    const result = await writeExam(blueprint([{}]), context, fakeDeps(llm));
    expect(result.data!.regenerated_questions).toBe(1);
  });

  it("fails naming the question when the solver keeps disagreeing with the key", async () => {
    const llm = fakeLlm({ written_question: mc(FACTS[0]!), solved_question: { answer: "C", other_defensible: [], reasoning: "" } });
    const result = await writeExam(blueprint([{}]), context, fakeDeps(llm));
    expect(result).toMatchObject({ status: 422 });
    expect(result.error).toMatch(/question 1 failed verification 3 times/);
    expect(writerRequests(llm)).toHaveLength(3);
  });

  it("rejects a question with another defensible option", async () => {
    const llm = fakeLlm({ written_question: mc(FACTS[0]!), solved_question: [{ answer: "B", other_defensible: ["D"], reasoning: "" }, agree] });
    const result = await writeExam(blueprint([{}]), context, fakeDeps(llm));
    expect(result.data!.regenerated_questions).toBe(1);
  });

  it("rejects a near-duplicate of a text to avoid", async () => {
    const llm = fakeLlm({ written_question: [mc(FACTS[0]!), mc(FACTS[1]!)], solved_question: agree });
    const avoid = [`${FACTS[0]}?\nA. Nucleus\nB. Golgi apparatus\nC. Chloroplast\nD. Vacuole`];
    const result = await writeExam(blueprint([{}]), { ...context, avoid }, fakeDeps(llm));
    expect(result.data!.regenerated_questions).toBe(1);
    expect(result.data!.exam.questions[0]!.prompt_md).toBe(`${FACTS[1]}?`);
  });

  it("needs a rubric for an open question and does not send it to the solver", async () => {
    const rubric = { kind: "steps", steps: [{ description: "Names ATP", points: 2, part: null }, { description: "Names respiration", points: 3, part: null }] };
    const open = { prompt_md: "Explain how mitochondria supply energy to the cell.", options: null, matching: null, answer: { kind: "open" }, reference_solution_md: "REFSOL", common_mistakes: [] };
    const llm = fakeLlm({ written_question: [{ ...open, rubric: null }, { ...open, rubric }] });
    const result = await writeExam(blueprint([{ section_id: "s2", type: "short_answer", points: 5 }]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(1);
    expect(result.data!.key.entries[0]!.rubric).toEqual(rubric);
    expect(result.data!.exam.questions[0]!.answer_space).toEqual({ kind: "lines", lines: 6 });
    expect(llm.requests.filter((r) => r.role === "solve")).toHaveLength(0);
  });

  it("accepts a numeric answer within the key's tolerance", async () => {
    const numeric = { prompt_md: "A ball falls for 2 s from rest. How fast is it moving, in m/s?", options: null, matching: null, answer: { kind: "numeric", value: 19.6, tolerance: 0.2, unit: "m/s" }, reference_solution_md: "v = gt", rubric: null, common_mistakes: [] };
    const llm = fakeLlm({ written_question: numeric, solved_question: { answer: "19.62 m/s", other_defensible: [], reasoning: "" } });
    const result = await writeExam(blueprint([{ section_id: "s3", type: "numeric", points: 2 }]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.exam.total_points).toBe(2);
  });

  it("asks the writer to key options in a balanced spread", async () => {
    const llm = fakeLlm({ written_question: (request) => mc(FACTS.find((f) => llm.textOf(request).includes(f))!), solved_question: agree });
    await writeExam(blueprint(FACTS.map(() => ({}))), context, fakeDeps(llm));
    const targets = writerRequests(llm).map((r) => /correct answer is option ([A-D])\b/.exec(llm.textOf(r))?.[1]);
    expect(targets.every(Boolean)).toBe(true);
    expect(["A", "B", "C", "D"].map((l) => targets.filter((t) => t === l).length)).toEqual([2, 2, 2, 2]);
  });
});
