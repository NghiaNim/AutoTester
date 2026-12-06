import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { renderFilledPages, simulateResponses } from "@/evals/lib/simulate-submission";
import { loadPrompt } from "@/lib/prompts/load";
import { readSubmission, renderExam } from "@/lib/pipeline";
import { normalizeOption, pageReport } from "@/lib/pipeline/read-submission";
import { chromePath } from "@/lib/render/chrome";
import { decodeQr, qrPayload, qrSvg } from "@/lib/render/qr";
import { ReadingSetSchema, RenderedExamSchema } from "@/lib/schemas";
import type { AnswerKey, RenderedExam } from "@/lib/schemas";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";
import { LETTER_LAYOUT, mcExam } from "./helpers/sample-exam";

/** A 6-question exam on 3 pages, two questions per page; question 6 is short answer. */
function renderedExam(): RenderedExam {
  const base = mcExam(5);
  const exam = {
    ...base,
    total_points: 8,
    questions: [
      ...base.questions,
      { number: 6, section_id: "s1", type: "short_answer", prompt_md: "Explain what the mitochondrion does.", options: null, matching: null, parts: null, points: 3, answer_space: { kind: "lines", lines: 4 }, topic_id: "t1", source_chunk_ids: ["c1"] },
    ],
  };
  const box = { part: null, x: 72, y: 100, width: 400, height: 80 };
  return RenderedExamSchema.parse({
    ...exam,
    layout_manifest: {
      paper_size: "letter",
      unit: "pt",
      page_count: 3,
      pages: [1, 2, 3].map((page) => ({
        page,
        qr_payload: qrPayload(exam.id, page, 3),
        questions: [2 * page - 1, 2 * page].map((number) => ({ number, answer_boxes: [box] })),
      })),
    },
  });
}

const keyFor = (exam: RenderedExam): AnswerKey => ({
  schema_version: 1,
  exam_id: exam.id,
  entries: exam.questions.map((q) => ({
    number: q.number,
    answer: q.options ? { kind: "option", label: "B" } : { kind: "open" },
    reference_solution_md: "It releases energy as ATP. It does so by respiration.",
    rubric: q.options ? null : { kind: "steps", steps: [{ description: "ATP", points: 3, part: null }] },
    common_mistakes: [],
  })),
});

/** A white Letter page at 150 dpi carrying the QR code for `payload` near its bottom-right corner. */
async function pageWithQr(payload: string): Promise<Uint8Array> {
  const qr = await sharp(Buffer.from(await qrSvg(payload)), { density: 300 }).resize(150).png().toBuffer();
  const page = await sharp({ create: { width: 1275, height: 1650, channels: 3, background: "#ffffff" } })
    .composite([{ input: qr, left: 1050, top: 1450 }])
    .png()
    .toBuffer();
  return new Uint8Array(page);
}

const pngFile = (name: string, bytes: Uint8Array) => ({ name, mime: "image/png", bytes });

describe("pageReport", () => {
  it("places pages by their code and reports missing, duplicate and foreign uploads", () => {
    const exam = renderedExam();
    const page = (n: number) => ({ exam_id: exam.id, page: n, page_count: 3 });
    const { report, pageForUpload } = pageReport([page(2), page(1), page(1), { exam_id: "ex-other", page: 3, page_count: 3 }, null], exam);
    expect(report).toEqual({
      expected_pages: 3,
      missing: [3],
      duplicate: [1],
      foreign: [
        { upload_index: 3, reason: "belongs to another exam" },
        { upload_index: 4, reason: "no readable page code" },
      ],
    });
    expect(pageForUpload).toEqual([2, 1, null, null, null]);
  });
});

describe("normalizeOption", () => {
  it("returns a label only when the mark names exactly one option on the paper", () => {
    const labels = ["A", "B", "C", "D"];
    expect(normalizeOption("b.", labels)).toBe("B");
    expect(normalizeOption("(C)", labels)).toBe("C");
    expect(normalizeOption(" d ", labels)).toBe("D");
    expect(normalizeOption("E", labels)).toBeNull();
    expect(normalizeOption("B and C", labels)).toBeNull();
    expect(normalizeOption(null, labels)).toBeNull();
  });
});

describe("readSubmission", () => {
  it("reads identified pages, refuses an option that is not on the paper, and marks a missing page unreadable", async () => {
    const exam = renderedExam();
    const llm = fakeLlm({
      page_reading: (request) => {
        const numbers = [...llm.textOf(request).matchAll(/^number (\d+)/gm)].map((m) => Number(m[1]));
        return {
          questions: [
            ...numbers.map((number) =>
              number === 1
                ? { number, state: "answered", selected_option: "E", transcription: null, confidence: 0.9 }
                : number === 2
                  ? { number, state: "blank", selected_option: null, transcription: null, confidence: 0.95 }
                  : { number, state: "answered", selected_option: "b.", transcription: null, confidence: 0.9 },
            ),
            { number: 6, state: "answered", selected_option: null, transcription: "INVENTED", confidence: 0.9 },
          ],
        };
      },
    });
    // Page 2 comes first; page 3 was never uploaded.
    const pages = [pngFile("p2.png", await pageWithQr(qrPayload(exam.id, 2, 3))), pngFile("p1.png", await pageWithQr(qrPayload(exam.id, 1, 3)))];
    const result = await readSubmission(exam, pages, fakeDeps(llm), LETTER_LAYOUT);
    expect(result.error).toBeNull();
    const set = ReadingSetSchema.parse(result.data);

    expect(set.page_report).toEqual({ expected_pages: 3, missing: [3], duplicate: [], foreign: [] });
    const [r1, r2, r3, r4, r5, r6] = set.readings;
    expect(r1).toMatchObject({ number: 1, state: "unreadable", selected_option: null, transcription: null, page: 1 });
    expect(r1!.confidence).toBeLessThanOrEqual(0.3);
    expect(r2).toMatchObject({ state: "blank", selected_option: null, page: 1 });
    expect(r3).toMatchObject({ state: "answered", selected_option: "B", page: 2 });
    expect(r4).toMatchObject({ state: "answered", selected_option: "B", page: 2 });
    // Questions 5 and 6 are on the missing page 3; the reader's claim about question 6 from another page is ignored.
    for (const r of [r5!, r6!]) expect(r).toMatchObject({ state: "unreadable", confidence: 0, page: null, transcription: null, selected_option: null });

    expect(llm.requests).toHaveLength(2);
    expect(llm.requests.every((r) => r.role === "read" && r.user.some((p) => p.type === "image"))).toBe(true);
  });

  it("refuses undecodable HEIC (422) and PDF (415) uploads, naming the file", async () => {
    const exam = renderedExam();
    const heic = await readSubmission(exam, [{ name: "IMG_0001.HEIC", mime: "image/heic", bytes: new Uint8Array([0, 1]) }], fakeDeps(fakeLlm({})), LETTER_LAYOUT);
    expect(heic).toMatchObject({ status: 422 });
    expect(heic.error).toMatch(/IMG_0001\.HEIC/);
    expect(heic.error).toMatch(/could not be decoded/);
    const pdf = await readSubmission(exam, [{ name: "scan.pdf", mime: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) }], fakeDeps(fakeLlm({})), LETTER_LAYOUT);
    expect(pdf).toMatchObject({ status: 415 });
    expect(pdf.error).toMatch(/scan\.pdf/);
  });
});

describe("how the reader is told the questions", () => {
  /** The 6-question exam with questions 4 to 6 moved into a second section, "Part B: Written answers". */
  function twoSectionExam(): RenderedExam {
    const base = renderedExam();
    return RenderedExamSchema.parse({
      ...base,
      sections: [...base.sections, { id: "s2", title: "Part B: Written answers", instructions: "" }],
      questions: base.questions.map((q) => (q.number >= 4 ? { ...q, section_id: "s2" } : q)),
    });
  }

  const listingOf = async (layout: typeof LETTER_LAYOUT) => {
    const exam = twoSectionExam();
    const llm = fakeLlm({ page_reading: () => ({ questions: [] }) });
    const pages = [pngFile("p2.png", await pageWithQr(qrPayload(exam.id, 2, 3)))];
    const result = await readSubmission(exam, pages, fakeDeps(llm), layout);
    expect(result.error).toBeNull();
    expect(llm.requests).toHaveLength(1);
    // The listing only: the system prompt's own example names a section.
    const user = llm.requests[0]!.user[0]!;
    return user.type === "text" ? user.text : "";
  };

  it("the reader is told each question's printed label and section when numbering is per section", async () => {
    // Page 2 holds global questions 3 and 4; 4 is the first question of Part B.
    const text = await listingOf({ ...LETTER_LAYOUT, numbering: "per_section" });
    expect(text).toMatch(/^number 3 \(printed as "3\." in "Part A"/m);
    expect(text).toMatch(/^number 4 \(printed as "1\." in "Part B: Written answers"/m);
    expect(text).not.toMatch(/Question \d/);
  });

  it("lists continuous numbering as number N with label N.", async () => {
    const text = await listingOf(LETTER_LAYOUT);
    expect(text).toMatch(/^number 4 \(printed as "4\."/m);
    expect(text).not.toMatch(/Part B/);
  });

  it("read-page v4 is the prompt used: it asks for the listed number and says a struck-through option is not marked", async () => {
    const exam = twoSectionExam();
    const llm = fakeLlm({ page_reading: () => ({ questions: [] }) });
    await readSubmission(exam, [pngFile("p1.png", await pageWithQr(qrPayload(exam.id, 1, 3)))], fakeDeps(llm), LETTER_LAYOUT);
    const v4 = await loadPrompt("read-page", 4);
    expect(llm.requests[0]).toMatchObject({ prompt_version: "read-page.v4", system: v4.text });
    expect(v4.text).toMatch(/struck[- ]through/i);
    expect(v4.text).toMatch(/printed label/i);
    // The prompt and the listing name questions the same way.
    expect(v4.text).toMatch(/listed `number`/);
    expect(v4.text).not.toMatch(/our number|Question \d/);
  });
});

describe("simulateResponses", () => {
  it("leaves multiples of 7 blank, gets multiples of 5 wrong and the rest right", () => {
    const exam = RenderedExamSchema.parse({
      ...mcExam(20),
      layout_manifest: { paper_size: "letter", unit: "pt", page_count: 1, pages: [{ page: 1, qr_payload: "x", questions: [] }] },
    });
    const { responses, expected_points } = simulateResponses(exam, keyFor(exam));
    expect(responses[7]).toBeNull();
    expect(responses[14]).toBeNull();
    for (const n of [5, 10, 15, 20]) expect(responses[n]).toEqual({ option: "A" });
    expect(responses[1]).toEqual({ option: "B" });
    expect(expected_points).toBe(14);
  });

  it("writes the reference solution's first sentence for an open question", () => {
    const exam = renderedExam();
    expect(simulateResponses(exam, keyFor(exam)).responses[6]).toEqual({ text: "It releases energy as ATP." });
  });
});

describe.skipIf(chromePath() === null)("renderFilledPages in Chrome", () => {
  it(
    "prints filled pages that each carry their own page code",
    async () => {
      const rendered = await renderExam(mcExam(12), LETTER_LAYOUT);
      expect(rendered.error).toBeNull();
      const exam = rendered.data!.exam;
      const { responses } = simulateResponses(exam, keyFor(exam));
      const pages = await renderFilledPages(exam, LETTER_LAYOUT, responses);
      expect(pages.error).toBeNull();
      expect(pages.data!.map((p) => p.name)).toEqual(exam.layout_manifest.pages.map((p) => `page-${p.page}.png`));
      for (const [i, file] of pages.data!.entries()) expect(await decodeQr(file.bytes)).toBe(exam.layout_manifest.pages[i]!.qr_payload);
    },
    120_000,
  );
});

describe("readSubmission with a HEIC photo", () => {
  it("a HEIC photo is converted and read", async () => {
    // A real filled page 1 (questions 1-4 of a 12-question, 3-page exam), made by renderFilledPages, 1000 px wide, converted with `sips -s format heic`.
    const base = mcExam(12);
    const box = { part: null, x: 72, y: 100, width: 400, height: 80 };
    const pages = [[1, 2, 3, 4], [5, 6, 7, 8, 9], [10, 11, 12]];
    const exam = RenderedExamSchema.parse({
      ...base,
      layout_manifest: {
        paper_size: "letter",
        unit: "pt",
        page_count: 3,
        pages: pages.map((numbers, i) => ({ page: i + 1, qr_payload: qrPayload(base.id, i + 1, 3), questions: numbers.map((number) => ({ number, answer_boxes: [box] })) })),
      },
    });
    const llm = fakeLlm({
      page_reading: (request) => ({
        questions: [...llm.textOf(request).matchAll(/^number (\d+)/gm)].map((m) => ({ number: Number(m[1]), state: "answered", selected_option: "B", transcription: null, confidence: 0.9 })),
      }),
    });
    const bytes = new Uint8Array(await readFile(path.join(import.meta.dirname, "fixtures", "filled-page-1.heic")));
    const result = await readSubmission(exam, [{ name: "IMG_0001.HEIC", mime: "image/heic", bytes }], fakeDeps(llm), LETTER_LAYOUT);
    expect(result.error).toBeNull();
    const set = ReadingSetSchema.parse(result.data);
    expect(set.page_report).toEqual({ expected_pages: 3, missing: [2, 3], duplicate: [], foreign: [] });
    for (const r of set.readings.slice(0, 4)) expect(r).toMatchObject({ state: "answered", selected_option: "B", page: 1 });
    for (const r of set.readings.slice(4)) expect(r).toMatchObject({ state: "unreadable", page: null });
    expect(llm.requests).toHaveLength(1);
    const sent = llm.requests[0]!.user.find((p) => p.type === "image");
    expect(sent).toBeDefined();
    expect(sent!.type === "image" && sent!.data_url.startsWith("data:image/png;base64,")).toBe(true);
  });
});
