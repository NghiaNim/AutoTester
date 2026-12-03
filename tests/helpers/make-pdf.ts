import { PDFDocument, StandardFonts } from "pdf-lib";

/** Builds a PDF with one page per string (standard Helvetica); an empty string gives a blank page. */
export async function makePdf(pages: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of pages) {
    const page = doc.addPage([612, 792]);
    if (text.length > 0) page.drawText(text, { x: 72, y: 700, size: 14, font });
  }
  return doc.save();
}
