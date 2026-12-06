import { describe, expect, it } from "vitest";
import {
  FLAG_MS,
  consistencyMeasure,
  examPlainText,
  withoutExemplars,
  generateGradeTimeMeasures,
  judgePreference,
  preferenceMeasure,
  regenerationMeasure,
  reviewFlagMeasure,
  spendMeasure,
} from "@/evals/defs/reported";
import { StyleProfileSchema } from "@/lib/schemas";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";
import { mcExam } from "./helpers/sample-exam";
import { FAKE_STYLE } from "./helpers/study-course";

describe("reported measures are never failing and carry their counts", () => {
  it("R1 reports mean, slowest and the count over five minutes, and flags a slow test", () => {
    expect(FLAG_MS).toBe(5 * 60 * 1000);
    const [generate, grade] = generateGradeTimeMeasures(
      [
        { ms: 60_000, questions: 40 },
        { ms: 400_000, questions: 40 },
      ],
      [{ ms: 10_000, questions: 20 }],
    );
    expect(generate!.pass).toBe(true);
    expect(generate!.value).toContain("mean 3.8 min");
    expect(grade!.value).toContain("mean 0.2 min");
    expect(generate!.value).toContain("1/2 over 5 min");
    expect(generate!.value).toContain("FLAG");
    expect(generate!.value).toContain("slowest 6.7 min");
    expect(grade!.value).toContain("0/1 over 5 min");
    expect(grade!.value).not.toContain("FLAG");
    expect(grade!.value).toContain("papers graded concurrently");
    expect(generate!.value).not.toContain("cached");
  });

  it("R1 says when calls were served from the cache", () => {
    const [generate, grade] = generateGradeTimeMeasures([{ ms: 1000, questions: 40 }], [{ ms: 1000, questions: 40 }], {
      generate: { calls: 10, cached: 4 },
      grade: { calls: 5, cached: 0 },
    });
    expect(generate!.value).toContain("4 of 10 calls cached — time and spend understated");
    expect(grade!.value).not.toContain("cached");
  });

  it("R1 with nothing measured says so instead of dividing by zero", () => {
    const [generate] = generateGradeTimeMeasures([], []);
    expect(generate!.value).toBe("not measured (0 tests)");
  });

  it("R2 adds the mean generation spend and the per-paper share of the grading run", () => {
    const m = spendMeasure(
      [
        { usd: 0.2, calls: 5, cached: 0 },
        { usd: 0.4, calls: 5, cached: 0 },
      ],
      { usd: 0.2, calls: 4, cached: 0, papers: 2 },
    );
    expect(m.pass).toBe(true);
    expect(m.value).toBe("$0.40 per cycle ($0.30 to generate over 2 tests + $0.10 to grade, the grading run's $0.20 split evenly over 2 papers)");
  });

  it("R2 names the cached share of calls", () => {
    const m = spendMeasure([{ usd: 0, calls: 6, cached: 6 }], { usd: 0, calls: 4, cached: 1, papers: 1 });
    expect(m.value).toContain("7 of 10 calls cached — time and spend understated");
  });

  it("R2 with no tests or no papers is not measured, never $0.00", () => {
    const run = { usd: 0, calls: 0, cached: 0 };
    expect(spendMeasure([], { ...run, papers: 3 }).value).toBe("not measured (0 tests / 0 papers)");
    expect(spendMeasure([run], { ...run, papers: 0 }).value).toBe("not measured (0 tests / 0 papers)");
  });

  it("R3 is regenerated questions over all questions", () => {
    const m = regenerationMeasure([
      { regenerated: 3, questions: 40 },
      { regenerated: 1, questions: 40 },
    ]);
    expect(m.value).toBe("5.0% (4/80)");
    expect(m.pass).toBe(true);
  });

  it("R3 with no questions is n/a, not a share", () => {
    expect(regenerationMeasure([]).value).toBe("n/a (0/0)");
  });

  it("R4 is flagged readings over all readings", () => {
    expect(reviewFlagMeasure(7, 40).value).toBe("17.5% (7/40)");
    expect(reviewFlagMeasure(0, 0).value).toBe("n/a (0/0)");
    expect(reviewFlagMeasure(0, 0).pass).toBe(true);
  });

  it("R5 counts full-pipeline verdicts over all verdicts and names the target", () => {
    const m = preferenceMeasure(["full", "full", "ablation", "full"]);
    expect(m.value).toBe("75.0% (3/4)");
    expect(m.bar).toContain("well above half");
    expect(m.pass).toBe(true);
  });
});

describe("R5 helpers", () => {
  it("consistency counts pairs whose two orders pick the same version", () => {
    const m = consistencyMeasure([["full", "full"], ["full", "ablation"], ["ablation", "ablation"]]);
    expect(m.value).toBe("66.7% (2/3)");
    expect(m.pass).toBe(true);
    expect(consistencyMeasure([]).value).toBe("n/a (0/0)");
  });

  it("the ablation style has no exemplars and the original keeps its own", () => {
    const style = StyleProfileSchema.parse(FAKE_STYLE);
    const copy = withoutExemplars(style);
    expect(copy.exemplars).toEqual([]);
    expect(style.exemplars.length).toBeGreaterThan(0);
    expect(copy.sections).toEqual(style.sections);
  });

  it("examPlainText prints section titles, instructions, numbered questions with points, and options", () => {
    const text = examPlainText(mcExam(2));
    expect(text).toContain("## Part A\nChoose the ONE best answer for each question.");
    expect(text).toContain("1. (1) Question 1:");
    expect(text).toContain("2. (1) Question 2:");
    expect(text).toMatch(/\n {3}A\. \w+/);
    expect(text.indexOf("1. (1)")).toBeLessThan(text.indexOf("2. (1)"));
  });
});

describe("judgePreference", () => {
  const reply = (pick: "first" | "second") => (req: { user: { type: string; text?: string }[] }) => {
    void req;
    return { preferred: pick === "first" ? "A" : "B", reason: "r" };
  };

  it("asks twice with the order swapped, so a judge that always says A prefers neither", async () => {
    const llm = fakeLlm({ preference_verdict: reply("first") });
    const verdicts = await judgePreference("FULL TEXT", "ABLATION TEXT", fakeDeps(llm));
    expect(verdicts).toHaveLength(2);
    expect(new Set(verdicts).size).toBe(2);
    const texts = llm.requests.map((r) => llm.textOf(r));
    expect(texts[0]!.indexOf("FULL TEXT")).toBeLessThan(texts[0]!.indexOf("ABLATION TEXT"));
    expect(texts[1]!.indexOf("ABLATION TEXT")).toBeLessThan(texts[1]!.indexOf("FULL TEXT"));
    expect(llm.requests.every((r) => r.role === "judge" && r.prompt_version === "judge-preference.v2")).toBe(true);
  });

  it("a judge that follows the content prefers it in both orders", async () => {
    const llm = fakeLlm({
      preference_verdict: (req) => ({ preferred: llm.textOf(req).indexOf("FULL TEXT") < llm.textOf(req).indexOf("ABLATION TEXT") ? "A" : "B", reason: "r" }),
    });
    expect(await judgePreference("FULL TEXT", "ABLATION TEXT", fakeDeps(llm))).toEqual(["full", "full"]);
  });
});
