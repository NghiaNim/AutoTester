import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { pdfPageCount, splitPdf } from "@/lib/extract/pdf";
import { PDF_PAGES_PER_CALL, readPdfPages } from "@/lib/extract/pdf-pages";
import type { StructuredRequest } from "@/lib/openrouter/client";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";
import { makePdf } from "./helpers/make-pdf";

const labels = (n: number) => Array.from({ length: n }, (_, i) => `Page ${i + 1}`);

/** The PDF carried by a request's file part, and how many pages it has. */
function fileOf(request: StructuredRequest<unknown>) {
  const part = request.user.find((p) => p.type === "file");
  if (!part || part.type !== "file") throw new Error("request has no file part");
  return part;
}
async function pagesIn(request: StructuredRequest<unknown>): Promise<number> {
  const bytes = Buffer.from(fileOf(request).data_url.split(",")[1]!, "base64");
  return (await PDFDocument.load(bytes)).getPageCount();
}

describe("splitPdf", () => {
  it("splits a 45-page PDF into 1–20, 21–40, 41–45", async () => {
    expect(PDF_PAGES_PER_CALL).toBe(20);
    const bytes = await makePdf(labels(45));
    expect(await pdfPageCount(bytes)).toBe(45);
    const parts = await splitPdf(bytes, 20);
    expect(parts.map((p) => [p.first, p.last])).toEqual([
      [1, 20],
      [21, 40],
      [41, 45],
    ]);
    expect(await Promise.all(parts.map((p) => pdfPageCount(p.bytes)))).toEqual([20, 20, 5]);
  });

  it("splitting the same PDF twice gives identical bytes", async () => {
    const bytes = await makePdf(labels(45));
    const first = await splitPdf(bytes, 20);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const second = await splitPdf(bytes, 20);
    expect(second).toHaveLength(first.length);
    first.forEach((part, i) => expect(Buffer.from(second[i]!.bytes).equals(Buffer.from(part.bytes))).toBe(true));
  });

  it("throws on a corrupt PDF", async () => {
    await expect(pdfPageCount(new Uint8Array([1, 2, 3]))).rejects.toThrow();
    await expect(splitPdf(new Uint8Array([1, 2, 3]), 20)).rejects.toThrow();
  });
});

describe("readPdfPages", () => {
  it("two reads of the same file send identical file parts to the model", async () => {
    const bytes = await makePdf(labels(25));
    const reply = { pdf_pages: (r: StructuredRequest<unknown>) => ({ pages: Array.from({ length: 20 }, (_, i) => ({ page: i + 1, text: String(r.user.length) })) }) };
    const a = fakeLlm(reply);
    await readPdfPages({ name: "deck.pdf", mime: "application/pdf", bytes }, fakeDeps(a));
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const b = fakeLlm(reply);
    await readPdfPages({ name: "deck.pdf", mime: "application/pdf", bytes }, fakeDeps(b));
    expect(a.requests.length).toBeGreaterThan(0);
    expect(b.requests.map((r) => fileOf(r).data_url)).toEqual(a.requests.map((r) => fileOf(r).data_url));
  });

  it("maps relative page numbers to absolute ones", async () => {
    const bytes = await makePdf(labels(45));
    const counts = (await splitPdf(bytes, 20)).map((p) => p.last - p.first + 1);
    let n = 0;
    const fake = fakeLlm({
      pdf_pages: () => {
        const range = n++;
        return { pages: Array.from({ length: counts[range]! }, (_, i) => ({ page: i + 1, text: `range ${range + 1} page ${i + 1}` })) };
      },
    });
    const result = await readPdfPages({ name: "deck.pdf", mime: "application/pdf", bytes }, fakeDeps(fake));
    expect(result.error).toBeNull();
    expect(result.data).toHaveLength(45);
    expect(result.data!.map((p) => p.page)).toEqual(Array.from({ length: 45 }, (_, i) => i + 1));
    expect(result.data![0]).toEqual({ page: 1, text: "range 1 page 1" });
    expect(result.data![20]).toEqual({ page: 21, text: "range 2 page 1" });
    expect(result.data![39]).toEqual({ page: 40, text: "range 2 page 20" });
    expect(result.data![44]).toEqual({ page: 45, text: "range 3 page 5" });

    expect(fake.requests).toHaveLength(3);
    for (const request of fake.requests) {
      expect(request).toMatchObject({ role: "extract", schema_name: "pdf_pages", prompt_version: "pdf-pages.v1", max_tokens: 32000 });
      expect(fileOf(request)).toMatchObject({ type: "file", filename: "deck.pdf" });
      expect(fileOf(request).data_url).toMatch(/^data:application\/pdf;base64,/);
    }
    expect(await Promise.all(fake.requests.map(pagesIn))).toEqual([20, 20, 5]);
  });

  it("retries once when a page is missing, then fails naming the file and pages", async () => {
    const bytes = await makePdf(labels(40));
    const urls: string[] = [];
    const fake = fakeLlm({
      pdf_pages: (request) => {
        const url = fileOf(request).data_url;
        if (!urls.includes(url)) urls.push(url);
        const second = urls.indexOf(url) === 1;
        const pages = Array.from({ length: 20 }, (_, i) => i + 1).filter((p) => !(second && p === 3));
        return { pages: pages.map((page) => ({ page, text: `text ${page}` })) };
      },
    });
    const result = await readPdfPages({ name: "deck.pdf", mime: "application/pdf", bytes }, fakeDeps(fake));
    expect(result.data).toBeNull();
    expect(result).toMatchObject({ status: 502 });
    expect(result.error).toMatch(/deck\.pdf: pages 21–40 could not be read: missing page\(s\) 23/);
    // Generic: what failed and that cached answers replay; no command of the study CLI here.
    expect(result.error).toMatch(/cached answers replay/);
    expect(result.error).not.toMatch(/npm run study/);
    expect(result.error).not.toMatch(/\.\.|\.\s*$/);

    // First range once; second range twice (the retry says what was missing).
    expect(fake.requests).toHaveLength(3);
    const retried = fake.requests.filter((r) => fileOf(r).data_url === urls[1]);
    expect(retried).toHaveLength(2);
    const retryText = retried[1]!.user.map((p) => (p.type === "text" ? p.text : "")).join("\n");
    expect(retryText).toMatch(/The previous answer was missing pages/);
    const firstText = retried[0]!.user.map((p) => (p.type === "text" ? p.text : "")).join("\n");
    expect(firstText).not.toMatch(/previous answer/);
  });

  it("accepts a range whose pages come back numbered absolutely", async () => {
    const bytes = await makePdf(labels(40));
    let n = 0;
    const fake = fakeLlm({
      pdf_pages: () => {
        const range = n++;
        return { pages: Array.from({ length: 20 }, (_, i) => ({ page: range === 1 ? 21 + i : 1 + i, text: `r${range} ${i + 1}` })) };
      },
    });
    const result = await readPdfPages({ name: "deck.pdf", mime: "application/pdf", bytes }, fakeDeps(fake));
    expect(result.error).toBeNull();
    expect(result.data!.map((p) => p.page)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    expect(result.data![20]).toEqual({ page: 21, text: "r1 1" });
    expect(fake.requests).toHaveLength(2);
  });

  it("the retry names repeated pages when none are missing", async () => {
    const bytes = await makePdf(labels(3));
    const fake = fakeLlm({
      pdf_pages: [{ pages: [1, 2, 3, 3].map((page) => ({ page, text: "t" })) }, { pages: [1, 2, 3].map((page) => ({ page, text: "t" })) }],
    });
    const result = await readPdfPages({ name: "deck.pdf", mime: "application/pdf", bytes }, fakeDeps(fake));
    expect(result.error).toBeNull();
    expect(fake.requests).toHaveLength(2);
    const retryText = fake.requests[1]!.user.map((p) => (p.type === "text" ? p.text : "")).join("\n");
    expect(retryText).toMatch(/The previous answer repeated or misnumbered a page\./);
    expect(retryText).not.toMatch(/missing pages/);
  });

  it("a corrupt PDF fails with status 422 naming the file", async () => {
    const fake = fakeLlm({});
    const result = await readPdfPages({ name: "broken.pdf", mime: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70, 1, 2, 3]) }, fakeDeps(fake));
    expect(result.data).toBeNull();
    expect(result).toMatchObject({ status: 422 });
    expect(result.error).toMatch(/broken\.pdf/);
    expect(fake.requests).toHaveLength(0);
  });
});
