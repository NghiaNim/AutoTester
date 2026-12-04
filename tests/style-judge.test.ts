import { describe, expect, it } from "vitest";
import { e04 } from "@/evals/defs/e04-style";
import { EVALS } from "@/evals/defs/index";
import { examText, judgeStyleRun, styleMeasures, type StyleRun, type StyleScores } from "@/evals/lib/style-judge";
import type { Pack } from "@/evals/lib/packs";
import { ok } from "@/lib/utils/result";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";

const flat = (n: number): StyleScores => ({ wording: n, stem_length: n, difficulty: n, construction: n, formatting: n, same_author: n });
const many = (s: StyleScores, n: number) => Array.from({ length: n }, () => s);
const run = (over: Partial<StyleRun> = {}): StyleRun => ({ ceiling: many(flat(4.5 as number), 6), floor: many(flat(2), 6), generated: many(flat(4.5), 40), ...over });
const two = { packs: 2 };

describe("styleMeasures", () => {
  it("the judge check fails when ceiling - floor is 1.4", () => {
    const r = styleMeasures(run({ ceiling: many(flat(3.4), 6), floor: many(flat(2), 6) }), two);
    expect(r.checkPassed).toBe(false);
    expect(r.measures).toHaveLength(1);
    expect(r.measures[0]!.pass).toBe(false);
    expect(r.failures.join("\n")).toContain("failed its own check");
  });

  it("the judge check passes at exactly 1.5 and scores the generated tests", () => {
    const r = styleMeasures(run({ ceiling: many(flat(3.5), 6), floor: many(flat(2), 6), generated: many(flat(3.5), 40) }), two);
    expect(r.checkPassed).toBe(true);
    expect(r.measures.every((m) => m.pass)).toBe(true);
  });

  it("a dimension 1.1 below its ceiling fails", () => {
    const generated = many({ ...flat(4.5), formatting: 3 } as StyleScores, 20).concat(many({ ...flat(4.5), formatting: 3 } as StyleScores, 20));
    // ceiling formatting 4.5; generated formatting 3.4 on average
    const g = [...many({ ...flat(5), formatting: 3 } as StyleScores, 28), ...many({ ...flat(5), formatting: 4 } as StyleScores, 12)];
    expect(generated.length).toBe(40);
    const r = styleMeasures(run({ ceiling: many(flat(4.5), 6), generated: g }), two);
    const dim = r.measures.find((m) => m.name.startsWith("no dimension"))!;
    expect(dim.pass).toBe(false);
    expect(dim.value).toContain("formatting");
    expect(r.failures.join("\n")).toContain("formatting");
  });

  it("a dimension exactly 1.0 below its ceiling passes", () => {
    const g = many({ ...flat(4.5), formatting: 3.5 as number } as StyleScores, 40);
    const r = styleMeasures(run({ generated: g }), two);
    expect(r.measures.find((m) => m.name.startsWith("no dimension"))!.pass).toBe(true);
  });

  it("fewer than 40 comparisons fails the count measure", () => {
    const r = styleMeasures(run({ generated: many(flat(4.5), 39) }), two);
    const count = r.measures.find((m) => m.name.startsWith("generated comparisons"))!;
    expect(count.pass).toBe(false);
    expect(count.value).toBe("39");
    expect(r.measures.filter((m) => !m.pass)).toHaveLength(1);
  });

  it("a generated mean more than 0.5 from the ceiling fails", () => {
    const r = styleMeasures(run({ generated: many(flat(3.9), 40) }), two);
    expect(r.measures.find((m) => m.name.startsWith("generated mean"))!.pass).toBe(false);
  });

  it("a single pack has no floor, so the judge check fails and says why", () => {
    const r = styleMeasures(run({ floor: [] }), { packs: 1 });
    expect(r.checkPassed).toBe(false);
    expect(r.measures[0]!.pass).toBe(false);
    expect(r.failures.join("\n")).toContain("floor needs a second pack");
  });
});

describe("examText", () => {
  it("prints stems, options, matching lists and parts in order, with no title", () => {
    const text = examText({
      questions: [
        { number: 2, prompt_md: "Second?", options: null, matching: null, parts: [{ label: "a", prompt_md: "Part a", points: 1 }, { label: "b", prompt_md: "Part b", points: 1 }] },
        { number: 1, prompt_md: "First?", options: [{ label: "A", text_md: "yes" }, { label: "B", text_md: "no" }], matching: null, parts: null },
      ],
    } as never);
    expect(text).toBe("1. First?\nA. yes\nB. no\n\n2. Second?\na. Part a\nb. Part b");
  });
});

function pack(id: string, subject: string, file: string): Pack {
  return {
    dir: `/nowhere/${id}`,
    manifest: {
      id,
      sample_subject: subject,
      materials: { subject: `${subject} materials` },
      samples: [
        { file: `${file}-1.docx`, held_back: false },
        { file: `${file}-2.docx`, held_back: false },
        { file: `${file}-3.docx`, held_back: true },
      ],
    },
  } as unknown as Pack;
}

describe("judgeStyleRun", () => {
  const packs = [pack("zz-secret-pack", "Quantum zoology", "unique-file-name"), pack("aa-other-pack", "Medieval pottery", "another-file-name")];
  const entry = {
    pack: packs[0]!,
    exam: { title: "Quantum zoology final", questions: [{ number: 1, prompt_md: "A stem?", options: null, matching: null, parts: null }] },
  };
  const readSample = async (_p: Pack, s: { file: string }) => ok(`body of sample number ${s.file.match(/-(\d)\./)![1]}`);

  it("the judge request contains no pack id, file name or subject", async () => {
    // Calls in order: ceiling and floor of each pack (high, low, high, low), then every generated comparison.
    const llm = fakeLlm({ style_scores: [flat(5), flat(1), flat(5), flat(1), flat(5)] });
    const result = await judgeStyleRun(packs, [entry as never], fakeDeps(llm), readSample as never);
    expect(llm.requests.length).toBeGreaterThan(0);
    for (const request of llm.requests) {
      const text = llm.textOf(request);
      for (const secret of ["zz-secret-pack", "aa-other-pack", "unique-file-name", "another-file-name", "Quantum zoology", "Medieval pottery", ".docx"]) {
        expect(text).not.toContain(secret);
      }
      expect(text).toContain("Test A");
      expect(text).toContain("Test C");
    }
    // 2 ceilings + 2 floors, then the one entry twice with the anchors swapped.
    expect(llm.requests).toHaveLength(6);
    expect(result.run.generated).toHaveLength(2);
    const [fwd, rev] = llm.requests.slice(4).map((r) => llm.textOf(r));
    expect(fwd).not.toBe(rev);
  });

  it("a single pack never passes the judge check and makes no generated calls", async () => {
    const llm = fakeLlm({ style_scores: flat(4) });
    const result = await judgeStyleRun([packs[0]!], [entry as never], fakeDeps(llm), readSample as never);
    expect(llm.requests).toHaveLength(1);
    expect(result.measures.every((m) => !m.pass)).toBe(true);
    expect(result.failures.join("\n")).toContain("floor needs a second pack");
  });

  it("a failed judge check skips the generated comparisons", async () => {
    const llm = fakeLlm({ style_scores: flat(3) });
    const result = await judgeStyleRun(packs, [entry as never], fakeDeps(llm), readSample as never);
    expect(llm.requests).toHaveLength(4);
    expect(result.run.generated).toHaveLength(0);
  });
});

describe("E4 registration", () => {
  it("is registered once with the build spec's bar", () => {
    expect(EVALS.filter((e) => e.id === "E4")).toEqual([e04]);
    expect(e04.bar).toContain("ceiling minus floor is at least 1.5");
  });
});
