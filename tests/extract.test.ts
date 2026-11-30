import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chunkText } from "@/lib/extract/chunk";
import { fetchPage } from "@/lib/extract/fetch-page";
import { htmlToText } from "@/lib/extract/html";
import { docxParagraphs, pptxSlides } from "@/lib/extract/office";

const pack = (...p: string[]) => path.join(import.meta.dirname, "..", "fixtures", "packs", "mc-quiz", ...p);
const bytes = async (file: string) => new Uint8Array(await readFile(file));

describe("office files", () => {
  it("reads a Word document paragraph by paragraph", async () => {
    const paragraphs = await docxParagraphs(await bytes(pack("samples", "quiz-3-cell-structure.docx")));
    expect(paragraphs).toContain("1. Which organelle is the primary site of ATP production in eukaryotic cells?");
    expect(paragraphs).toContain("B. Mitochondrion");
    expect(paragraphs.every((p) => p.trim().length > 0)).toBe(true);
  });

  it("reads every slide in order with its pictures", async () => {
    const slides = await pptxSlides(await bytes(pack("materials", "deck.pptx")));
    expect(slides.map((s) => s.slide)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(slides[1]!.text).toContain("Alfred Wegener proposed continental drift in 1912");
    expect(slides[7]!.images).toHaveLength(1);
    expect(slides[7]!.images[0]!.mime).toBe("image/png");
    expect(slides[0]!.images).toHaveLength(0);
  });

  it("refuses a file that is not a real office document", async () => {
    const corrupt = await bytes(path.join(import.meta.dirname, "..", "fixtures", "bad-sources", "corrupt.pptx"));
    await expect(pptxSlides(corrupt)).rejects.toThrow();
  });
});

describe("web pages", () => {
  it("keeps the readable text and drops scripts and navigation", () => {
    const page = htmlToText(
      "<html><head><title>T</title><script>x()</script><style>p{}</style></head><body><nav>menu</nav><p>Hello&nbsp;world &amp; more</p><p>Two</p><footer>foot</footer></body></html>",
    );
    expect(page.title).toBe("T");
    const lines = page.text.split("\n").map((l) => l.trim()).filter(Boolean);
    expect(lines).toEqual(["Hello world & more", "Two"]);
  });

  it("refuses private addresses unless allowed", async () => {
    const result = await fetchPage("http://127.0.0.1:1/x", {});
    expect(result.error).toMatch(/private/);
    const named = await fetchPage("http://intranet.example/x", { resolveHost: async () => ["10.0.0.7"] });
    expect(named.error).toMatch(/private/);
  });

  it("refuses a redirect to a private address", async () => {
    const fetchImpl = (async () => new Response(null, { status: 302, headers: { location: "http://internal.example/admin" } })) as typeof fetch;
    const resolveHost = async (host: string) => (host === "internal.example" ? ["192.168.1.1"] : ["93.184.216.34"]);
    const result = await fetchPage("https://site.example/go", { fetchImpl, resolveHost });
    expect(result.error).toMatch(/private/);
  });

  it("refuses a loopback address written as IPv4-mapped IPv6", async () => {
    const result = await fetchPage("http://[::ffff:127.0.0.1]:1/x", {});
    expect(result.error).toMatch(/private/);
  });

  it("reports the status of a failed page", async () => {
    const fetchImpl = (async () => new Response("<h1>Page not found</h1>", { status: 404, headers: { "content-type": "text/html" } })) as typeof fetch;
    const result = await fetchPage("https://site.example/missing", { fetchImpl, resolveHost: async () => ["93.184.216.34"] });
    expect(result.error).toMatch(/404/);
  });

  it("refuses content that is not a web page", async () => {
    const fetchImpl = (async () => new Response("bytes", { status: 200, headers: { "content-type": "video/mp4" } })) as typeof fetch;
    const result = await fetchPage("https://site.example/v", { fetchImpl, resolveHost: async () => ["93.184.216.34"] });
    expect(result).toMatchObject({ status: 415 });
  });

  it("returns the page when it is public and readable", async () => {
    const fetchImpl = (async () => new Response("<p>ok</p>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } })) as typeof fetch;
    const result = await fetchPage("https://site.example/a", { fetchImpl, resolveHost: async () => ["93.184.216.34"] });
    expect(result.data?.html).toBe("<p>ok</p>");
  });
});

describe("chunking", () => {
  const paragraph = (word: string) => Array(100).fill(word).join(" ");

  it("packs whole paragraphs up to the word limit", () => {
    const chunks = chunkText([paragraph("a"), paragraph("b"), paragraph("c")].join("\n\n"), 250);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]!.split(/\s+/)).toHaveLength(200);
    expect(chunks[1]!.split(/\s+/)).toHaveLength(100);
  });

  it("splits a paragraph longer than the limit", () => {
    const chunks = chunkText(Array(600).fill("w").join(" "), 250);
    expect(chunks.map((c) => c.split(/\s+/).length)).toEqual([250, 250, 100]);
  });

  it("gives nothing for blank text", () => {
    expect(chunkText(" \n\n \t")).toEqual([]);
  });
});
