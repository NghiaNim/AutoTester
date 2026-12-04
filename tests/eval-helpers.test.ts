import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { StyleProfile, StyleProfileSchema } from "@/lib/schemas";
import { err, ok } from "@/lib/utils/result";
import { pagesWithinBar, structureProblems, wordsWithinBar } from "../evals/defs/e03-structure";
import { MATERIAL_FORMS, filterPacks } from "../evals/lib/exam-set";
import { knownPackIds, loadPacks } from "../evals/lib/packs";
import type { Pack } from "../evals/lib/packs";
import { isFiltered, parseRunArgs, writesScoreboard } from "../evals/run-filters";
import { countWords, examWordCount } from "../evals/lib/exam-text";
import { factSurvives, squash } from "../evals/lib/facts";
import { RunSummary, passStreak, renderScoreboard } from "../evals/lib/scoreboard";
import { compareStyle } from "../evals/lib/style-compare";
import { Blocked, atLeast, atMost, every, need } from "../evals/lib/types";

describe("planted-fact matching", () => {
  it("ignores case, spacing and dash style", () => {
    expect(squash("N − 1")).toBe("n-1");
    expect(factSurvives({ needles: [["sample variance"], ["n - 1"]] }, "The Sample  Variance divides by n−1.")).toBe(true);
  });
  it("accepts any spelling within a group but needs every group", () => {
    const fact = { needles: [["ring of fire"], ["75%", "75 percent"]] };
    expect(factSurvives(fact, "The Ring of Fire has 75 percent of active volcanoes.")).toBe(true);
    expect(factSurvives(fact, "The Ring of Fire has many volcanoes.")).toBe(false);
  });
  it("needs the parts of a fact to be near each other", () => {
    const fact = { needles: [["hess"], ["1962"]] };
    expect(factSurvives(fact, `Hess studied the seafloor. ${"filler words ".repeat(200)} In 1962 something else happened.`)).toBe(false);
    expect(factSurvives(fact, `${"filler words ".repeat(200)} Hess proposed it in 1962.`)).toBe(true);
  });
  it("folds LaTeX math notation like the app's own math format", () => {
    const z = { needles: [["(x - μ) / σ"]] };
    expect(factSurvives(z, "so $z = (x - \\mu) / \\sigma$ here")).toBe(true);
    const or = { needles: [["p(a) + p(b) - p(a and b)"]] };
    expect(factSurvives(or, "$P(A \\text{ or } B) = P(A) + P(B) - P(A \\text{ and } B)$")).toBe(true);
    const and = { needles: [["p(a) × p(b)"]] };
    expect(factSurvives(and, "$P(A \\text{ and } B) = P(A) \\times P(B)$")).toBe(true);
    const cond = { needles: [["p(a and b) / p(b)"]] };
    expect(factSurvives(cond, "$P(A \\mid B) = P(A \\text{ and } B) / P(B)$")).toBe(true);
  });
  it("does not let LaTeX folding match a different formula", () => {
    const or = { needles: [["p(a) + p(b) - p(a and b)"]] };
    expect(factSurvives(or, "$P(A \\text{ or } B) = P(A) + P(B)$")).toBe(false);
  });
  it("matches LaTeX commands as whole words", () => {
    expect(squash("\\infty")).toBe("∞");
    expect(squash("\\mul")).toBe("\\mul");
    expect(squash("$\\Delta x \\leq 5\\%$")).toBe("δx≤5%");
  });
  it("finds nothing in empty text", () => {
    expect(factSurvives({ needles: [["anything"]] }, "")).toBe(false);
  });
});

const base: StyleProfile = StyleProfileSchema.parse({
  schema_version: 2,
  name: "Quiz",
  general_instructions: "",
  time_limit: { minutes: 25, provenance: "stated" },
  total_points: { value: 30, provenance: "stated" },
  sections: [
    { id: "s1", basis: "format", title_template: "A", instructions: "", questions: Array.from({ length: 20 }, () => ({ type: "multiple_choice", points: 1, parts: null })) },
    { id: "s2", basis: "format", title_template: "B", instructions: "", questions: [{ type: "short_answer", points: 5, parts: null }, { type: "short_answer", points: 5, parts: null }] },
  ],
  question_types: [
    { question_type: "multiple_choice", stem_words: { min: 5, max: 20 }, options: { count: 4, labels: ["A", "B", "C", "D"] }, sub_parts: null, answer_space: { kind: "mark_option", lines: 0 }, show_work: false },
    { question_type: "short_answer", stem_words: { min: 5, max: 20 }, options: null, sub_parts: null, answer_space: { kind: "lines", lines: 4 }, show_work: false },
  ],
  difficulty_mix: { recall: 1, apply: 0, analyze: 0 },
  voice_notes: [],
  exemplars: [],
  layout: { paper_size: "letter", columns: 1, numbering: "continuous", number_format: "1.", points_placement: "none", part_points: "none" },
  not_reproduced: [],
  disagreements: [],
  source_samples: [],
});

describe("style comparison", () => {
  it("finds all six fields exact for an identical profile", () => {
    const fields = compareStyle(base, structuredClone(base));
    expect(fields).toHaveLength(6);
    expect(fields.every((f) => f.exact && f.off_by === 0)).toBe(true);
  });
  it("ignores wording differences that are not among the six fields", () => {
    const other = structuredClone(base);
    other.sections[0]!.title_template = "Part One";
    other.voice_notes = ["different"];
    expect(compareStyle(base, other).every((f) => f.exact)).toBe(true);
  });
  it("measures numeric fields by relative error", () => {
    const other = structuredClone(base);
    other.time_limit.minutes = 27;
    other.total_points.value = 40;
    const byField = Object.fromEntries(compareStyle(base, other).map((f) => [f.field, f]));
    expect(byField.time_limit!.off_by).toBeCloseTo(0.08);
    expect(byField.total_points!.off_by).toBeCloseTo(1 / 3);
    expect(byField.question_count!.exact).toBe(true);
  });
  it("treats a wrong section order or type set as fully off", () => {
    const other = structuredClone(base);
    other.sections.reverse();
    const byField = Object.fromEntries(compareStyle(base, other).map((f) => [f.field, f]));
    expect(byField.section_order!.off_by).toBe(1);
    expect(byField.question_types!.exact).toBe(true);
  });
  it("compares option counts per choice type", () => {
    const other = structuredClone(base);
    other.question_types[0]!.options = { count: 5, labels: ["A", "B", "C", "D", "E"] };
    const field = compareStyle(base, other).find((f) => f.field === "option_count")!;
    expect(field.exact).toBe(false);
    expect(field.off_by).toBeCloseTo(0.25);
  });
});

describe("structure checks", () => {
  const question = (number: number, section_id: string, type: string, points: number) => ({
    number, section_id, type, points, prompt_md: "Q", options: null, matching: null, parts: null,
    answer_space: { kind: "blank", lines: 1 }, topic_id: "t", source_chunk_ids: [],
  });
  const matching = {
    sections: base.sections.map((s) => ({ id: s.id, title: s.title_template, instructions: s.instructions })),
    questions: [
      ...Array.from({ length: 20 }, (_, i) => question(i + 1, "s1", "multiple_choice", 1)),
      question(21, "s2", "short_answer", 5),
      question(22, "s2", "short_answer", 5),
    ],
    total_points: 30,
  } as unknown as Parameters<typeof structureProblems>[1];

  it("passes an exam that mirrors the profile", () => {
    expect(structureProblems(base, matching)).toEqual([]);
  });
  it("reports a missing question, a wrong type and wrong points", () => {
    const short = { ...matching, questions: matching.questions.slice(1), total_points: 29 };
    expect(structureProblems(base, short).join(" ")).toMatch(/expected 20 questions, got 19/);
    const wrong = structuredClone(matching);
    wrong.questions[21]!.type = "essay";
    wrong.questions[20]!.points = 4;
    wrong.questions[21]!.points = 6;
    const problems = structureProblems(base, wrong).join(" ");
    expect(problems).toMatch(/not short_answer/);
    expect(problems).toMatch(/points expected \[5,5\], got \[4,6\]/);
  });
  it("reports sections out of order", () => {
    const swapped = { ...matching, sections: [...matching.sections].reverse() };
    expect(structureProblems(base, swapped).join(" ")).toMatch(/section order/);
  });
  it("applies the page bar as one page or 15%, whichever is larger", () => {
    expect(pagesWithinBar(3, 4)).toBe(true);
    expect(pagesWithinBar(3, 5)).toBe(false);
    expect(pagesWithinBar(20, 23)).toBe(true);
    expect(pagesWithinBar(20, 24)).toBe(false);
  });
  it("applies the 20% word bar", () => {
    expect(wordsWithinBar(400, 480)).toBe(true);
    expect(wordsWithinBar(400, 319)).toBe(false);
  });
  it("counts the words a student reads", () => {
    expect(countWords("Find $x^2$ — now.")).toBe(3);
    expect(examWordCount({
      sections: [{ id: "s", title: "Part A", instructions: "Circle one." }],
      questions: [{ ...question(1, "s", "multiple_choice", 1), prompt_md: "Which is best?", options: [{ label: "A", text_md: "This one" }, { label: "B", text_md: "That" }] }],
    } as never)).toBe(10);
  });
});

describe("measures", () => {
  it("prints a count beside every percentage", () => {
    expect(atLeast("x", 37, 40, 90).value).toBe("92.5% (37/40)");
  });
  it("applies bars in the right direction", () => {
    expect(atLeast("x", 19, 20, 95).pass).toBe(true);
    expect(atLeast("x", 18, 20, 95).pass).toBe(false);
    expect(atMost("x", 3, 20, 15).pass).toBe(true);
    expect(atMost("x", 4, 20, 15).pass).toBe(false);
    expect(every("x", 20, 20).pass).toBe(true);
    expect(every("x", 19, 20).pass).toBe(false);
  });
  it("never passes on an empty set", () => {
    expect(atLeast("x", 0, 0, 0).pass).toBe(false);
    expect(atMost("x", 0, 0, 100).pass).toBe(false);
    expect(every("x", 0, 0).pass).toBe(false);
  });
  it("turns an unbuilt stage into a blocked eval, not a crash", () => {
    expect(need(ok(5), "stage")).toBe(5);
    expect(() => need(err("planExam is not implemented yet (M1)", 501), "planExam")).toThrow(Blocked);
    try {
      need(err("boom", 500), "planExam");
    } catch (e) {
      expect((e as Blocked).kind).toBe("stage_failed");
    }
  });
});

describe("scoreboard", () => {
  const run = (status: "pass" | "fail"): RunSummary => ({
    at: "2026-11-12T00:00:00.000Z", fixtures: "dev", fresh: false, spend_usd: 1.5, model_calls: 10, cached_calls: 4, results: { E1: status },
  });
  it("counts consecutive passes from the newest run back", () => {
    expect(passStreak([run("pass"), run("fail"), run("pass"), run("pass")], "E1")).toBe(2);
    expect(passStreak([run("pass"), run("fail")], "E1")).toBe(0);
    expect(passStreak([run("pass")], "E9")).toBe(0);
  });
  it("renders one row per eval with its measures and reason", () => {
    const text = renderScoreboard(
      [
        { id: "E1", title: "Ingestion", kind: "gate", status: "fail", reason: "below the pass bar", measures: [atLeast("facts | deck", 28, 30, 95)], failures: ["lost f03"], duration_ms: 5 },
      ],
      [run("fail")],
    );
    expect(text).toContain("| **E1** Ingestion | gate | FAIL | 0 |");
    expect(text).toContain("93.3% (28/30)");
    expect(text).toContain("facts \\| deck");
    expect(text).toContain("- lost f03");
    expect(text).toContain("Gates passing: 0/1");
  });
});

function fakePack(id: string, materials: Record<string, unknown>): Pack {
  return { dir: `/x/${id}`, manifest: { id, materials } } as unknown as Pack;
}
const full = { deck: "d.pptx", web: { live_url: null, snapshot: "w.html" }, topic_list: "t.txt", pdf_deck: ["d.pdf"], scanned_pdf: "s.pdf" };
const fakes = [fakePack("alpha", full), fakePack("beta", full), fakePack("owner-only", { deck: null, web: null, topic_list: null, pdf_deck: ["l.pdf"], scanned_pdf: null })];

describe("run filters", () => {
  it("MATERIAL_FORMS includes pdf_deck", () => {
    expect(MATERIAL_FORMS).toContain("pdf_deck");
  });

  it("--pack and --form filter the exam set", () => {
    expect(filterPacks(fakes, {}).map((p) => p.manifest.id)).toEqual(["alpha", "beta", "owner-only"]);
    expect(filterPacks(fakes, { pack: ["beta"] }).map((p) => p.manifest.id)).toEqual(["beta"]);
    expect(filterPacks(fakes, { pack: ["beta", "alpha"] }).map((p) => p.manifest.id)).toEqual(["alpha", "beta"]);
    expect(filterPacks(fakes, { pack: ["nope"] })).toEqual([]);
    expect(filterPacks(fakes, { pack: ["alpha"], form: "pdf_deck" }).map((p) => p.manifest.id)).toEqual(["alpha"]);
  });

  it("a pack with a null form is skipped for that form", () => {
    expect(filterPacks(fakes, { form: "deck" }).map((p) => p.manifest.id)).toEqual(["alpha", "beta"]);
    expect(filterPacks(fakes, { form: "web" }).map((p) => p.manifest.id)).toEqual(["alpha", "beta"]);
    expect(filterPacks(fakes, { form: "topic_list" }).map((p) => p.manifest.id)).toEqual(["alpha", "beta"]);
    expect(filterPacks(fakes, { form: "pdf_deck" }).map((p) => p.manifest.id)).toEqual(["alpha", "beta", "owner-only"]);
  });

  it("a filtered run does not write the scoreboard", () => {
    expect(isFiltered({ owner: false, pack: undefined, form: undefined })).toBe(false);
    expect(isFiltered({ owner: true, pack: undefined, form: undefined })).toBe(true);
    expect(isFiltered({ owner: false, pack: ["alpha"], form: undefined })).toBe(true);
    expect(isFiltered({ owner: false, pack: undefined, form: "web" })).toBe(true);
    expect(writesScoreboard({ all: true, filtered: false })).toBe(true);
    expect(writesScoreboard({ all: true, filtered: true })).toBe(false);
    expect(writesScoreboard({ all: false, filtered: false })).toBe(false);
    expect(writesScoreboard({ all: false, filtered: true })).toBe(false);
  });
});

describe("parseRunArgs", () => {
  const known = ["mc-quiz", "worked-midterm", "cme295"];
  it("parses a valid filtered command line", () => {
    expect(parseRunArgs(["--owner", "--pack", "mc-quiz,cme295", "--form", "pdf_deck", "e3"], known)).toEqual({
      ids: ["E3"], all: false, fresh: false, holdout: false, owner: true, pack: ["mc-quiz", "cme295"], form: "pdf_deck",
    });
  });
  it("rejects a missing or empty value", () => {
    expect(parseRunArgs(["E1", "--pack"], known)).toEqual({ error: "--pack needs a comma-separated list of pack ids" });
    expect(parseRunArgs(["--pack", "--fresh", "E1"], known)).toEqual({ error: "--pack needs a comma-separated list of pack ids" });
    expect(parseRunArgs(["--pack", ",", "E1"], known)).toEqual({ error: "--pack needs a comma-separated list of pack ids" });
    expect(parseRunArgs(["E1", "--form"], known)).toEqual({ error: "--form needs one of: deck, web, topic_list, pdf_deck" });
  });
  it("rejects an unknown pack id or form", () => {
    expect(parseRunArgs(["--pack", "mc-quiz,nope", "E1"], known)).toEqual({ error: "unknown pack id(s): nope (known: mc-quiz, worked-midterm, cme295)" });
    expect(parseRunArgs(["--form", "scanned_pdf", "E1"], known)).toEqual({ error: "unknown form: scanned_pdf" });
  });
  it("rejects an unknown flag, and any --flag=value form, naming the known flags", () => {
    const flags = "(known: --fresh, --holdout, --owner, --pack, --form)";
    expect(parseRunArgs(["E1", "--x"], known)).toEqual({ error: `unknown flag: --x ${flags}` });
    expect(parseRunArgs(["--holdut", "E1"], known)).toEqual({ error: `unknown flag: --holdut ${flags}` });
    expect(parseRunArgs(["E1", "--pack=mc-quiz"], known)).toEqual({ error: `unknown flag: --pack=mc-quiz ${flags}` });
    expect(parseRunArgs(["E1", "--fresh=1"], known)).toEqual({ error: `unknown flag: --fresh=1 ${flags}` });
  });
  it("rejects a repeated --pack or --form", () => {
    expect(parseRunArgs(["--pack", "mc-quiz", "--pack", "cme295", "E3"], known)).toEqual({ error: "--pack given twice; give one comma-separated list of pack ids" });
    expect(parseRunArgs(["--form", "deck", "--form", "web", "E3"], known)).toEqual({ error: "--form given twice; give one form" });
  });
  it("still accepts --all, which npm run eval:all passes", () => {
    expect(parseRunArgs(["--all", "--fresh"], known)).toMatchObject({ all: true, fresh: true });
  });
});

describe("reading packs for a run", () => {
  /** A root with one good dev pack (mc-quiz), a holdout pack with no style.json and an owner pack whose pack.json is not JSON. */
  async function brokenRoot(): Promise<string> {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "packs-root-"));
    const good = path.join(tmp, "fixtures", "packs", "good-dev");
    await mkdir(good, { recursive: true });
    for (const file of ["pack.json", "style.json", "planted_facts.json", "topics.json"]) await copyFile(path.join(import.meta.dirname, "..", "fixtures", "packs", "mc-quiz", file), path.join(good, file));
    const holdout = path.join(tmp, "fixtures", "packs", "broken-holdout");
    await mkdir(holdout, { recursive: true });
    await writeFile(path.join(holdout, "pack.json"), JSON.stringify({ id: "broken-holdout", split: "holdout" }));
    const owner = path.join(tmp, "owner_inputs", "packs", "broken-owner");
    await mkdir(owner, { recursive: true });
    await writeFile(path.join(owner, "pack.json"), "{ not json");
    return tmp;
  }

  it("lists every pack id without loading the packs, so a broken pack does not stop the run", async () => {
    const tmp = await brokenRoot();
    try {
      expect(await knownPackIds(tmp)).toEqual(["broken-holdout", "mc-quiz", "broken-owner"]);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("loads only the packs a run selects, so a broken pack it does not select cannot crash it", async () => {
    const tmp = await brokenRoot();
    try {
      expect((await loadPacks(tmp, false, false)).map((p) => p.manifest.id)).toEqual(["mc-quiz"]);
      expect((await loadPacks(tmp, true, true, ["mc-quiz"])).map((p) => p.manifest.id)).toEqual(["mc-quiz"]);
      // A run that does select a broken pack still fails loudly.
      await expect(loadPacks(tmp, true, false)).rejects.toThrow();
      await expect(loadPacks(tmp, false, true, ["broken-owner"])).rejects.toThrow();
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
