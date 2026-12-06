import { describe, expect, it } from "vitest";
import { e06 } from "@/evals/defs/e06-key";
import { longestIsCorrectShare, optionFlags, positionShares, solveAll, type KeyEntry } from "@/evals/lib/key-checks";
import { readFileSync } from "node:fs";
import path from "node:path";
import { writeExam } from "@/lib/pipeline";
import { checkAgreement, toWritten } from "@/lib/pipeline/write-exam";
import { StyleProfileSchema } from "@/lib/schemas";
import type { Blueprint, MaterialSet } from "@/lib/schemas";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";

type Q = KeyEntry["exam"]["questions"][number];

/** A four-option question; `texts` are the option texts A to D, `key` the keyed label. */
function mc(number: number, key: string, texts = ["one", "two", "three", "four"], chunks = ["c1"]): { q: Q; k: KeyEntry["key"]["entries"][number] } {
  return {
    q: {
      number,
      section_id: "s1",
      type: "multiple_choice",
      prompt_md: `Stem ${number}?`,
      options: texts.map((t, i) => ({ label: "ABCD"[i]!, text_md: t })),
      matching: null,
      parts: null,
      points: 1,
      answer_space: { kind: "none" },
      topic_id: "t1",
      source_chunk_ids: chunks,
    } as unknown as Q,
    k: { number, answer: { kind: "option", label: key }, reference_solution_md: "SECRET-REFSOL", rubric: null, common_mistakes: [] },
  };
}

function entry(items: { q: Q; k: KeyEntry["key"]["entries"][number] }[], extra: { generalKnowledge?: boolean; pack?: string } = {}): KeyEntry {
  return {
    pack: { manifest: { id: extra.pack ?? "p" } },
    form: "deck",
    generation: 1,
    materials: {
      chunks: ["c1", "c2", "c3"].map((id) => ({ id, text: `text of ${id}`, source: { kind: "text" } })),
      topics: [{ id: "t1", name: "One", chunk_ids: ["c1", "c2"] }],
    },
    exam: { general_knowledge: extra.generalKnowledge ?? false, questions: items.map((i) => i.q) },
    key: { schema_version: 1, exam_id: "e", entries: items.map((i) => i.k) },
  } as unknown as KeyEntry;
}

const keys = (labels: string[]) => labels.map((l, i) => mc(i + 1, l));

describe("positionShares", () => {
  it("position share flags an exam with 9 of 20 keys on A", () => {
    const labels = [...Array(9).fill("A"), ...Array(11).fill(0).map((_, i) => "BCD"[i % 3]!)];
    const [row, ...rest] = positionShares([entry(keys(labels))]);
    expect(rest).toHaveLength(0);
    expect(row).toMatchObject({ exam: "p/deck/v1", label: "A" });
    expect(row!.max_share).toBeCloseTo(0.45);
    expect(row!.max_share > 0.4).toBe(true);
  });

  it("an exam with 19 four-option questions is not counted for position", () => {
    const labels = Array(19).fill(0).map((_, i) => "ABCD"[i % 4]!);
    expect(positionShares([entry(keys(labels))])).toEqual([]);
    expect(longestIsCorrectShare([entry(keys(labels))])).toEqual([]);
  });
});

describe("longestIsCorrectShare", () => {
  it("the longest option counts only when strictly longest", () => {
    const items = Array.from({ length: 20 }, (_, i) => {
      if (i < 4) return mc(i + 1, "A", ["a long correct answer here", "short", "short", "short"]); // strictly longest
      if (i < 8) return mc(i + 1, "A", ["same words here", "same words here", "other", "other"]); // tied for longest
      return mc(i + 1, "B", ["a long wrong answer here", "tiny", "tiny", "tiny"]); // longest is wrong
    });
    const [row] = longestIsCorrectShare([entry(items)]);
    expect(row).toMatchObject({ exam: "p/deck/v1", counted: 20 });
    expect(row!.share).toBeCloseTo(4 / 20);
  });
});

describe("solveAll and optionFlags", () => {
  it("the solver gets every chunk of the question's topic and never the key", async () => {
    const llm = fakeLlm({ solved_question: { answer: "A", other_defensible: [], reasoning: "r" } });
    const rows = await solveAll([entry([mc(1, "A")])], fakeDeps(llm));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.agree).toBe(true);
    const seen = llm.textOf(llm.requests[0]!);
    expect(llm.requests[0]!.role).toBe("solve");
    expect(seen).toContain("text of c1");
    expect(seen).toContain("text of c2");
    expect(seen).not.toContain("text of c3");
    expect(seen).not.toContain("SECRET-REFSOL");
  });

  describe("against the writer's real solver requests", () => {
    const gold = JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "fixtures", "packs", "mc-quiz", "style.json"), "utf8"));
    const style = StyleProfileSchema.parse({
      ...gold,
      question_types: [...gold.question_types, { question_type: "matching", stem_words: { min: 4, max: 40 }, options: null, sub_parts: null, answer_space: { kind: "blank", lines: 3 }, show_work: false }],
    });
    const FACT = "Mitochondria produce ATP through cellular respiration";
    const item = (label: string, text_md: string) => ({ label, text_md });
    const pairs = [{ left: "1", right: "B" }, { left: "2", right: "C" }, { left: "3", right: "A" }];
    const drafts = [
      { prompt_md: `${FACT}?`, options: ["Nucleus", "Golgi apparatus", "Chloroplast", "Vacuole"].map((t, i) => item("ABCD"[i]!, t)), matching: null, parts: null, answer: { kind: "option", label: "B" }, reference_solution_md: "REFSOL", rubric: null, common_mistakes: [] },
      { prompt_md: "Match each organelle to the job it does in the cell.", options: null, matching: { left: [item("1", "Mitochondrion"), item("2", "Ribosome"), item("3", "Lysosome")], right: [item("A", "Digests worn parts"), item("B", "Makes ATP"), item("C", "Builds proteins")] }, parts: null, answer: { kind: "matching", pairs }, reference_solution_md: "REFSOL", rubric: null, common_mistakes: [] },
    ];

    for (const general of [false, true]) {
      it(`no eval solver request body equals a writer solver request body (${general ? "general-knowledge exam" : "exam from materials"})`, async () => {
        const materials = {
          schema_version: 1,
          id: "ms",
          chunks: general ? [] : [{ id: "c1", text: FACT, source: { kind: "file", file: "deck.pptx", page: null, slide: 1 } }],
          topics: [{ id: "t1", name: "Topic 1", weight: 1, chunk_ids: general ? [] : ["c1"], excluded: false, unit: "Materials" }],
          topic_list_only: general,
        } as unknown as MaterialSet;
        const slot = { section_id: "s1", points: 1, parts: null, difficulty: "recall", topic_id: "t1", chunk_ids: general ? [] : ["c1"] };
        const blueprint = {
          schema_version: 1, id: "bp", style_name: style.name, material_set_id: "ms", version: 1, general_knowledge: general, time_limit_minutes: 25,
          sections: style.sections.map((s) => ({ id: s.id, title: s.title_template, instructions: s.instructions })),
          slots: [{ number: 1, type: "multiple_choice", ...slot }, { number: 2, type: "matching", ...slot }],
        } as unknown as Blueprint;
        const writerLlm = fakeLlm({
          written_question: (r) => (r.system.includes("none (not a choice question)") ? drafts[1] : drafts[0]),
          solved_question: { answer: "B", other_defensible: [], reasoning: "r" },
          solved_matching: { pairs: [{ left: "1", right: "B" }, { left: "2", right: "C" }, { left: "3", right: "A" }] },
        });
        const result = await writeExam(blueprint, { style, materials, avoid: [] }, fakeDeps(writerLlm));
        expect(result.error).toBeNull();
        const written = result.data!;
        const writerBodies = writerLlm.requests.filter((r) => r.role === "solve").map((r) => JSON.stringify([r.system, r.model, r.temperature, r.user, r.schema_name, r.prompt_version]));
        expect(writerBodies).toHaveLength(2);

        const e = { pack: { manifest: { id: "p" } }, form: "deck", generation: 1, materials, exam: written.exam, key: written.key } as unknown as KeyEntry;
        const evalLlm = fakeLlm({
          solved_question: { answer: "B", other_defensible: [], reasoning: "r" },
          solved_matching: { pairs: [{ left: "1", right: "B" }, { left: "2", right: "C" }, { left: "3", right: "A" }] },
        });
        const rows = await solveAll([e], fakeDeps(evalLlm));
        expect(rows).toHaveLength(2);
        const evalBodies = evalLlm.requests.map((r) => JSON.stringify([r.system, r.model, r.temperature, r.user, r.schema_name, r.prompt_version]));
        expect(evalBodies).toHaveLength(2);
        for (const b of evalBodies) expect(writerBodies).not.toContain(b);
      });
    }
  });

  it("an exam set with only open questions fails E6 on agreement and on the judge check", async () => {
    const open = mc(1, "A");
    (open.q as { type: string; options: null }).type = "essay";
    (open.q as { options: null }).options = null;
    open.k.answer = { kind: "open" } as never;
    const llm = fakeLlm({});
    const outcome = await e06.run({ examSet: async () => ({ entries: [entry([open])], failed: [] }), deps: fakeDeps(llm) } as never);
    expect(outcome.measures.find((m) => m.name.includes("agreement"))!.pass).toBe(false);
    expect(outcome.measures.find((m) => m.name.includes("judge check"))!.pass).toBe(false);
    expect(outcome.measures.every((m) => m.pass)).toBe(false);
  });

  it("a general-knowledge exam is solved with no material", async () => {
    const llm = fakeLlm({ solved_question: { answer: "A", other_defensible: [], reasoning: "r" } });
    await solveAll([entry([mc(1, "A")], { generalKnowledge: true })], fakeDeps(llm));
    expect(llm.textOf(llm.requests[0]!)).not.toContain("Source material");
  });

  it("open questions are not solved", async () => {
    const llm = fakeLlm({ solved_question: { answer: "A", other_defensible: [], reasoning: "r" } });
    const open = mc(1, "A");
    (open.q as { type: string; options: null }).type = "essay";
    (open.q as { options: null }).options = null;
    open.k.answer = { kind: "open" } as never;
    expect(await solveAll([entry([open])], fakeDeps(llm))).toEqual([]);
    expect(llm.requests).toHaveLength(0);
  });

  it("flags a question when the judge finds anything but the keyed option defensible", async () => {
    const answers = [["A"], ["A", "C"], []];
    let i = 0;
    const llm = fakeLlm({ option_defensibility: () => ({ defensible: answers[i++] }) });
    const rows = await optionFlags([entry([mc(1, "A"), mc(2, "A"), mc(3, "A")])], fakeDeps(llm));
    expect(rows.map((r) => r.flagged)).toEqual([false, true, true]);
    expect(llm.requests[0]!.role).toBe("judge");
    expect(llm.textOf(llm.requests[0]!)).not.toContain("SECRET-REFSOL");
  });

  it("solver disagreement and a two-defensible-options judge answer both fail their measures", async () => {
    const entries = [entry(Array.from({ length: 10 }, (_, i) => mc(i + 1, "A")))];
    const llm = fakeLlm({
      solved_question: { answer: "B", other_defensible: [], reasoning: "r" },
      option_defensibility: (request) => ({ defensible: llm.textOf(request).includes("ALTERED") ? ["A", "B"] : ["A", "B"] }),
    });
    const outcome = await e06.run({ examSet: async () => ({ entries, failed: [] }), deps: fakeDeps(llm) } as never);
    const by = (s: string) => outcome.measures.find((m) => m.name.includes(s));
    // the judge flags everything, so it fails its own check (unaltered questions must not be flagged)
    expect(by("judge check: unaltered")!.pass).toBe(false);
    expect(outcome.failures.join("\n")).toContain("judge failed its own check");
  });

  it("with a sound judge, disagreement fails agreement and two defensible options fail flags", async () => {
    const entries = [entry(Array.from({ length: 10 }, (_, i) => mc(i + 1, "A", ["one", "two", "three", "four"])))];
    const llm = fakeLlm({
      solved_question: { answer: "B", other_defensible: [], reasoning: "r" },
      // altered copies repeat one option text four times; the judge flags those, and flags 1 real question in 10
      option_defensibility: (request) => {
        const text = llm.textOf(request);
        const altered = /A\. one\nB\. one/.test(text);
        if (altered) return { defensible: ["A", "B", "C", "D"] };
        return { defensible: text.includes("Stem 1?") ? ["A", "B"] : ["A"] };
      },
    });
    const outcome = await e06.run({ examSet: async () => ({ entries, failed: [] }), deps: fakeDeps(llm) } as never);
    const by = (s: string) => outcome.measures.find((m) => m.name.includes(s))!;
    expect(by("judge check: altered").pass).toBe(true);
    expect(by("judge check: unaltered").pass).toBe(true);
    expect(by("agreement").pass).toBe(false);
    expect(by("multiple-choice questions where").pass).toBe(false);
    expect(outcome.failures.join("\n")).toContain("question 1");
  });

  it("writeExam still rejects a solver disagreement", () => {
    const { q, k } = mc(1, "A");
    const written = toWritten(q, k);
    expect(written.answer).toEqual({ kind: "option", label: "A" });
    expect(checkAgreement(written, { answer: "B", other_defensible: [], reasoning: "r" })).toContain("key says A");
    expect(checkAgreement(written, { answer: "A", other_defensible: [], reasoning: "r" })).toBeNull();
  });
});
