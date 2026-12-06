import { skippedNotes } from "../lib/exam-set";
import { judgeStyleRun } from "../lib/style-judge";
import { EvalDef } from "../lib/types";

export const e04: EvalDef = {
  id: "E4",
  title: "Style match",
  kind: "gate",
  milestone: "M3",
  measure:
    "A blind judge compares a generated test with real samples, ignoring subject. It scores six dimensions from 1 to 5: wording, stem length, difficulty, option or sub-part construction, formatting conventions, and \"same author\". Each pack has two anchors. The ceiling is real against real in the same style. The floor is real against real across styles.",
  bar: "Judge check first: ceiling minus floor is at least 1.5. Then the generated mean is within 0.5 of the ceiling, and no dimension is more than 1.0 below it, over at least 40 comparisons.",

  async run(ctx) {
    const set = await ctx.examSet();
    const { measures, failures } = await judgeStyleRun(ctx.packs, set.entries, ctx.deps);
    return { measures, failures: [...skippedNotes(set), ...failures] };
  },
};
