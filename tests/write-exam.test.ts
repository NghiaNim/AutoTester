import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createOpenRouterClient } from "@/lib/openrouter/client";
import { avoidFromQuestion, writeExam } from "@/lib/pipeline";
import { optionWordRange, stripPointsLabel } from "@/lib/pipeline/write-exam";
import { NEAR_DUPLICATE, contentWordCount, similarity } from "@/lib/pipeline/similarity";
import { AnswerKeySchema, ExamSchema, StyleProfileSchema } from "@/lib/schemas";
import type { Blueprint, BlueprintSlot, MaterialSet, StyleProfile } from "@/lib/schemas";
import { seededRandom } from "@/lib/utils/hash";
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
const context = { style, materials, avoid: [] as { text: string; stem: string }[] };
const writerRequests = (llm: ReturnType<typeof fakeLlm>) => llm.requests.filter((r) => r.schema_name === "written_question");

const userText = (request: { user: { type: string; text?: string }[] }) => request.user.map((p) => (p.type === "text" ? p.text : "")).join("\n");
const twoParts = [{ label: "(i)", points: 3 }, { label: "(ii)", points: 4 }];
const partSlot = { section_id: "s2", type: "short_answer" as const, points: 7, parts: twoParts };
function openDraft(overrides: Record<string, unknown> = {}) {
  return {
    prompt_md: "Explain how mitochondria supply energy to the cell.",
    options: null,
    matching: null,
    parts: null,
    answer: { kind: "open" },
    reference_solution_md: "REFSOL: ATP comes from respiration.",
    rubric: { kind: "steps", steps: [{ description: "Names ATP", points: 5, part: null }] },
    common_mistakes: [],
    ...overrides,
  };
}
const partsDraft = (labels: [string, string], steps?: { description: string; points: number; part: string | null }[]) =>
  openDraft({
    prompt_md: "Answer both parts about the mitochondrion.",
    parts: [{ label: labels[0], prompt_md: "State the organelle's main product." }, { label: labels[1], prompt_md: "Explain how the cell gets it." }],
    rubric: { kind: "steps", steps: steps ?? [{ description: "Names ATP", points: 3, part: "(i)" }, { description: "Names respiration", points: 4, part: "(ii)" }] },
  });
const noOpenConflicts = { solved_open: { answer_md: "ATP, made by respiration." }, open_agreement: { conflicts: [] } };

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
    const full = `${FACTS[0]}?\nA. Nucleus\nB. Golgi apparatus\nC. Chloroplast\nD. Vacuole`;
    const avoid = [{ text: full, stem: full }];
    const result = await writeExam(blueprint([{}]), { ...context, avoid }, fakeDeps(llm));
    expect(result.data!.regenerated_questions).toBe(1);
    expect(result.data!.exam.questions[0]!.prompt_md).toBe(`${FACTS[1]}?`);
  });

  it("rejects a repeat of an earlier test's question built from its stem, options and parts", async () => {
    const earlier = { number: 1, prompt_md: `${FACTS[0]}?`, options: OPTIONS.map((text_md, i) => ({ label: "ABCD"[i]!, text_md })), matching: null, parts: null };
    const avoid = [avoidFromQuestion(earlier)];
    expect(avoid[0]!.stem).toBe(`${FACTS[0]}?`);
    const llm = fakeLlm({ written_question: [mc(FACTS[0]!), mc(FACTS[1]!)], solved_question: agree });
    const result = await writeExam(blueprint([{}]), { ...context, avoid }, fakeDeps(llm));
    expect(result.data!.regenerated_questions).toBe(1);
    expect(result.data!.exam.questions[0]!.prompt_md).toBe(`${FACTS[1]}?`);
    expect(writerRequests(llm)[1]!.user.map((p) => ("text" in p ? p.text : "")).join("")).toContain("near-duplicate of text to avoid 1");
    // The writer is shown the stem only, as before.
    expect(llm.textOf(writerRequests(llm)[0]!)).toContain(`<avoid>\n${FACTS[0]}?\n</avoid>`);
  });

  it("needs a rubric for an open question and never shows the key to the solver", async () => {
    const rubric = { kind: "steps", steps: [{ description: "Names ATP", points: 2, part: null }, { description: "Names respiration", points: 3, part: null }] };
    const open = { prompt_md: "Explain how mitochondria supply energy to the cell.", options: null, matching: null, parts: null, answer: { kind: "open" }, reference_solution_md: "REFSOL", common_mistakes: [] };
    const llm = fakeLlm({ written_question: [{ ...open, rubric: null }, { ...open, rubric }], solved_open: { answer_md: "ATP from respiration." }, open_agreement: { conflicts: [] } });
    const result = await writeExam(blueprint([{ section_id: "s2", type: "short_answer", points: 5 }]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(1);
    expect(result.data!.key.entries[0]!.rubric).toEqual(rubric);
    expect(result.data!.exam.questions[0]!.answer_space).toEqual({ kind: "lines", lines: 6 });
    expect(llm.requests.filter((r) => r.schema_name === "solved_question")).toHaveLength(0);
    const solvers = llm.requests.filter((r) => r.schema_name === "solved_open");
    expect(solvers.length).toBeGreaterThan(0);
    for (const r of solvers) {
      expect(llm.textOf(r)).not.toContain("REFSOL");
      expect(llm.textOf(r)).not.toContain("Names ATP");
      expect(llm.textOf(r)).not.toContain("Names respiration");
    }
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

  it("a two-part slot's question carries the slot's part labels and points", async () => {
    const llm = fakeLlm({ written_question: partsDraft(["(i)", "(ii)"]), ...noOpenConflicts });
    const result = await writeExam(blueprint([partSlot]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    const q = result.data!.exam.questions[0]!;
    expect(q.points).toBe(7);
    expect(q.parts).toEqual([
      { label: "(i)", prompt_md: "State the organelle's main product.", points: 3 },
      { label: "(ii)", prompt_md: "Explain how the cell gets it.", points: 4 },
    ]);
    expect(result.data!.key.entries[0]!.rubric).toMatchObject({ kind: "steps" });
    const writer = writerRequests(llm)[0]!;
    expect(llm.textOf(writer)).toContain("(ii)");
    expect(llm.textOf(writer)).toMatch(/4 points/);
  });

  it("a draft whose part labels differ from the slot's is rejected and retried with that reason", async () => {
    const llm = fakeLlm({ written_question: [partsDraft(["(a)", "(b)"]), partsDraft(["(i)", "(ii)"])], ...noOpenConflicts });
    const result = await writeExam(blueprint([partSlot]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(1);
    expect(result.data!.exam.questions[0]!.parts!.map((p) => p.label)).toEqual(["(i)", "(ii)"]);
    const [, second] = writerRequests(llm);
    expect(userText(second!)).toMatch(/rejected/i);
    expect(userText(second!)).toMatch(/part/i);
    expect(userText(second!)).toContain("(a)");
  });

  it("part labels that differ only in punctuation are accepted with the slot's labels", async () => {
    const llm = fakeLlm({ written_question: partsDraft(["a", "b"], [{ description: "Names ATP", points: 3, part: "(a)" }, { description: "Names respiration", points: 4, part: "(b)" }]), ...noOpenConflicts });
    const slot = { ...partSlot, parts: [{ label: "(a)", points: 3 }, { label: "(b)", points: 4 }] };
    const result = await writeExam(blueprint([slot]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(0);
    expect(result.data!.exam.questions[0]!.parts!.map((p) => p.label)).toEqual(["(a)", "(b)"]);
  });

  it("rubric parts that differ only in punctuation are stored with the slot's labels", async () => {
    const steps = [{ description: "Names ATP", points: 3, part: "A)" }, { description: "Names respiration", points: 4, part: "b" }];
    const llm = fakeLlm({ written_question: partsDraft(["(a)", "(b)"], steps), ...noOpenConflicts });
    const slot = { ...partSlot, parts: [{ label: "(a)", points: 3 }, { label: "(b)", points: 4 }] };
    const result = await writeExam(blueprint([slot]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(0);
    const rubric = result.data!.key.entries[0]!.rubric as { steps: { part: string }[] };
    expect(rubric.steps.map((x) => x.part)).toEqual(["(a)", "(b)"]);
  });

  it("a rubric whose criteria for part (ii) do not add up to (ii)'s points is rejected", async () => {
    const short = partsDraft(["(i)", "(ii)"], [{ description: "Names ATP", points: 3, part: "(i)" }, { description: "Names respiration", points: 3, part: "(ii)" }]);
    const llm = fakeLlm({ written_question: [short, partsDraft(["(i)", "(ii)"])], ...noOpenConflicts });
    const result = await writeExam(blueprint([partSlot]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(1);
    const [, second] = writerRequests(llm);
    expect(userText(second!)).toMatch(/rejected/i);
    expect(userText(second!)).toContain("(ii)");
  });

  it("a criterion naming a part the slot does not have is rejected", async () => {
    const stray = partsDraft(["(i)", "(ii)"], [
      { description: "Names ATP", points: 3, part: "(i)" },
      { description: "Names respiration", points: 4, part: "(ii)" },
      { description: "Extra credit", points: 1, part: "(iii)" },
    ]);
    const llm = fakeLlm({ written_question: [stray, partsDraft(["(i)", "(ii)"])], ...noOpenConflicts });
    const result = await writeExam(blueprint([partSlot]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(1);
    const [, second] = writerRequests(llm);
    expect(userText(second!)).toMatch(/rejected/i);
    expect(userText(second!)).toContain("(iii)");
  });

  it("a slot without parts rejects criteria that name a part", async () => {
    const named = openDraft({ rubric: { kind: "steps", steps: [{ description: "Names ATP", points: 5, part: "(i)" }] } });
    const llm = fakeLlm({ written_question: [named, openDraft()], ...noOpenConflicts });
    const result = await writeExam(blueprint([{ section_id: "s2", type: "short_answer", points: 5 }]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(1);
    expect(result.data!.exam.questions[0]!.parts).toBeNull();
    const [, second] = writerRequests(llm);
    expect(userText(second!)).toMatch(/rejected/i);
    expect(userText(second!)).toContain("(i)");
  });

  it("a slot without parts rejects a draft that has parts, and the retry says why", async () => {
    const parted = openDraft({ parts: [{ label: "(i)", prompt_md: "State the organelle's main product." }, { label: "(ii)", prompt_md: "Explain how the cell gets it." }] });
    const llm = fakeLlm({ written_question: [parted, openDraft()], ...noOpenConflicts });
    const result = await writeExam(blueprint([{ section_id: "s2", type: "short_answer", points: 5 }]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(1);
    expect(result.data!.exam.questions[0]!.parts).toBeNull();
    const [, second] = writerRequests(llm);
    expect(userText(second!)).toContain("this question has no parts; put the whole question in prompt_md and set parts to null");
  });

  it("an open question is accepted when the judge reports no conflicts", async () => {
    const llm = fakeLlm({ written_question: openDraft(), ...noOpenConflicts });
    const result = await writeExam(blueprint([{ section_id: "s2", type: "short_answer", points: 5 }]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(0);
    const solve = llm.requests.filter((r) => r.schema_name === "solved_open");
    const judge = llm.requests.filter((r) => r.schema_name === "open_agreement");
    expect(solve).toHaveLength(1);
    expect(judge).toHaveLength(1);
    expect(solve[0]!.role).toBe("solve");
    expect(judge[0]!.role).toBe("judge");
    expect(llm.textOf(solve[0]!)).not.toContain("REFSOL");
    expect(llm.textOf(solve[0]!)).toContain("Explain how mitochondria supply energy");
    expect(llm.requests.filter((r) => r.schema_name === "solved_question")).toHaveLength(0);
  });

  it("an open question whose judge reports a conflict is retried with the conflict in the writer's user text", async () => {
    const llm = fakeLlm({
      written_question: [openDraft(), openDraft({ prompt_md: "Describe where a cell's usable energy comes from." })],
      solved_open: { answer_md: "SOLVERANSWER" },
      open_agreement: [{ conflicts: [{ part: null, key_says: "KEYCLAIM-X", solver_says: "SOLVERCLAIM-Y" }] }, { conflicts: [] }],
    });
    const result = await writeExam(blueprint([{ section_id: "s2", type: "short_answer", points: 5 }]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(1);
    const [, second] = writerRequests(llm);
    expect(userText(second!)).toContain("an independent solver disagreed with the reference solution — answer: key says KEYCLAIM-X; solver says SOLVERCLAIM-Y");
  });

  it("with finishAllSlots, a failing slot does not stop the others, and onSlotFailed gets its number and reason", async () => {
    const badKey = (fact: string) => mc(fact, { answer: { kind: "option", label: "E" } });
    const llm = fakeLlm({
      written_question: (request) => {
        const fact = FACTS.find((f) => llm.textOf(request).includes(f))!;
        return fact === FACTS[1] || fact === FACTS[2] ? badKey(fact) : mc(fact);
      },
      solved_question: agree,
    });
    const failed: [number, string][] = [];
    const result = await writeExam(
      blueprint([{}, {}, {}, {}]),
      { ...context, finishAllSlots: true, onSlotFailed: (n: number, reason: string) => failed.push([n, reason]) },
      fakeDeps(llm),
    );
    expect(result.data).toBeNull();
    expect(result.data === null && result.status).toBe(422);
    const texts = writerRequests(llm).map((r) => llm.textOf(r));
    for (const fact of [FACTS[0]!, FACTS[3]!]) expect(texts.some((t) => t.includes(fact))).toBe(true);
    expect(writerRequests(llm).filter((r) => llm.textOf(r).includes(FACTS[1]!) || llm.textOf(r).includes(FACTS[2]!)).length).toBeGreaterThanOrEqual(6);
    expect(failed.map(([n]) => n).sort()).toEqual([2, 3]);
    const reasonOf = (n: number) => failed.find(([k]) => k === n)![1];
    expect(reasonOf(2)).toContain("which is not one of");
    expect(result.error).toContain(`question 2: ${reasonOf(2)}; question 3: ${reasonOf(3)}`);
  });

  it("onSlotFailed gets the failing status: 422 for failed checks, the call's status otherwise", async () => {
    const seen: [number, number | undefined][] = [];
    const run = async (replies: Parameters<typeof fakeLlm>[0]) => {
      seen.length = 0;
      await writeExam(blueprint([{}]), { ...context, finishAllSlots: true, onSlotFailed: (n: number, _r: string, status?: number) => seen.push([n, status]) }, fakeDeps(fakeLlm(replies)));
      return [...seen];
    };
    expect(await run({ written_question: new Error("provider down") })).toEqual([[1, 502]]);
    expect(await run({ written_question: mc(FACTS[0]!, { answer: { kind: "option", label: "E" } }), solved_question: agree })).toEqual([[1, 422]]);
  });

  it("round 2 for a slot puts `Round 2` in its writer request, so the cache key differs", async () => {
    const run = async (rounds?: Record<number, number>) => {
      const llm = fakeLlm({ written_question: mc(FACTS[0]!), solved_question: agree });
      const result = await writeExam(blueprint([{}]), { ...context, ...(rounds ? { rounds } : {}) }, fakeDeps(llm));
      expect(result.error).toBeNull();
      return llm.textOf(writerRequests(llm)[0]!);
    };
    const first = await run();
    const second = await run({ 1: 2 });
    expect(second).toContain("Round 2");
    expect(first).not.toContain("Round 2");
    expect(second).not.toBe(first);
  });

  it("from round 3 the slot's source chunks are the next window of its topic", async () => {
    const chunks = Array.from({ length: 20 }, (_, i) => ({ id: `k${i + 1}`, text: `Fact ZQ${i + 1}ZQ about the cell`, source: { kind: "file" as const, file: "deck.pptx", page: null, slide: i + 1 } }));
    const big: MaterialSet = {
      schema_version: 1,
      id: "ms-big",
      chunks,
      topics: [{ id: "tx", name: "Big topic", weight: 1, chunk_ids: chunks.map((c) => c.id), excluded: false, unit: "Materials" }],
      topic_list_only: false,
    };
    const bp = blueprint([
      { topic_id: "tx", chunk_ids: ["k3", "k4", "k5"] },
      { topic_id: "tx", chunk_ids: ["k19", "k20"] },
    ]);
    const llm = fakeLlm({
      written_question: (request) =>
        llm.textOf(request).includes("ZQ6ZQ")
          ? mc("Alpha organelle question about energy")
          : mc("Omega ribosome query concerning protein", { options: ["Lysosome", "Peroxisome", "Centriole", "Cytoskeleton"].map((text_md, i) => ({ label: "ABCD"[i]!, text_md })) }),
      solved_question: agree,
    });
    const result = await writeExam(bp, { ...context, materials: big, rounds: { 1: 3, 2: 3 } }, fakeDeps(llm));
    expect(result.error).toBeNull();
    const [a, b] = result.data!.exam.questions;
    expect(a!.source_chunk_ids).not.toEqual(["k3", "k4", "k5"]);
    expect(a!.source_chunk_ids).toEqual(["k6", "k7", "k8"]);
    expect(b!.source_chunk_ids).not.toEqual(["k19", "k20"]);
    expect(b!.source_chunk_ids).toEqual(["k1", "k2"]);
    expect(a!.topic_id).toBe("tx");
    const aRequest = writerRequests(llm).find((r) => llm.textOf(r).includes("ZQ6ZQ"))!;
    expect(llm.textOf(aRequest)).toContain("ZQ8ZQ");
  });

  it("exam.sections and general_instructions come from the blueprint and style", async () => {
    const llm = fakeLlm({ written_question: mc(FACTS[0]!), solved_question: agree });
    const bp = blueprint([{}]);
    bp.sections = [{ id: "s1", title: "Section One Renamed", instructions: "Circle one letter." }, ...bp.sections.slice(1)];
    const custom = { ...style, general_instructions: "Use a pencil. No notes." };
    const result = await writeExam(bp, { ...context, style: custom }, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.exam.sections).toEqual(bp.sections);
    expect(result.data!.exam.general_instructions).toBe("Use a pencil. No notes.");
  });
});

const withExemplars = (texts: string[], type: "multiple_choice" | "short_answer" = "multiple_choice"): StyleProfile => ({
  ...style,
  exemplars: texts.map((text) => ({ question_type: type, text, never_copy: true as const })),
});

describe("optionWordRange", () => {
  it("measures inline options after the stem", () => {
    const range = optionWordRange(withExemplars(["What is the shape of QK? A. Q from decoder. B. K from encoder. C. Both. D. None of these."]));
    expect(range).toEqual({ median: 3, min: 1, max: 3 });
  });

  it("measures options on their own lines", () => {
    const range = optionWordRange(withExemplars(["A shock demanded:\nA. Rises\nB. Falls\nC. Stays the same\nD. Becomes unpredictable"]));
    expect(range).toEqual({ median: 1.5, min: 1, max: 3 });
  });

  it("reads (A) and A) markers and pools several exemplars", () => {
    const range = optionWordRange(withExemplars(["Stem one\n(A) One two three four five six\n(B) Two\n(C) Three\n(D) Four", "Stem two\nA) Five\nB) Six\nC) Seven\nD) Eight"]));
    expect(range).toMatchObject({ min: 1, max: 6 });
  });

  it("is null without choice exemplars or without options in them", () => {
    expect(optionWordRange(withExemplars([]))).toBeNull();
    expect(optionWordRange(withExemplars(["Explain A. Then B. Then C."], "short_answer"))).toBeNull();
    expect(optionWordRange(withExemplars(["Which organelle packages proteins?"]))).toBeNull();
  });
});

describe("the writer's option length", () => {
  it("tells a choice slot the teacher's option length and a short-answer slot nothing", async () => {
    const sample = withExemplars(["What is the shape of QK? A. Q from decoder. B. K from encoder. C. Both. D. None of these."]);
    const llm = fakeLlm({ written_question: (request) => (request.system.includes("- Type: short answer") ? openDraft() : mc(FACTS[0]!)), solved_question: agree, ...noOpenConflicts });
    const result = await writeExam(blueprint([{}, { section_id: "s2", type: "short_answer", points: 5, topic_id: "t2", chunk_ids: ["c2"] }]), { ...context, style: sample }, fakeDeps(llm));
    expect(result.error).toBeNull();
    const [choice, open] = writerRequests(llm);
    expect(choice!.system).toContain("Option length: about 3 words each (the teacher's options run 1 to 3 words)");
    expect(open!.system).not.toMatch(/about \d+ words each/);
    expect(open!.system).toContain("Option length: none");
  });

  it("falls back to the style references when no option can be measured", async () => {
    const llm = fakeLlm({ written_question: mc(FACTS[0]!), solved_question: agree });
    await writeExam(blueprint([{}]), { ...context, style: withExemplars([]) }, fakeDeps(llm));
    expect(writerRequests(llm)[0]!.system).toContain("Option length: as long as the options in the style references");
  });

  it("uses write-question version 3", async () => {
    const llm = fakeLlm({ written_question: mc(FACTS[0]!), solved_question: agree });
    await writeExam(blueprint([{}]), context, fakeDeps(llm));
    expect(writerRequests(llm)[0]!.prompt_version).toBe("write-question.v3");
  });
});

describe("duplicate stems", () => {
  const stem = "Mitochondria produce ATP through cellular respiration";
  const other = (words: string[]) => ({ options: words.map((text_md, i) => ({ label: "ABCD"[i]!, text_md })) });

  it("rejects a draft whose stem repeats an accepted one even when the options differ", async () => {
    const llm = fakeLlm({
      written_question: [
        mc(FACTS[0]!, { prompt_md: `${stem}?`, ...other(["Nucleus", "Vacuole", "Chloroplast", "Ribosome"]) }),
        mc(FACTS[1]!, { prompt_md: `${stem}?`, ...other(["Lysosome", "Centriole", "Cilium", "Peroxisome"]) }),
        mc(FACTS[1]!),
      ],
      solved_question: agree,
    });
    const result = await writeExam(blueprint([{}, {}]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(1);
    expect(new Set(result.data!.exam.questions.map((q) => q.prompt_md)).size).toBe(2);
    const retry = writerRequests(llm).find((r) => /rejected because/.test(llm.textOf(r)));
    expect(llm.textOf(retry!)).toMatch(/near-duplicate of question \d of this test/);
    expect(userText(retry!)).toContain(`"${stem}?"`);
    expect(userText(retry!)).toContain("Write about a different fact or angle of the topic.");
  });

  const scenario = "A biologist studies mitochondria in muscle cells during exercise.";
  const scenarioDraft = (first: string, second: string, prompt_md = scenario) =>
    openDraft({
      prompt_md,
      parts: [{ label: "(i)", prompt_md: first }, { label: "(ii)", prompt_md: second }],
      rubric: { kind: "steps", steps: [{ description: "Part one", points: 3, part: "(i)" }, { description: "Part two", points: 4, part: "(ii)" }] },
    });
  const fresh = scenarioDraft("Name the hormone regulating blood glucose.", "Explain its feedback loop.", "Pancreatic islets release insulin after carbohydrate meals in healthy adults.");

  it("two parted questions sharing a scenario stem but asking different parts are not near-duplicates", async () => {
    const llm = fakeLlm({
      written_question: [
        scenarioDraft("Name the molecule these organelles produce for energy storage.", "Describe which metabolic pathway inside them oxidizes pyruvate completely."),
        scenarioDraft("Predict how sprint training changes organelle density over several weeks.", "Suggest one experimental technique measuring oxygen consumption rates accurately."),
        fresh,
      ],
      ...noOpenConflicts,
    });
    const result = await writeExam(blueprint([partSlot, { ...partSlot, topic_id: "t2", chunk_ids: ["c2"] }]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(0);
    expect(result.data!.exam.questions.map((q) => q.prompt_md)).toEqual([scenario, scenario]);
  });

  it("a parted question repeating another's stem and parts is still a near-duplicate", async () => {
    const same = scenarioDraft("Name the molecule these organelles produce for energy storage.", "Describe which metabolic pathway inside them oxidizes pyruvate completely.");
    const llm = fakeLlm({ written_question: [same, same, fresh], ...noOpenConflicts });
    const result = await writeExam(blueprint([partSlot, { ...partSlot, topic_id: "t2", chunk_ids: ["c2"] }]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(1);
  });

  it("does not reject stems with fewer than 4 content words for that alone", async () => {
    expect(contentWordCount("Which is true?")).toBeLessThan(4);
    const llm = fakeLlm({
      written_question: [
        mc(FACTS[0]!, { prompt_md: "Which is true?", ...other(["Nucleus", "Vacuole", "Chloroplast", "Ribosome"]) }),
        mc(FACTS[1]!, { prompt_md: "Which is true?", ...other(["Lysosome", "Centriole", "Cilium", "Peroxisome"]) }),
      ],
      solved_question: agree,
    });
    const result = await writeExam(blueprint([{}, {}]), context, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(0);
  });
});

describe("stripPointsLabel", () => {
  it.each([
    ["*(1 point)* Which function", "Which function"],
    ["(3+4 points) Teaching", "Teaching"],
    ["**2 points** Explain", "Explain"],
    ["[2 marks] Explain", "Explain"],
    ["(1 pt) Name it", "Name it"],
    ["**(2 pts)** Name it", "Name it"],
    ["2 points: Name it", "Name it"],
    ["(1 point). Name it", "Name it"],
  ])("removes the label from %j", (input, expected) => {
    expect(stripPointsLabel(input)).toBe(expected);
  });

  it.each([
    "2 points on a line determine it",
    "Which of the following (2 points) is right?",
    "Plot 3 marks on the axis",
    "(a) State the rule",
    "(1) Which",
  ])("leaves %j alone", (input) => {
    expect(stripPointsLabel(input)).toBe(input);
  });

  it("strips the label from a written stem and from its parts before any check", async () => {
    const mcDraft = mc(FACTS[0]!, { prompt_md: `*(1 point)* ${FACTS[0]}?` });
    const llmMc = fakeLlm({ written_question: mcDraft, solved_question: agree });
    const one = await writeExam(blueprint([{}]), context, fakeDeps(llmMc));
    expect(one.data!.exam.questions[0]!.prompt_md).toBe(`${FACTS[0]}?`);

    const draft = openDraft({
      prompt_md: "(3+4 points) Answer both parts about the mitochondrion.",
      parts: [{ label: "(i)", prompt_md: "**3 points** State the organelle's main product." }, { label: "(ii)", prompt_md: "[4 marks] Explain how the cell gets it." }],
      rubric: { kind: "steps", steps: [{ description: "Names ATP", points: 3, part: "(i)" }, { description: "Names respiration", points: 4, part: "(ii)" }] },
    });
    const llm = fakeLlm({ written_question: draft, ...noOpenConflicts });
    const two = await writeExam(blueprint([partSlot]), context, fakeDeps(llm));
    const q = two.data!.exam.questions[0]!;
    expect(q.prompt_md).toBe("Answer both parts about the mitochondrion.");
    expect(q.parts!.map((p) => p.prompt_md)).toEqual(["State the organelle's main product.", "Explain how the cell gets it."]);
  });
});

describe("matching keys", () => {
  const matchingStyle: StyleProfile = StyleProfileSchema.parse({
    ...style,
    question_types: [...style.question_types, { question_type: "matching", stem_words: { min: 4, max: 40 }, options: null, sub_parts: null, answer_space: { kind: "blank", lines: 3 }, show_work: false }],
  });
  const matchingContext = { ...context, style: matchingStyle };
  const item = (label: string, text_md: string) => ({ label, text_md });
  const keyPairs = [{ left: "1", right: "B" }, { left: "2", right: "C" }, { left: "3", right: "A" }];
  function matchingDraft(overrides: Record<string, unknown> = {}) {
    return {
      prompt_md: "Match each organelle to the job it does in the cell.",
      options: null,
      matching: {
        left: [item("1", "LEFTITEM Mitochondrion"), item("2", "LEFTITEM Ribosome"), item("3", "LEFTITEM Lysosome")],
        right: [item("A", "RIGHTITEM Digests worn parts"), item("B", "RIGHTITEM Makes ATP"), item("C", "RIGHTITEM Builds proteins")],
      },
      parts: null,
      answer: { kind: "matching", pairs: keyPairs },
      reference_solution_md: "REFSOL: mitochondria make ATP, ribosomes build proteins, lysosomes digest.",
      rubric: null,
      common_mistakes: [],
      ...overrides,
    };
  }
  const slot = { type: "matching" as const, points: 3 };

  it("an independent solver matches the lists without seeing the key, and agreement accepts the draft", async () => {
    const llm = fakeLlm({ written_question: matchingDraft(), solved_matching: { pairs: [{ left: "3", right: "A" }, { left: "1", right: "B" }, { left: "2", right: "C" }] } });
    const result = await writeExam(blueprint([slot]), matchingContext, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(0);
    expect(result.data!.key.entries[0]!.answer).toEqual({ kind: "matching", pairs: keyPairs });

    const solver = llm.requests.filter((r) => r.schema_name === "solved_matching");
    expect(solver).toHaveLength(1);
    expect(solver[0]!.role).toBe("solve");
    expect(solver[0]!.prompt_version).toBe("solve-matching.v1");
    const text = llm.textOf(solver[0]!);
    expect(text).toContain("Match each organelle to the job it does in the cell.");
    for (const listed of ["LEFTITEM Mitochondrion", "LEFTITEM Lysosome", "RIGHTITEM Makes ATP", "RIGHTITEM Builds proteins"]) expect(text).toContain(listed);
    expect(text).not.toContain("REFSOL");
    expect(text).not.toMatch(/"pairs"|1 → B|1 -> B/);
  });

  it("a solver whose pairs differ from the key rejects the draft, naming the differing pairs", async () => {
    const llm = fakeLlm({
      written_question: matchingDraft(),
      solved_matching: [{ pairs: [{ left: "1", right: "B" }, { left: "2", right: "A" }, { left: "3", right: "C" }] }, { pairs: keyPairs }],
    });
    const result = await writeExam(blueprint([slot]), matchingContext, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(1);
    const [, second] = writerRequests(llm);
    const retry = userText(second!);
    expect(retry).toMatch(/rejected because an independent solver/);
    expect(retry).toContain("2 → A");
    expect(retry).toContain("3 → C");
    expect(retry).toContain("2 → C");
    expect(retry).toContain("3 → A");
    expect(retry).not.toContain("1 → B");
  });
});

describe("cached reruns", () => {
  type Call = { schema: string; user: string };
  /** Which slot a call is for (its source chunk's slide, one chunk per slot here) and, for the writer, which attempt. */
  const labelOf = (call: Call) => {
    const slot = /slide="(\d+)"/.exec(call.user)?.[1] ?? "?";
    const attempt = call.schema === "written_question" ? ` attempt ${/This is attempt (\d) of/.exec(call.user)?.[1] ?? 1}` : "";
    return `${call.schema} q${slot}${attempt}`;
  };

  /**
   * The real OpenRouter client over a fake network. `reply` answers from the request alone, as the call cache does.
   * With a seed, replies come back in a seeded random order: whenever the pipeline is waiting, one call in flight, picked by the seed, gets its answer.
   * Records every request body exactly as sent (labelled, with its SHA-256) and the order the replies arrived in.
   */
  function wire(reply: (call: Call) => unknown, seed?: string) {
    const sent: string[] = [];
    const arrived: string[] = [];
    const random = seed === undefined ? null : seededRandom(seed);
    const waiting: (() => void)[] = [];
    let draining = false;
    const drain = () => {
      const [next] = waiting.splice(Math.floor(random!() * waiting.length), 1);
      next!();
      if (waiting.length > 0) setImmediate(drain);
      else draining = false;
    };
    const arrival = () =>
      new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (!draining) {
          draining = true;
          setImmediate(drain);
        }
      });
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      const body = String(init?.body);
      const parsed = JSON.parse(body) as { response_format: { json_schema: { name: string } }; messages: [unknown, { content: { text?: string }[] }] };
      const call = { schema: parsed.response_format.json_schema.name, user: parsed.messages[1].content.map((p) => p.text ?? "").join("\n") };
      sent.push(`${labelOf(call)} ${createHash("sha256").update(body).digest("hex")}`);
      const content = JSON.stringify(reply(call));
      if (random) await arrival();
      arrived.push(labelOf(call));
      return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }], usage: { cost: 0 } }));
    }) as typeof fetch;
    return { client: createOpenRouterClient({ apiKey: "test", fetchImpl }), sent, arrived };
  }

  const slotOf = (call: Call) => Number(/slide="(\d+)"/.exec(call.user)![1]);
  const attemptOf = (call: Call) => Number(/This is attempt (\d) of/.exec(call.user)?.[1] ?? 1);

  it("writeExam sends the same requests whatever order the responses arrive in", async () => {
    // Questions 2 and 4 first draft the same question; question 3's first draft names a missing option.
    const reply = (call: Call) => {
      if (call.schema !== "written_question") return agree;
      const slot = slotOf(call);
      const attempt = attemptOf(call);
      if (slot === 4) return mc(attempt === 1 ? FACTS[1]! : FACTS[6]!);
      if (slot === 2 && attempt > 1) return mc(FACTS[5]!);
      if (slot === 3 && attempt === 1) return mc(FACTS[2]!, { answer: { kind: "option", label: "E" } });
      return mc(FACTS[slot - 1]!);
    };
    const bp = blueprint([{}, {}, {}, {}, {}]);
    const runs: { seed: string; sent: string[]; arrived: string; written: unknown; prompts: string[]; retries: string[] }[] = [];
    for (let i = 1; i <= 8; i++) {
      const seed = `arrivals-${i}`;
      const net = wire(reply, seed);
      const result = await writeExam(bp, context, fakeDeps(net.client));
      expect(result.error, seed).toBeNull();
      runs.push({
        seed,
        sent: [...net.sent].sort(),
        arrived: net.arrived.join(", "),
        written: result.data,
        prompts: result.data!.exam.questions.map((q) => q.prompt_md),
        retries: net.sent.filter((s) => s.startsWith("written_question") && !s.includes("attempt 1")).map((s) => s.split(" ").slice(0, 4).join(" ")).sort(),
      });
    }
    // The seeds really did change the order the replies came back in.
    expect(new Set(runs.map((r) => r.arrived)).size).toBeGreaterThan(1);
    for (const run of runs) {
      expect(run.sent, run.seed).toEqual(runs[0]!.sent);
      expect(run.written, run.seed).toEqual(runs[0]!.written);
      // The duplicate is always settled in favour of question 2: question 4 is the one rewritten.
      expect(run.prompts, run.seed).toEqual([FACTS[0], FACTS[1], FACTS[2], FACTS[6], FACTS[4]].map((f) => `${f}?`));
      expect(run.retries, run.seed).toEqual(["written_question q3 attempt 2", "written_question q4 attempt 2"]);
    }
  });

  it("question 4's retry quotes question 2, the lower-numbered of the two", async () => {
    const quoted: string[] = [];
    const reply = (call: Call) => {
      if (call.schema !== "written_question") return agree;
      const slot = slotOf(call);
      if (attemptOf(call) > 1) quoted.push(`q${slot}: ${/near-duplicate of ([^(]+?) \(/.exec(call.user)?.[1]}`);
      if (slot === 4) return mc(attemptOf(call) === 1 ? FACTS[1]! : FACTS[6]!);
      if (slot === 2 && attemptOf(call) > 1) return mc(FACTS[5]!);
      return mc(FACTS[slot - 1]!);
    };
    for (const seed of ["quote-1", "quote-2", "quote-3", "quote-4"]) {
      quoted.length = 0;
      const result = await writeExam(blueprint([{}, {}, {}, {}]), context, fakeDeps(wire(reply, seed).client));
      expect(result.error, seed).toBeNull();
      expect(result.data!.regenerated_questions, seed).toBe(1);
      expect(quoted, seed).toEqual(["q4: question 2 of this test"]);
    }
  });

  it("a question still a near-duplicate of a lower-numbered one when its attempts run out fails with that reason", async () => {
    // Question 2 repeats question 1 on every attempt. Question 3 passes verification only on its third
    // attempt, with a repeat of question 1, so it has no attempt left once the repeat is found.
    const disputed = new Set([FACTS[5]!, FACTS[6]!].map((f) => `${f}?`));
    const reply = (call: Call) => {
      if (call.schema === "solved_question") return [...disputed].some((d) => call.user.includes(d)) ? { answer: "C", other_defensible: [], reasoning: "" } : agree;
      const slot = slotOf(call);
      const attempt = attemptOf(call);
      if (slot === 3) return mc([FACTS[5]!, FACTS[6]!, FACTS[0]!][attempt - 1]!);
      return mc(FACTS[slot === 2 ? 0 : slot - 1]!);
    };
    const bp = blueprint([{}, {}, {}]);
    for (const seed of ["out-1", "out-2", "out-3"]) {
      const failed: [number, string, number | undefined][] = [];
      const net = wire(reply, seed);
      const all = await writeExam(bp, { ...context, finishAllSlots: true, onSlotFailed: (n, reason, status) => failed.push([n, reason, status]) }, fakeDeps(net.client));
      expect(all, seed).toMatchObject({ data: null, status: 422 });
      expect(failed.map(([n, reason, status]) => [n, reason.split(" (similarity")[0], status]), seed).toEqual([
        [2, "the question is a near-duplicate of question 1 of this test", 422],
        [3, "the question is a near-duplicate of question 1 of this test", 422],
      ]);
      expect(all.error, seed).toBe(`question 2: ${failed[0]![1]}; question 3: ${failed[1]![1]}`);
      const writes = net.sent.filter((s) => s.startsWith("written_question")).map((s) => s.split(" ").slice(0, 4).join(" ")).sort();
      expect(writes, seed).toEqual([
        "written_question q1 attempt 1",
        "written_question q2 attempt 1",
        "written_question q2 attempt 2",
        "written_question q2 attempt 3",
        "written_question q3 attempt 1",
        "written_question q3 attempt 2",
        "written_question q3 attempt 3",
      ]);

      const first = await writeExam(bp, context, fakeDeps(wire(reply, seed).client));
      expect(first, seed).toMatchObject({ data: null, status: 422 });
      expect(first.error, seed).toMatch(/^question 2 failed verification 3 times: the question is a near-duplicate of question 1 of this test/);
    }
  });

  it("first attempts are unchanged: their request bodies are byte-identical to before the slot-order change", async () => {
    // Every draft passes, so every request is a first attempt. The hashes were recorded from the code before
    // duplicates were settled in slot order; a change here makes every cached first attempt miss.
    const numeric = { prompt_md: "A ball falls for 2 s from rest. How fast is it moving, in m/s?", options: null, matching: null, answer: { kind: "numeric", value: 19.6, tolerance: 0.2, unit: "m/s" }, reference_solution_md: "v = gt", rubric: null, common_mistakes: [] };
    const reply = (call: Call) => {
      if (call.schema === "solved_question") return call.user.includes("Question (numeric)") ? { answer: "19.6 m/s", other_defensible: [], reasoning: "" } : agree;
      if (call.schema === "solved_open") return noOpenConflicts.solved_open;
      if (call.schema === "open_agreement") return noOpenConflicts.open_agreement;
      const slot = slotOf(call);
      if (slot === 3) return partsDraft(["(i)", "(ii)"]);
      if (slot === 4) return numeric;
      return mc(FACTS[slot - 1]!);
    };
    const bp = blueprint([{}, {}, { ...partSlot, topic_id: "t3", chunk_ids: ["c3"] }, { section_id: "s3", type: "numeric", points: 2 }, {}]);
    const earlier = { prompt_md: "Which organelle stores water in plant cells?", options: OPTIONS.map((text_md, i) => ({ label: "ABCD"[i]!, text_md })), matching: null, parts: null };
    const net = wire(reply);
    const result = await writeExam(bp, { ...context, avoid: [avoidFromQuestion(earlier)], rounds: { 2: 2 } }, fakeDeps(net.client));
    expect(result.error).toBeNull();
    expect(result.data!.regenerated_questions).toBe(0);
    expect([...net.sent].sort()).toEqual([
      "open_agreement q? cff9ad32d7a0832aeeb71069870c71a71fc9e2aaa2560d8c37efd5aef82049f9",
      "solved_open q3 39e89a418cb94a61a8a7cae7c4850c027ce863cec622a735a6b588156744d9f0",
      "solved_question q1 286aa1e9b28082bb6078d9afa4a13d254cb61c79b4def0d01a1797913124fb01",
      "solved_question q2 751aa4252d954dd34686aec837b841d2508de51b5397f0c741a2af8986544b34",
      "solved_question q4 176f1181d59275dd793c8d95984788a39b3b4d2b2c7609614dfbabed77113cff",
      "solved_question q5 7e3e8cb8de859daf82b0a312a03a1f94995e4ee724677de8900dc5d8c3fe54d9",
      "written_question q1 attempt 1 fbc4dc2323c193b89f9bec7acaea947ccef7c5d96482cfffefe730193d7b712d",
      "written_question q2 attempt 1 e6e2d3996769a5303afa0d5bc47eeea41ba295543e0e316d2a24f6df7d0be6f6",
      "written_question q3 attempt 1 261d7ae26398dcecb1f079ae6e9a575f1ae51cd2ffa9be15937e918673b53b3a",
      "written_question q4 attempt 1 bedc88307e2092769954144cfcc5ca1c6c5fd3004dba0dd93052bbb71a419f56",
      "written_question q5 attempt 1 0f02932ca5a2912e8d6f9b2625897c0f643bc520f296c88452f8961099314ebf",
    ]);
  });
});
