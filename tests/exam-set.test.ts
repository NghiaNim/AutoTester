import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Blueprint, MaterialSet, RenderedExam } from "@/lib/schemas";
import { err, ok } from "@/lib/utils/result";
import { e03 } from "../evals/defs/e03-structure";
import { e07 } from "../evals/defs/e07-print";
import { EXAM_SET_STAGES, ExamSet, ExamSetStages, buildExamSet, skippedNotes } from "../evals/lib/exam-set";
import { loadPack } from "../evals/lib/packs";
import { Blocked } from "../evals/lib/types";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";

const packDir = path.join(import.meta.dirname, "..", "fixtures", "packs", "mc-quiz");

/** Stages that never call a model; writeExam answers from `write` by call order. */
function fakeStages(write: (call: number) => ReturnType<ExamSetStages["writeExam"]> extends Promise<infer R> ? R : never): ExamSetStages {
  let calls = 0;
  const exam = { questions: [], layout_manifest: { page_count: 1, pages: [] } } as unknown as RenderedExam;
  return {
    ...EXAM_SET_STAGES,
    extractStyle: (async () => ok((await loadPack(packDir)).style)) as never,
    ingestMaterials: (async () => ok({ chunks: [], topics: [] } as unknown as MaterialSet)) as never,
    planExam: (() => ok({} as Blueprint)) as never,
    writeExam: (async () => write(++calls)) as never,
    renderExam: (async () => ok({ exam, pdf: new Uint8Array() })) as never,
  };
}

const written = () => ok({ exam: { questions: [] }, key: { entries: [] }, regenerated_questions: 0 }) as never;

describe("exam set", () => {
  it("records a failed writeExam and generates the rest", async () => {
    const pack = await loadPack(packDir);
    const stages = fakeStages((call) => (call === 1 ? (err("question 3: the solver disagreed", 422) as never) : written()));
    const set = await buildExamSet([pack], fakeDeps(fakeLlm({})), "topic_list", stages);
    expect(set.entries.map((e) => e.generation)).toEqual([2]);
    expect(set.failed).toEqual([{ pack, form: "topic_list", generation: 1, stage: "writeExam", error: "question 3: the solver disagreed" }]);
    expect(skippedNotes(set)).toEqual(["mc-quiz/topic_list/v1: skipped, not generated (writeExam failed: question 3: the solver disagreed)"]);
  });

  it("stops at the spend cap: every later test would fail the same way", async () => {
    const pack = await loadPack(packDir);
    const stages = fakeStages(() => err("Spend cap reached: $0.00 of $0.00", 402) as never);
    await expect(buildExamSet([pack], fakeDeps(fakeLlm({})), "topic_list", stages)).rejects.toBeInstanceOf(Blocked);
  });

  it("E3 counts a failed test as a failed exam; E7 skips it and says so", async () => {
    const pack = await loadPack(packDir);
    const set: ExamSet = { entries: [], failed: [{ pack, form: "topic_list", generation: 1, stage: "writeExam", error: "boom" }] };
    const e3 = await e03.run({ examSet: async () => set } as never);
    expect(e3.measures.map((m) => m.value)).toEqual(["0.0% (0/1)", "0.0% (0/1)", "0.0% (0/1)"]);
    expect(e3.failures).toEqual(["mc-quiz/topic_list/v1: not generated (writeExam failed: boom)"]);
    const e7 = await e07.run({ examSet: async () => set } as never);
    expect(e7.failures).toEqual(["mc-quiz/topic_list/v1: skipped, not generated (writeExam failed: boom)"]);
  });
});
