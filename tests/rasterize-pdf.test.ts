import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_PDF_BYTES, RASTERIZE_TIMEOUT_MS, rasterizePdf } from "@/lib/extract/rasterize-pdf";
import { chromePath } from "@/lib/render/chrome";

async function pdfOf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([612, 792]);
    // Page i+1 has a black bar whose height grows with its number, so page order shows in the pixels.
    page.drawRectangle({ x: 50, y: 700 - 100 * i, width: 500, height: 50 + 100 * i, color: rgb(0, 0, 0) });
    page.drawText(`Page ${i + 1}`, { x: 50, y: 50, size: 24, font });
  }
  return doc.save();
}

async function darkShare(png: Uint8Array): Promise<number> {
  const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true });
  let dark = 0;
  for (const v of data) if (v < 128) dark++;
  return dark / (info.width * info.height);
}

describe.skipIf(chromePath() === null)("rasterizePdf in Chrome", () => {
  it("renders every page to a PNG, in page order", async () => {
    const result = await rasterizePdf(await pdfOf(3), 20);
    expect(result.error).toBeNull();
    const pngs = result.data!;
    expect(pngs).toHaveLength(3);
    for (const png of pngs) {
      expect(Buffer.from(png.subarray(0, 4)).toString("latin1")).toBe("\x89PNG");
      const meta = await sharp(png).metadata();
      expect(Math.max(meta.width!, meta.height!)).toBeGreaterThan(1200);
      expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(1650);
    }
    const shares = await Promise.all(pngs.map(darkShare));
    expect(shares[0]!).toBeGreaterThan(0.03);
    expect(shares[1]!).toBeGreaterThan(shares[0]!);
    expect(shares[2]!).toBeGreaterThan(shares[1]!);
  }, 60_000);

  it("refuses a PDF with more pages than the cap", async () => {
    const result = await rasterizePdf(await pdfOf(3), 2);
    expect(result.error).toMatch(/3 pages; at most 2/);
  }, 60_000);

  it("fails readably on bytes that are not a PDF", async () => {
    const result = await rasterizePdf(new TextEncoder().encode("not a pdf"), 20);
    expect(result.error).toMatch(/could not be turned into page images/);
  }, 60_000);
});

describe("rasterizePdf limits", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("waits about two minutes at most and takes PDFs up to 50 MB", () => {
    expect(RASTERIZE_TIMEOUT_MS).toBe(120_000);
    expect(MAX_PDF_BYTES).toBe(50 * 1024 * 1024);
  });

  it("refuses a PDF over the size cap before starting Chrome", async () => {
    vi.stubEnv("CHROME_PATH", "/nonexistent/chrome");
    const result = await rasterizePdf(await pdfOf(1), 20, { maxBytes: 100 });
    expect(result).toMatchObject({ status: 413 });
    expect(result.error).toMatch(/^the PDF is \d+(\.\d+)? MB; at most 0(\.0+)? MB can be turned into page images$/);
  });

  it("says plainly when Chrome is missing", async () => {
    vi.stubEnv("CHROME_PATH", "/nonexistent/chrome");
    const result = await rasterizePdf(await pdfOf(1), 20);
    expect(result).toMatchObject({ error: "PDF pages cannot be read here: Google Chrome is needed and was not found on this computer.", status: 500 });
  });

  it.skipIf(chromePath() === null)("gives up when rendering takes longer than the time limit", async () => {
    const result = await rasterizePdf(await pdfOf(3), 20, { timeoutMs: 1 });
    expect(result).toMatchObject({ error: expect.stringMatching(/took longer than/), status: 504 });
  }, 60_000);
});
