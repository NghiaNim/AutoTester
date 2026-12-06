import { identifyAttempts, judgeTranscription, loadJudgeCheckPairs, readAttempts, scoreReading, transcriptionJudgeCheck } from "../lib/reading-score";
import type { TranscriptionJudge, VersionData } from "../lib/reading-score";
import { loadSubmissions } from "../lib/submissions";
import { EvalDef, every } from "../lib/types";
import { needSubmissions } from "./pending";

export const e08: EvalDef = {
  id: "E8",
  title: "Reading",
  kind: "gate",
  milestone: "M4",
  measure:
    "Page identification. Detection of missing, duplicate and foreign pages. Selected-option accuracy. Changed answers. Blank handling. Whether short-answer transcriptions keep the meaning.",
  bar: "Page ID 100% on scans and at least 98% on photos. Detection 100%. Options at least 99% on scans and 97% on photos. Changed answers at least 90%. No blank earns points, and at most 1% of real answers are read as blank. Transcription at least 95%.",

  async run(ctx) {
    await needSubmissions(ctx);
    const submissions = await loadSubmissions(ctx.root);

    // Page identification costs nothing, so it runs first: a broken image stops the run before any paid call.
    const identified = { scan: await identifyAttempts(submissions, "scan"), photo: await identifyAttempts(submissions, "photo") };

    // The transcription judge must pass its own check before transcription means anything.
    const pairs = await loadJudgeCheckPairs(ctx.root);
    const check = await transcriptionJudgeCheck(pairs, ctx.deps);
    const checkMeasure = every("judge check: hand-written (written, transcription) pairs judged same or different meaning correctly", check.correct, check.total);
    const judge: TranscriptionJudge | null = checkMeasure.pass ? (written, transcription, where) => judgeTranscription(written, transcription, ctx.deps, where) : null;

    // Reading calls the app's read model once per identified page.
    const data = {} as Record<"scan" | "photo", VersionData>;
    for (const version of ["scan", "photo"] as const) data[version] = { identified: identified[version], readings: await readAttempts(submissions, version, ctx.deps) };

    const scored = await scoreReading(submissions, data, judge);
    return { measures: [checkMeasure, ...scored.measures], failures: [...check.failures, ...scored.failures] };
  },
};
