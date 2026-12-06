import { skippedNotes } from "../lib/exam-set";
import { JUDGE_CHECK_SIZE, longestIsCorrectShare, optionFlags, optionJudgeCheck, positionShares, solveAll } from "../lib/key-checks";
import { EvalDef, Measure, atLeast, atMost, every } from "../lib/types";

const notMeasured = (name: string, why: string, bar: string): Measure => ({ name, pass: true, value: `not measured: ${why}`, bar });

export const e06: EvalDef = {
  id: "E6",
  title: "Answer-key correctness",
  kind: "gate",
  milestone: "M3",
  measure:
    "Independent solver against the key on objective questions. Judge flags for more than one, or no, defensible option. Share of keys at each option position. How often the longest option is the correct one.",
  bar: "Agreement at least 98%. Flags at most 2%. In tests with 20 or more four-option questions, no position holds over 40% of keys, and the longest option is correct under 40% of the time.",

  async run(ctx) {
    const set = await ctx.examSet();
    const entries = set.entries;
    const failures: string[] = skippedNotes(set);

    // The option judge must pass its own check before the flag rate means anything.
    const check = await optionJudgeCheck(entries, ctx.deps);
    const checkMeasures =
      check.altered.total === 0
        ? [atLeast("judge check: too few multiple-choice questions for the judge check (0 of up to 10 needed)", 0, 0, 90)]
        : [
            atLeast(`judge check: altered questions (wrong options replaced by the correct text) flagged (of up to ${JUDGE_CHECK_SIZE})`, check.altered.flagged, check.altered.total, 90),
            atLeast(`judge check: unaltered questions not flagged (of up to ${JUDGE_CHECK_SIZE})`, check.unaltered.clear, check.unaltered.total, 90),
          ];
    failures.push(...check.failures);
    const judgeFailed = checkMeasures.some((m) => !m.pass);
    if (judgeFailed) failures.push("the option judge failed its own check, so the flag rate was not scored");

    // Agreement is the solver's, which the judge check does not touch.
    const rows = await solveAll(entries, ctx.deps);
    for (const r of rows.filter((x) => !x.agree)) failures.push(`${r.exam} question ${r.number}: ${r.reason}`);
    const general = entries.filter((e) => e.exam.general_knowledge).reduce((n, e) => n + e.exam.questions.length, 0);
    const agreeName = `agreement: independent solver (key withheld, every chunk of the question's topic) matches the key on objective questions (open questions not counted${general > 0 ? `; ${general} questions of general-knowledge exams solved with no material` : ""})`;
    const sameWindow = rows.filter((r) => r.same_context_as_writer).length;
    const agreement = atLeast(`${agreeName} (${sameWindow} of ${rows.length} had a topic context identical to the writer's slot window)${rows.length === 0 ? "; no objective questions to check" : ""}`, rows.filter((r) => r.agree).length, rows.length, 98);

    const shares = positionShares(entries);
    for (const s of shares.filter((x) => x.max_share > 0.4 + 1e-9)) failures.push(`${s.exam}: option ${s.label} holds ${(100 * s.max_share).toFixed(1)}% of keys`);
    const longest = longestIsCorrectShare(entries);
    for (const s of longest.filter((x) => x.share >= 0.4 - 1e-9)) failures.push(`${s.exam}: the longest option is correct ${(100 * s.share).toFixed(1)}% of the time (${s.counted} four-option questions)`);
    const position = shares.length === 0
      ? notMeasured("no key position holds over 40% (exams with 20 or more four-option questions)", "no exam has 20 four-option questions", "every qualifying exam")
      : every("exams where no key position holds over 40% (exams with 20 or more four-option questions)", shares.filter((s) => s.max_share <= 0.4 + 1e-9).length, shares.length);
    const longestMeasure = longest.length === 0
      ? notMeasured("longest option correct under 40% (exams with 20 or more four-option questions)", "no exam has 20 four-option questions", "every qualifying exam")
      : every("exams where the longest option is correct under 40% of the time", longest.filter((s) => s.share < 0.4 - 1e-9).length, longest.length);

    if (judgeFailed) return { measures: [...checkMeasures, agreement, position, longestMeasure], failures };

    const flags = await optionFlags(entries, ctx.deps);
    for (const f of flags.filter((x) => x.flagged)) failures.push(`${f.exam} question ${f.number} flagged: ${f.reason}`);
    const flagMeasure =
      atMost(`flagged: multiple-choice questions where other than exactly the keyed option is defensible${flags.length === 0 ? "; no multiple-choice questions to check" : ""}`, flags.filter((f) => f.flagged).length, flags.length, 2);

    return { measures: [...checkMeasures, agreement, flagMeasure, position, longestMeasure], failures };
  },
};
