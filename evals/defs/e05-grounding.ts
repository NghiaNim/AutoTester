import { skippedNotes } from "../lib/exam-set";
import { JUDGE_CHECK_SIZE, MAX_VERSION_OVERLAP, generalKnowledgeQuestions, groundingVerdicts, judgeCheck, sampleProblems, topicCoverage, versionOverlap } from "../lib/grounding";
import { EvalDef, atLeast, every, formatRatio } from "../lib/types";

export const e05: EvalDef = {
  id: "E5",
  title: "Grounding and coverage",
  kind: "gate",
  milestone: "M3",
  measure:
    "(a) A judge sees only the cited chunks and confirms they support the keyed answer. (b) Share of `topics.json` topics with at least one question. (c) Questions on sample-only subjects, or near-duplicates of sample questions. (d) Near-duplicate share between two versions from the same inputs.",
  bar: "(a) At least 95%. (b) At least 90% when the test has as many questions as topics. (c) Zero. (d) At most 15%.",

  async run(ctx) {
    const set = await ctx.examSet();
    const entries = set.entries;
    const failures: string[] = skippedNotes(set);

    // The judge must pass its own check before (a) means anything.
    const check = await judgeCheck(entries, ctx.deps);
    const checkMeasures = [
      atLeast(`judge check: own chunks judged supported (of up to ${JUDGE_CHECK_SIZE})`, check.own.supported, check.own.total, 90),
      atLeast(`judge check: other chunks judged unsupported (of up to ${JUDGE_CHECK_SIZE})`, check.foreign.unsupported, check.foreign.total, 90),
    ];
    failures.push(...check.failures);
    if (checkMeasures.some((m) => !m.pass)) {
      failures.push("the grounding judge failed its own check, so (a) to (c) were not scored");
      return { measures: checkMeasures, failures };
    }

    const verdicts = await groundingVerdicts(entries, ctx.deps);
    const supported = verdicts.filter((v) => v.supported).length;
    for (const v of verdicts.filter((x) => !x.supported)) failures.push(`${v.pack}/${v.form}/v${v.generation} question ${v.number} not supported: ${v.reason}`);

    const skipped = generalKnowledgeQuestions(entries);
    const coverage = await topicCoverage(entries, ctx.deps);
    const coverageOk = (r: { covered: number; total: number }) => r.covered >= 0.9 * r.total;
    for (const r of coverage.filter((x) => !coverageOk(x))) failures.push(`${r.pack}/${r.form}/v${r.generation}: ${r.covered} of ${r.total} topics have a question`);

    const problems = await sampleProblems(entries, ctx.deps);
    for (const p of problems) failures.push(`${p.pack}/${p.form}/v${p.generation} question ${p.number}: ${p.reason}`);
    const questions = entries.reduce((n, e) => n + e.exam.questions.length, 0);

    const overlaps = versionOverlap(entries);
    const overlapOk = overlaps.filter((r) => r.share <= MAX_VERSION_OVERLAP + 1e-9).length;
    for (const r of overlaps.filter((x) => x.share > MAX_VERSION_OVERLAP + 1e-9)) {
      failures.push(`${r.pack}/${r.form}: ${r.count} version 2 questions near-duplicate version 1 (${formatRatio(Number(r.count.split("/")[0]), Number(r.count.split("/")[1]))})`);
    }

    return {
      measures: [
        ...checkMeasures,
        {
          ...atLeast("(a) questions whose cited chunks support the keyed answer", supported, verdicts.length, 95),
          name: `(a) questions whose cited chunks support the keyed answer (${skipped} questions from general-knowledge exams not judged: no chunks to cite)`,
        },
        coverage.length === 0
          ? { name: "(b) topics with at least one question", pass: true, value: "not measured: no test has as many questions as topics", bar: "at least 90% when the test has as many questions as topics" }
          : every("(b) exams with at least 90% of topics covered", coverage.filter(coverageOk).length, coverage.length),
        every("(c) questions with no sample-subject or sample-copy problem", questions - new Set(problems.map((p) => `${p.pack}/${p.form}/${p.generation}/${p.number}`)).size, questions),
        every("(d) pack and form pairs with at most 15% version overlap", overlapOk, overlaps.length),
      ],
      failures,
    };
  },
};
