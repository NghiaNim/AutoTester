import { describe, expect, it } from "vitest";
import { groundingVerdicts, judgeCheck, sampleProblems, topicCoverage, versionOverlap, type GroundingEntry } from "@/evals/lib/grounding";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";

/** Pseudo-words, so two questions share no content words unless a test makes them. */
const SYLLABLES = ["ka", "lo", "mi", "ne", "su", "ta", "vo", "ri", "pe", "zu", "ba", "do"];
const word = (n: number) => [0, 1, 2].map((i) => SYLLABLES[Math.floor(n / SYLLABLES.length ** i) % SYLLABLES.length]).join("") + "x";
const phrase = (n: number) => [0, 1, 2, 3].map((i) => word(n + i)).join(" ");

type Q = GroundingEntry["exam"]["questions"][number];

function question(number: number, text: string, chunks: string[] = ["c1"], topic = "t1"): Q {
  return {
    number,
    section_id: "s1",
    type: "multiple_choice",
    prompt_md: text,
    options: [
      { label: "A", text_md: `alpha ${text.length}` },
      { label: "B", text_md: "beta" },
    ],
    matching: null,
    parts: null,
    points: 1,
    answer_space: { kind: "none" },
    topic_id: topic,
    source_chunk_ids: chunks,
  } as unknown as Q;
}

function entry(
  packId: string,
  generation: number,
  questions: Q[],
  extra: { topics?: { id: string; name: string }[]; chunks?: { id: string; text: string }[]; exemplars?: string[]; form?: string } = {},
): GroundingEntry {
  return {
    pack: {
      manifest: { id: packId, sample_subject: "Sample subject", materials: { subject: "Materials subject" } },
      topics: extra.topics ?? [{ id: "t1", name: "One" }],
    },
    form: extra.form ?? "deck",
    generation,
    style: { exemplars: (extra.exemplars ?? []).map((text) => ({ question_type: "multiple_choice", text, never_copy: true })) },
    materials: {
      chunks: (extra.chunks ?? [{ id: "c1", text: `chunk text of ${packId}` }]).map((c) => ({ ...c, source: { kind: "text" } })),
    },
    exam: { questions },
    key: {
      schema_version: 1,
      exam_id: "e",
      entries: questions.map((q) => ({ number: q.number, answer: { kind: "option", label: "A" }, reference_solution_md: "Because.", rubric: null, common_mistakes: [] })),
    },
  } as unknown as GroundingEntry;
}

describe("versionOverlap", () => {
  it("version overlap counts 3 of 20 near-duplicates as 15% and passes", () => {
    const v1 = Array.from({ length: 20 }, (_, i) => question(i + 1, phrase(100 + 10 * i)));
    const v2 = Array.from({ length: 20 }, (_, i) => question(i + 1, i < 3 ? phrase(100 + 10 * i) : phrase(500 + 10 * i)));
    const [row, ...rest] = versionOverlap([entry("p", 1, v1), entry("p", 2, v2)]);
    expect(rest).toHaveLength(0);
    expect(row).toMatchObject({ pack: "p", form: "deck", count: "3/20" });
    expect(row!.share).toBeCloseTo(0.15);
    expect(row!.share <= 0.15 + 1e-9).toBe(true);
  });

  it("a v2 question identical to a v1 question counts", () => {
    const same = question(1, phrase(10));
    const [row] = versionOverlap([entry("p", 1, [same]), entry("p", 2, [{ ...same }])]);
    expect(row).toMatchObject({ count: "1/1", share: 1 });
  });
});

describe("topicCoverage", () => {
  const topics = [{ id: "t1", name: "One" }, { id: "t2", name: "Two" }, { id: "t3", name: "Three" }];

  it("coverage is not measured when the test has fewer questions than topics", async () => {
    const llm = fakeLlm({ topic_classification: { topic_id: "t1", subject: "materials" } });
    const rows = await topicCoverage([entry("p", 1, [question(1, phrase(1)), question(2, phrase(9))], { topics })], fakeDeps(llm));
    expect(rows).toEqual([]);
    expect(llm.requests).toHaveLength(0);
  });

  it("counts the topics that have at least one question", async () => {
    const ids = ["t1", "t1", "none"];
    let i = 0;
    const llm = fakeLlm({ topic_classification: () => ({ topic_id: ids[i++], subject: "materials" }) });
    const qs = [question(1, phrase(1)), question(2, phrase(9)), question(3, phrase(17))];
    const rows = await topicCoverage([entry("p", 1, qs, { topics })], fakeDeps(llm));
    expect(rows).toEqual([{ pack: "p", form: "deck", generation: 1, covered: 1, total: 3 }]);
  });
});

describe("groundingVerdicts", () => {
  it("an unsupported grounding verdict fails (a)", async () => {
    const llm = fakeLlm({ grounding_verdict: { supported: false, reason: "The chunk never mentions it." } });
    const rows = await groundingVerdicts([entry("p", 1, [question(1, phrase(1))])], fakeDeps(llm));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ number: 1, supported: false, reason: "The chunk never mentions it." });
  });

  it("the judge sees only the cited chunks", async () => {
    const llm = fakeLlm({ grounding_verdict: { supported: true, reason: "ok" } });
    const e = entry("p", 1, [question(1, phrase(1), ["c1"])], {
      chunks: [{ id: "c1", text: "Cited chunk about Kruskal." }, { id: "c2", text: "Uncited chunk about Dijkstra." }],
    });
    await groundingVerdicts([e], fakeDeps(llm));
    const seen = llm.textOf(llm.requests[0]!);
    expect(seen).toContain("Cited chunk about Kruskal.");
    expect(seen).not.toContain("Uncited chunk about Dijkstra.");
    expect(seen).toContain(phrase(1));
    expect(llm.requests[0]!.role).toBe("judge");
  });
});

describe("sampleProblems", () => {
  it("a sample-subject question fails (c)", async () => {
    const subjects = ["materials", "samples"];
    let i = 0;
    const llm = fakeLlm({ topic_classification: () => ({ topic_id: "t1", subject: subjects[i++] }) });
    const rows = await sampleProblems([entry("p", 1, [question(1, phrase(1)), question(2, phrase(9))])], fakeDeps(llm));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ number: 2 });
    expect(rows[0]!.reason).toMatch(/sample/);
  });

  it("a near-duplicate of a style exemplar fails (c)", async () => {
    const llm = fakeLlm({ topic_classification: { topic_id: "t1", subject: "materials" } });
    const q = question(1, phrase(1));
    const rows = await sampleProblems([entry("p", 1, [q], { exemplars: [`${q.prompt_md}\nA. alpha ${q.prompt_md.length}\nB. beta`] })], fakeDeps(llm));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reason).toMatch(/exemplar/);
  });
});

describe("judgeCheck", () => {
  it("passes when own chunks are supported and foreign chunks are not", async () => {
    const llm = fakeLlm({ grounding_verdict: (request) => ({ supported: llm.textOf(request).includes("chunk text of a"), reason: "r" }) });
    const entries = [entry("a", 1, [question(1, phrase(1))]), entry("b", 1, [question(1, phrase(40))])];
    const check = await judgeCheck(entries, fakeDeps(llm));
    expect(check).toMatchObject({ own: { supported: 1, total: 2 }, foreign: { unsupported: 1, total: 2 } });
  });
});
