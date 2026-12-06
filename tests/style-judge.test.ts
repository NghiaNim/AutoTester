import { describe, expect, it } from "vitest";
import { e04 } from "@/evals/defs/e04-style";
import { EVALS } from "@/evals/defs/index";
import { renderExam } from "@/lib/pipeline";
import { withChrome } from "@/lib/render/chrome";
import { need } from "@/evals/lib/types";
import { LETTER_LAYOUT, mcExam } from "./helpers/sample-exam";
import { examText, judgeStyleRun, styleMeasures, type StyleRun, type StyleScores } from "@/evals/lib/style-judge";
import { loadPacks, type Pack } from "@/evals/lib/packs";
import path from "node:path";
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

describe("examText notices", () => {
  it(
    "a general-knowledge exam's judge text does not contain the app's notice",
    async () => {
      const { exam } = (await renderExam(mcExam(3, { general_knowledge: true }), LETTER_LAYOUT)).data!;
      expect(exam.general_knowledge).toBe(true);
      const text = need(await withChrome((b) => examText(exam, LETTER_LAYOUT, b)), "print");
      expect(text).not.toContain("General knowledge");
      expect(text).not.toContain("not your materials");
      expect(text).toContain("Page 1 of");
    },
    60_000,
  );
});

describe("examText", () => {
  it(
    "prints the title, instructions, section headers and point marks around the stems, in printed order, without the exam id",
    async () => {
      const base = mcExam(4, { title: "Printed Title Here", general_instructions: "Read every instruction carefully.", sections: [{ id: "s1", title: "Section One Header", instructions: "" }] } as never);
      const { exam } = (await renderExam(base, LETTER_LAYOUT)).data!;
      const text = need(await withChrome((b) => examText(exam, LETTER_LAYOUT, b)), "print");
      const at = (needle: string) => {
        const i = text.indexOf(needle);
        expect(i, needle).toBeGreaterThanOrEqual(0);
        return i;
      };
      const order = [at("Printed Title Here"), at("Read every instruction carefully."), at("Section One Header"), at(exam.questions[0]!.prompt_md.slice(0, 20)), at(exam.questions[3]!.prompt_md.slice(0, 20))];
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(text).toMatch(/point/i);
      expect(text).not.toContain(exam.id);
    },
    60_000,
  );
});

describe("judgeStyleRun", () => {
  async function setup() {
    const packs = await loadPacks(process.cwd(), false);
    expect(packs.length).toBeGreaterThan(1);
    const index = new Map(packs.map((p, i) => [p.manifest.id, i]));
    // Stub bodies carry no metadata: "P<pack number> S<sample number>".
    const readSample = async (p: Pack, s: Pack["manifest"]["samples"][number]) => ok(`body P${index.get(p.manifest.id)} S${p.manifest.samples.indexOf(s)}`);
    const print = async () => "printed generated test";
    const entry = { pack: packs[0]!, style: { layout: LETTER_LAYOUT }, exam: { title: "x", questions: [] } } as never;
    // Same pack as the anchors scores high; another pack's test or the generated test scores by its own rule.
    const reply = (request: { user: { type: string; text?: string }[] }) => {
      const t = request.user.map((u) => u.text ?? "").join("");
      const a = /<test label="A">\nbody P(\d+)/.exec(t)?.[1];
      const b = /<test label="B">\nbody P(\d+)/.exec(t)?.[1];
      return a === undefined || a === b ? flat(5) : flat(1);
    };
    return { packs, readSample, print, entry, reply };
  }

  it("the judge request contains no pack id, file name or subject", async () => {
    const { packs, readSample, print, entry, reply } = await setup();
    const llm = fakeLlm({ style_scores: reply as never });
    await judgeStyleRun(packs, [entry], fakeDeps(llm), readSample as never, print);
    const forbidden = packs.flatMap((p) => [p.manifest.id, p.manifest.sample_subject, p.manifest.materials.subject, ...p.manifest.samples.flatMap((s) => [s.file, path.basename(s.file)])]);
    expect(forbidden.length).toBeGreaterThan(20);
    expect(llm.requests.length).toBeGreaterThan(0);
    for (const request of llm.requests) {
      const text = llm.textOf(request);
      for (const secret of forbidden) expect(text, secret).not.toContain(secret);
      expect(text).toContain('<test label="A">');
      expect(text).toContain('<test label="C">');
    }
  });

  it("every band is scored in both anchor orders and the measures say how many comparisons each rests on", async () => {
    const { packs, readSample, print, entry, reply } = await setup();
    const llm = fakeLlm({ style_scores: reply as never });
    const result = await judgeStyleRun(packs, [entry], fakeDeps(llm), readSample as never, print);
    const n = packs.length;
    expect(result.run.ceiling).toHaveLength(2 * n);
    expect(result.run.floor).toHaveLength(2 * n);
    expect(result.run.generated).toHaveLength(2);
    expect(llm.requests).toHaveLength(4 * n + 2);
    const last = llm.requests.slice(-2).map((r) => llm.textOf(r));
    expect(last[0]).not.toBe(last[1]);
    expect(result.measures[0]!.name).toContain(`${2 * n} comparisons, both anchor orders`);
  });

  it("a single pack never passes the judge check and makes no generated calls", async () => {
    const { packs, readSample, print, entry, reply } = await setup();
    const llm = fakeLlm({ style_scores: reply as never });
    const result = await judgeStyleRun([packs[0]!], [entry], fakeDeps(llm), readSample as never, print);
    expect(llm.requests).toHaveLength(2);
    expect(result.measures.every((m) => !m.pass)).toBe(true);
    expect(result.failures.join("\n")).toContain("floor needs a second pack");
  });

  it("a failed judge check skips the generated comparisons", async () => {
    const { packs, readSample, print, entry } = await setup();
    const llm = fakeLlm({ style_scores: flat(3) });
    const result = await judgeStyleRun(packs, [entry], fakeDeps(llm), readSample as never, print);
    expect(llm.requests).toHaveLength(4 * packs.length);
    expect(result.run.generated).toHaveLength(0);
  });
});

describe("E4 registration", () => {
  it("is registered once with the build spec's bar", () => {
    expect(EVALS.filter((e) => e.id === "E4")).toEqual([e04]);
    expect(e04.bar).toContain("ceiling minus floor is at least 1.5");
  });
});
