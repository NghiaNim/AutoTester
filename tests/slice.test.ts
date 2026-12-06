import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runSlice } from "@/evals/lib/slice";
import { chromePath } from "@/lib/render/chrome";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";

const packDir = path.join(import.meta.dirname, "..", "fixtures", "packs", "mc-quiz");
const gold = JSON.parse(readFileSync(path.join(packDir, "style.json"), "utf8"));

/** Pseudo-words, so no two fake questions share content words. */
const SYLLABLES = ["ka", "lo", "mi", "ne", "su", "ta", "vo", "ri", "pe", "zu", "ba", "do"];
const word = (n: number) => [0, 1, 2].map((i) => SYLLABLES[Math.floor(n / SYLLABLES.length ** i) % SYLLABLES.length]).join("") + "x";

describe.skipIf(chromePath() === null)("the slice, offline", () => {
  let out = "";
  afterAll(async () => {
    if (out) await rm(out, { recursive: true, force: true });
  });

  it(
    "runs every stage from samples to a graded report and grades the simulated answers exactly",
    async () => {
      out = await mkdtemp(path.join(tmpdir(), "mts-slice-"));
      let written = 0;
      const llm = fakeLlm({
        style_profile: gold,
        image_text: { text: "The Pacific Ring of Fire is a belt of volcanoes and earthquakes around the Pacific plate.", has_content: true },
        topic_map: (request) => {
          const ids = [...new Set(llm.textOf(request).match(/\b[0-9a-f]{8}-\d+\b/g) ?? [])];
          return { units: [{ name: "Plate tectonics", topics: [{ name: "Continental drift", weight: 2, chunk_ids: ids.slice(0, 5) }, { name: "Plate boundaries", weight: 1, chunk_ids: ids.slice(5) }] }] };
        },
        written_question: (request) => {
          const target = /correct answer is option ([A-D])/.exec(llm.textOf(request))?.[1] ?? "A";
          const base = 1000 + 20 * written++;
          return {
            prompt_md: `Which ${word(base)} ${word(base + 1)} ${word(base + 2)} ${word(base + 3)}?`,
            options: ["A", "B", "C", "D"].map((label, i) => ({ label, text_md: `${label === target ? "Verum " : ""}${word(base + 4 + i)} ${word(base + 8 + i)}` })),
            matching: null,
            answer: { kind: "option", label: target },
            reference_solution_md: "From the notes.",
            rubric: null,
            common_mistakes: [],
          };
        },
        // The fake solver finds the option the fake writer marked; it never sees the key.
        solved_question: (request) => ({ answer: /([A-D])\. Verum/.exec(llm.textOf(request))?.[1] ?? "?", other_defensible: [], reasoning: "" }),
        // A perfect reader: reports exactly the simulated pen marks for the questions on the page it is shown.
        page_reading: (request) => {
          const simulated = JSON.parse(readFileSync(path.join(out, "simulated.json"), "utf8")) as { responses: Record<string, { option?: string } | null> };
          const numbers = [...llm.textOf(request).matchAll(/^number (\d+)/gm)].map((m) => Number(m[1]));
          return {
            questions: numbers.map((number) => {
              const mark = simulated.responses[number];
              return mark
                ? { number, state: "answered", selected_option: mark.option ?? null, transcription: null, confidence: 0.95 }
                : { number, state: "blank", selected_option: null, transcription: null, confidence: 0.95 };
            }),
          };
        },
      });

      const lines: string[] = [];
      const result = await runSlice({ packDir, out, deps: fakeDeps(llm), log: (line) => lines.push(line) });
      expect(result.failure).toBeNull();
      expect(result.code).toBe(0);
      expect(result.summary).toMatchObject({ objective_matches: true, expected_objective_points: 14, objective_points: 14, max_points: 20 });
      expect(result.summary!.page_report).toMatchObject({ missing: [], duplicate: [], foreign: [] });
      for (const name of ["extractStyle", "ingestMaterials", "planExam", "writeExam", "renderExam", "readSubmission", "gradeAttempt"]) {
        expect(lines.some((l) => l.startsWith(`ok ${name}`))).toBe(true);
      }
      for (const file of ["exam.pdf", "answerKey.json", "summary.json", "pages/page-1.png"]) expect(existsSync(path.join(out, file))).toBe(true);
    },
    180_000,
  );

  it("stops at the failing stage and names it", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mts-slice-"));
    try {
      const result = await runSlice({ packDir, out: dir, deps: fakeDeps(fakeLlm({})), log: () => undefined });
      expect(result.code).toBe(1);
      expect(result.failure).toMatchObject({ stage: "extractStyle" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
