import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { extractStyle } from "@/lib/pipeline";
import { StyleProfileSchema } from "@/lib/schemas";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";
import { makePdf } from "./helpers/make-pdf";

const pack = (...p: string[]) => path.join(import.meta.dirname, "..", "fixtures", "packs", "mc-quiz", ...p);
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const docx = async (name: string) => ({ name, mime: DOCX, bytes: new Uint8Array(await readFile(pack("samples", name))) });

/** The gold mc-quiz profile as a model reply: 20 one-point questions. */
async function draft(overrides: Record<string, unknown> = {}) {
  const gold = JSON.parse(await readFile(pack("style.json"), "utf8"));
  return { ...gold, source_samples: ["x"], ...overrides };
}

describe("extractStyle", () => {
  it("sends every sample by name in one call and records the real sample names", async () => {
    const llm = fakeLlm({ style_profile: await draft() });
    const samples = [await docx("quiz-3-cell-structure.docx"), await docx("quiz-4-membranes.docx")];
    const result = await extractStyle(samples, fakeDeps(llm));
    expect(result.error).toBeNull();
    const profile = StyleProfileSchema.parse(result.data);
    expect(profile.source_samples).toEqual(["quiz-3-cell-structure.docx", "quiz-4-membranes.docx"]);

    expect(llm.requests).toHaveLength(1);
    const request = llm.requests[0]!;
    expect(request.role).toBe("extract");
    expect(request.max_tokens).toBe(16000);
    expect(request.prompt_version).toBe("extract-style.v3");
    const text = llm.textOf(request);
    expect(text).toContain("Sample 1: quiz-3-cell-structure.docx");
    expect(text).toContain("Sample 2: quiz-4-membranes.docx");
    expect(text).toContain("1. Which organelle is the primary site of ATP production in eukaryotic cells?");
  });

  it("reads option labels printed with punctuation as bare labels", async () => {
    const base = await draft();
    const question_types = base.question_types.map((t: { options: { count: number; labels: string[] } | null }) =>
      t.options && t.options.labels[0] === "A" ? { ...t, options: { ...t.options, labels: t.options.labels.map((l: string) => `${l}.`) } } : t,
    );
    const llm = fakeLlm({ style_profile: { ...base, question_types } });
    const result = await extractStyle([await docx("quiz-3-cell-structure.docx")], fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(result.data!.question_types.find((t) => t.options?.labels.includes("B"))!.options!.labels).toEqual(["A", "B", "C", "D"]);
  });

  it("sets an estimated total to the sum of the section points", async () => {
    const llm = fakeLlm({ style_profile: await draft({ total_points: { value: 99, provenance: "estimated" } }) });
    const result = await extractStyle([await docx("quiz-3-cell-structure.docx")], fakeDeps(llm));
    expect(result.data?.total_points).toEqual({ value: 20, provenance: "estimated" });
  });

  it("keeps a stated total that differs from the section sum and records the disagreement", async () => {
    const llm = fakeLlm({ style_profile: await draft({ total_points: { value: 25, provenance: "stated" } }) });
    const result = await extractStyle([await docx("quiz-3-cell-structure.docx")], fakeDeps(llm));
    expect(result.data?.total_points).toEqual({ value: 25, provenance: "stated" });
    const notes = result.data!.disagreements.filter((d) => d.field === "total_points");
    expect(notes).toEqual([{ field: "total_points", values: ["25", "20"], resolution: "kept the stated total" }]);
  });

  it("sends a photographed sample as a picture", async () => {
    const png = new Uint8Array(await sharp({ create: { width: 20, height: 20, channels: 3, background: "#ffffff" } }).png().toBuffer());
    const llm = fakeLlm({ style_profile: await draft() });
    const result = await extractStyle([{ name: "page-1.png", mime: "image/png", bytes: png }], fakeDeps(llm));
    expect(result.error).toBeNull();
    const parts = llm.requests[0]!.user;
    expect(parts.some((p) => p.type === "image" && p.data_url.startsWith("data:image/png;base64,"))).toBe(true);
    expect(llm.textOf(llm.requests[0]!)).toContain("Sample 1: page-1.png");
  });

  it("returns an error naming a corrupt PDF sample", async () => {
    const result = await extractStyle([{ name: "midterm.pdf", mime: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) }], fakeDeps(fakeLlm({})));
    expect(result).toMatchObject({ status: 422 });
    expect(result.error).toMatch(/midterm\.pdf/);
  });

  it("refuses a sample with no readable text and names it", async () => {
    const empty = new Uint8Array(await readFile(path.join(import.meta.dirname, "..", "fixtures", "bad-sources", "empty.docx")));
    const llm = fakeLlm({});
    const result = await extractStyle([{ name: "empty.docx", mime: DOCX, bytes: empty }], fakeDeps(llm));
    expect(result).toMatchObject({ status: 422 });
    expect(result.error).toMatch(/empty\.docx/);
    expect(llm.requests).toHaveLength(0);
  });

  it("needs at least one sample", async () => {
    const result = await extractStyle([], fakeDeps(fakeLlm({})));
    expect(result).toMatchObject({ status: 400 });
  });

  it("fails with the schema's message when the profile is inconsistent", async () => {
    const gold = await draft();
    const llm = fakeLlm({ style_profile: { ...gold, sections: [{ ...gold.sections[0], questions: [{ type: "essay", points: 1, parts: null }] }] } });
    const result = await extractStyle([await docx("quiz-3-cell-structure.docx")], fakeDeps(llm));
    expect(result).toMatchObject({ status: 502 });
    expect(result.error).toMatch(/question_types does not describe it/);
  });
});

// ---- Study MVP, task 1: style v2 ----

/** A v2 model reply: one section of 20 one-point multiple-choice slots (mc-quiz's shape, written inline). */
function draftV2(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: 2,
    name: "Unit quiz",
    time_limit: { minutes: 25, provenance: "stated" },
    total_points: { value: 20, provenance: "estimated" },
    general_instructions: "",
    sections: [
      {
        id: "s1", basis: "format", title_template: "", instructions: "Circle one.",
        questions: Array.from({ length: 4 }, () => ({ type: "multiple_choice", points: 2.5, parts: null })).concat([
          { type: "short_answer", points: 10, parts: [{ label: "(a)", points: 4 }, { label: "(b)", points: 6 }] } as never,
        ]),
      },
    ],
    question_types: [
      { question_type: "multiple_choice", stem_words: { min: 6, max: 22 }, options: { count: 4, labels: ["A", "B", "C", "D"] }, sub_parts: null, answer_space: { kind: "mark_option", lines: 0 }, show_work: false },
      { question_type: "short_answer", stem_words: { min: 8, max: 30 }, options: null, sub_parts: { pattern: "(a), (b)", typical_count: 2 }, answer_space: { kind: "lines", lines: 4 }, show_work: false },
    ],
    difficulty_mix: { recall: 0.7, apply: 0.2, analyze: 0.1 },
    voice_notes: [],
    exemplars: [],
    layout: { paper_size: "letter", columns: 1, numbering: "continuous", number_format: "1.", points_placement: "section_header", part_points: "with_parts" },
    not_reproduced: [],
    disagreements: [],
    source_samples: ["x"],
    ...overrides,
  };
}

describe("extractStyle v2", () => {
  it("the request uses prompt version extract-style.v3", async () => {
    const llm = fakeLlm({ style_profile: draftV2() });
    const result = await extractStyle([await docx("quiz-3-cell-structure.docx")], fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(llm.requests).toHaveLength(1);
    expect(llm.requests[0]!.prompt_version).toBe("extract-style.v3");
    expect(result.data?.schema_version).toBe(2);
  });

  it("the v3 prompt tells the model the first sample is primary", async () => {
    const llm = fakeLlm({ style_profile: draftV2() });
    await extractStyle([await docx("quiz-3-cell-structure.docx")], fakeDeps(llm));
    expect(llm.requests[0]!.system).toContain("the first sample is primary: mirror its structure; use the others for voice, difficulty and exemplars");
  });

  it("an estimated total is set to the sum of slot points", async () => {
    const llm = fakeLlm({ style_profile: draftV2({ total_points: { value: 99, provenance: "estimated" } }) });
    const result = await extractStyle([await docx("quiz-3-cell-structure.docx")], fakeDeps(llm));
    expect(result.error).toBeNull();
    // 4 x 2.5 + 10
    expect(result.data?.total_points).toEqual({ value: 20, provenance: "estimated" });
  });

  it("keeps a stated total that differs from the slot sum and records the disagreement", async () => {
    const llm = fakeLlm({ style_profile: draftV2({ total_points: { value: 25, provenance: "stated" } }) });
    const result = await extractStyle([await docx("quiz-3-cell-structure.docx")], fakeDeps(llm));
    expect(result.data?.total_points).toEqual({ value: 25, provenance: "stated" });
    expect(result.data!.disagreements.filter((d) => d.field === "total_points")).toEqual([
      { field: "total_points", values: ["25", "20"], resolution: "kept the stated total" },
    ]);
  });

  it("fails with the schema's message when a slot's parts do not add up", async () => {
    const bad = draftV2();
    (bad.sections[0]!.questions[4] as { parts: unknown }).parts = [{ label: "(a)", points: 4 }, { label: "(b)", points: 4 }];
    const llm = fakeLlm({ style_profile: bad });
    const result = await extractStyle([await docx("quiz-3-cell-structure.docx")], fakeDeps(llm));
    expect(result).toMatchObject({ status: 502 });
    expect(result.error).toMatch(/parts must add up/);
  });

  it("a PDF sample is sent as a file part after its header", async () => {
    const bytes = await makePdf(["Question 1", "Question 2"]);
    const llm = fakeLlm({ style_profile: await draft() });
    const result = await extractStyle([{ name: "midterm.pdf", mime: "application/pdf", bytes }], fakeDeps(llm));
    expect(result.error).toBeNull();
    const parts = llm.requests[0]!.user;
    expect(parts).toHaveLength(2);
    expect(parts[0]).toEqual({ type: "text", text: "Sample 1: midterm.pdf" });
    expect(parts[1]).toMatchObject({ type: "file", filename: "midterm.pdf" });
    expect((parts[1] as { data_url: string }).data_url).toBe(`data:application/pdf;base64,${Buffer.from(bytes).toString("base64")}`);
  });

  it("a sample PDF over 40 pages is refused with status 413", async () => {
    const bytes = await makePdf(Array.from({ length: 41 }, (_, i) => `Page ${i + 1}`));
    const llm = fakeLlm({});
    const result = await extractStyle([{ name: "long-exam.pdf", mime: "application/pdf", bytes }], fakeDeps(llm));
    expect(result).toMatchObject({ status: 413 });
    expect(result.error).toBe("long-exam.pdf has 41 pages; past exams over 40 pages are not supported yet");
    expect(llm.requests).toHaveLength(0);
  });

  it("with a model that reads at most 20 PDF pages per request (Azure), samples that do not fit go in as text read page by page", async () => {
    const pdf = (n: number, tag: string) => makePdf(Array.from({ length: n }, (_, i) => `${tag} page ${i + 1}`));
    const pageReply = (r: { user: { type: string; filename?: string }[] }) => {
      const file = r.user.find((p) => p.type === "file");
      return { pages: Array.from({ length: 20 }, (_, i) => ({ page: i + 1, text: `${file?.filename} text ${i + 1}` })) };
    };
    // a.pdf (12 pages) fits as pages; b.pdf (12 more) would pass 20, so it is read to text first.
    const llm = Object.assign(
      fakeLlm({ style_profile: await draft(), pdf_pages: (r) => ({ pages: pageReply(r as never).pages.slice(0, 12) }) }),
      { pdfPagesPerRequest: 20 },
    );
    const files = [
      { name: "a.pdf", mime: "application/pdf", bytes: await pdf(12, "A") },
      { name: "b.pdf", mime: "application/pdf", bytes: await pdf(12, "B") },
    ];
    const result = await extractStyle(files, fakeDeps(llm));
    expect(result.error).toBeNull();
    expect(llm.requests.map((r) => r.schema_name)).toEqual(["pdf_pages", "style_profile"]);
    const style = llm.requests[1]!;
    expect(style.user.filter((p) => p.type === "file").map((p) => (p as { filename: string }).filename)).toEqual(["a.pdf"]);
    const text = llm.textOf(style);
    expect(text).toContain("Sample 2: b.pdf");
    expect(text).toContain("b.pdf text 12");
    expect(text.indexOf("Sample 1: a.pdf")).toBeLessThan(text.indexOf("Sample 2: b.pdf"));
    expect(result.data!.source_samples).toEqual(["a.pdf", "b.pdf"]);

    // One 25-page sample cannot go in as pages at all: it is read to text in two calls (20 + 5).
    const llm25 = Object.assign(
      fakeLlm({ style_profile: await draft(), pdf_pages: [pageReply({ user: [{ type: "file", filename: "final.pdf" }] }), { pages: Array.from({ length: 5 }, (_, i) => ({ page: i + 1, text: `tail ${i + 1}` })) }] }),
      { pdfPagesPerRequest: 20 },
    );
    const long = await extractStyle([{ name: "final.pdf", mime: "application/pdf", bytes: await pdf(25, "F") }], fakeDeps(llm25));
    expect(long.error).toBeNull();
    const last = llm25.requests.at(-1)!;
    expect(last.schema_name).toBe("style_profile");
    expect(last.user.some((p) => p.type === "file")).toBe(false);
    expect(llm25.textOf(last)).toContain("tail 5");

    // Within the limit nothing changes: one call, the PDF as pages.
    const llm20 = Object.assign(fakeLlm({ style_profile: await draft() }), { pdfPagesPerRequest: 20 });
    const ok20 = await extractStyle([{ name: "a.pdf", mime: "application/pdf", bytes: await pdf(20, "A") }], fakeDeps(llm20));
    expect(ok20.error).toBeNull();
    expect(llm20.requests.map((r) => r.schema_name)).toEqual(["style_profile"]);
  });
});
