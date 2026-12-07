import { describe, expect, it } from "vitest";
import { libraryOutline } from "@/lib/learn/outline";
import { narrowMaterials } from "@/lib/learn/select";
import { MaterialSetSchema } from "@/lib/schemas";
import type { MaterialSet } from "@/lib/schemas";

const LONG = "Attention lets every token look at every other token and weigh what it finds there by learned relevance scores";

const set: MaterialSet = MaterialSetSchema.parse({
  schema_version: 1,
  id: "ms-outline",
  chunks: [
    { id: "p12", text: "\n\n  ## **Scaled**   dot-product attention  \nScores are divided by the root of d.", source: { kind: "file", file: "Lecture 5.pdf", page: 12, slide: null } },
    { id: "p13", text: "- Multi-head __attention__\nSeveral heads.", source: { kind: "file", file: "Lecture 5.pdf", page: 13, slide: null } },
    { id: "s3", text: "1. Positional encodings\nSines and cosines.", source: { kind: "file", file: "deck.pptx", page: null, slide: 3 } },
    { id: "s1", text: "> Recurrent networks\nThey read in order.", source: { kind: "file", file: "deck.pptx", page: null, slide: 1 } },
    { id: "d1", text: `${LONG}\nmore`, source: { kind: "file", file: "notes.docx", page: null, slide: null } },
    { id: "d2", text: "* Layer normalization\nIt keeps activations stable.", source: { kind: "file", file: "notes.docx", page: null, slide: null } },
    { id: "u1", text: "Residual connections help gradients flow.", source: { kind: "url", url: "https://example.com/notes" } },
    { id: "u2", text: "Dropout regularizes the network.", source: { kind: "url", url: "https://example.com/notes" } },
  ],
  topics: [
    { id: "t1", name: "Self-attention", weight: 0.4, chunk_ids: ["p13", "p12"], excluded: false, unit: "Lecture 5" },
    { id: "t2", name: "Sequence models", weight: 0.2, chunk_ids: ["s1", "s3"], excluded: false, unit: "Background" },
    { id: "t3", name: "Training tricks", weight: 0.4, chunk_ids: ["d2", "d1", "u2", "u1"], excluded: false, unit: "Lecture 5" },
  ],
  topic_list_only: false,
});

describe("libraryOutline", () => {
  const outline = libraryOutline(set);

  it("lists units in the order their first topic appears, topics in set order, slides in each topic's chunk order", () => {
    expect(outline.units.map((u) => u.name)).toEqual(["Lecture 5", "Background"]);
    expect(outline.units.map((u) => u.topics.map((t) => [t.id, t.name]))).toEqual([
      [["t1", "Self-attention"], ["t3", "Training tricks"]],
      [["t2", "Sequence models"]],
    ]);
    const t1 = outline.units[0]!.topics[0]!;
    expect(t1.slides.map((s) => s.chunk_id)).toEqual(["p13", "p12"]);
    expect(outline.units[0]!.topics[1]!.slides.map((s) => s.chunk_id)).toEqual(["d2", "d1", "u2", "u1"]);
  });

  it("counts every chunk of the set", () => {
    expect(outline.slide_count).toBe(8);
  });

  it("labels a PDF page, a deck slide, and other chunks by their position in the file or page", () => {
    const slides = outline.units.flatMap((u) => u.topics.flatMap((t) => t.slides));
    const by = (id: string) => slides.find((s) => s.chunk_id === id)!;
    expect(by("p12")).toMatchObject({ file: "Lecture 5.pdf", page: 12, slide: null, url: null, label: "p. 12" });
    expect(by("s3")).toMatchObject({ file: "deck.pptx", page: null, slide: 3, url: null, label: "slide 3" });
    expect(by("s1").label).toBe("slide 1");
    // Position among the file's chunks in set order, not the topic's listing order.
    expect(by("d1")).toMatchObject({ file: "notes.docx", page: null, slide: null, url: null, label: "part 1" });
    expect(by("d2").label).toBe("part 2");
    expect(by("u1")).toMatchObject({ file: null, page: null, slide: null, url: "https://example.com/notes", label: "part 1" });
    expect(by("u2").label).toBe("part 2");
  });

  it("titles a slide with its first non-empty line, Markdown markers removed and whitespace collapsed", () => {
    const slides = outline.units.flatMap((u) => u.topics.flatMap((t) => t.slides));
    const title = (id: string) => slides.find((s) => s.chunk_id === id)!.title;
    expect(title("p12")).toBe("Scaled dot-product attention");
    expect(title("p13")).toBe("Multi-head attention");
    expect(title("s3")).toBe("Positional encodings");
    expect(title("s1")).toBe("Recurrent networks");
    expect(title("d2")).toBe("Layer normalization");
    expect(title("u1")).toBe("Residual connections help gradients flow.");
  });

  it("cuts a long title to at most 80 characters ending in an ellipsis", () => {
    const slides = outline.units.flatMap((u) => u.topics.flatMap((t) => t.slides));
    const title = slides.find((s) => s.chunk_id === "d1")!.title;
    expect(LONG.length).toBeGreaterThan(80);
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith("…")).toBe(true);
    expect(LONG.startsWith(title.slice(0, -1).trimEnd())).toBe(true);
    expect(title.length).toBeGreaterThan(60);
  });

  it("keeps a title of exactly 80 characters whole", () => {
    const exact = "x".repeat(80);
    const one = MaterialSetSchema.parse({
      ...set,
      chunks: [{ id: "e1", text: exact, source: { kind: "file", file: "a.docx", page: null, slide: null } }],
      topics: [{ id: "t1", name: "T", weight: 1, chunk_ids: ["e1"], excluded: false, unit: "U" }],
    });
    expect(libraryOutline(one).units[0]!.topics[0]!.slides[0]!.title).toBe(exact);
  });
});

describe("narrowMaterials", () => {
  it("keeps only the chosen chunks in set order, and topics with their chosen chunks weighted by count", () => {
    const result = narrowMaterials(set, ["u1", "p12", "d1", "p13"]);
    expect(result.error).toBeNull();
    const narrowed = MaterialSetSchema.parse(result.data);
    expect(narrowed.chunks.map((c) => c.id)).toEqual(["p12", "p13", "d1", "u1"]);
    expect(narrowed.chunks[0]).toEqual(set.chunks[0]);
    expect(narrowed.topics.map((t) => [t.id, t.name, t.unit, t.chunk_ids, t.weight, t.excluded])).toEqual([
      ["t1", "Self-attention", "Lecture 5", ["p13", "p12"], 2, false],
      ["t3", "Training tricks", "Lecture 5", ["d1", "u1"], 2, false],
    ]);
    expect(narrowed.topic_list_only).toBe(false);
  });

  it("gives the narrowed set its own deterministic id, ignoring duplicates", () => {
    const a = narrowMaterials(set, ["p12", "s1"]).data!;
    const b = narrowMaterials(set, ["p12", "s1", "p12"]).data!;
    const c = narrowMaterials(set, ["p12"]).data!;
    expect(a.id).not.toBe(set.id);
    expect(b.id).toBe(a.id);
    expect(b.chunks.map((x) => x.id)).toEqual(["p12", "s1"]);
    expect(c.id).not.toBe(a.id);
  });

  it("includes topics the set had excluded, as not excluded", () => {
    const excluded = MaterialSetSchema.parse({ ...set, topics: set.topics.map((t) => (t.id === "t2" ? { ...t, excluded: true } : t)) });
    const narrowed = narrowMaterials(excluded, ["s3"]).data!;
    expect(narrowed.topics).toEqual([{ id: "t2", name: "Sequence models", weight: 1, chunk_ids: ["s3"], excluded: false, unit: "Background" }]);
  });

  it("refuses an empty selection", () => {
    expect(narrowMaterials(set, [])).toMatchObject({ data: null, status: 400 });
  });

  it("refuses an unknown chunk id and names it", () => {
    const result = narrowMaterials(set, ["p12", "no-such-chunk"]);
    expect(result).toMatchObject({ data: null, status: 400 });
    expect(result.error).toContain("no-such-chunk");
  });
});
