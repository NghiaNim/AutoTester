import { gradeAll, loadScanPages, realHandwritingMeasure, scoreGrading } from "../lib/grading-score";
import { loadSubmissions } from "../lib/submissions";
import type { EvalDef } from "../lib/types";
import { needSubmissions } from "./pending";

export const e09: EvalDef = {
  id: "E9",
  title: "Grading accuracy",
  kind: "gate",
  milestone: "M5",
  measure: "Objective questions: score given the reading. Open-ended: distance from gold, and mean signed error, which shows leniency or harshness. Exam total against gold.",
  bar: "Objective 100%. Open-ended within 25% of the question's points (one rubric level) on at least 90%, exact on at least 65%, mean signed error within 5% of available points. Total within 5 percentage points on at least 90% of papers and never beyond 10. Real handwriting set: total within 7 points on every paper, with each disagreement listed for the owner.",

  async run(ctx) {
    await needSubmissions(ctx);
    const submissions = await loadSubmissions(ctx.root);
    // The owner's real handwriting set costs nothing to look for, so it is settled before any model call.
    const real = await realHandwritingMeasure(ctx.root);

    // Graded from gold readings plus the scan images, so a miss is the grader's own and not the reader's.
    const pages = await loadScanPages(submissions);
    const graded = await gradeAll(submissions, pages, ctx.deps);
    const scored = scoreGrading(graded);
    return { measures: [...scored.measures, real], failures: [...scored.failures, `${real.name}: ${real.value}`] };
  },
};
