import { PDFDocument } from "pdf-lib";

export async function pdfPageCount(bytes: Uint8Array): Promise<number> {
  return (await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount();
}

/** Splits a PDF into consecutive parts of at most `maxPages` pages; `first` and `last` are 1-based and inclusive. */
export async function splitPdf(bytes: Uint8Array, maxPages: number): Promise<{ first: number; last: number; bytes: Uint8Array }[]> {
  const source = await PDFDocument.load(bytes, { updateMetadata: false });
  const total = source.getPageCount();
  const parts: { first: number; last: number; bytes: Uint8Array }[] = [];
  for (let start = 0; start < total; start += maxPages) {
    const end = Math.min(start + maxPages, total);
    const part = await PDFDocument.create({ updateMetadata: false });
    const pages = await part.copyPages(source, Array.from({ length: end - start }, (_, i) => start + i));
    for (const page of pages) part.addPage(page);
    parts.push({ first: start + 1, last: end, bytes: await part.save() });
  }
  return parts;
}
