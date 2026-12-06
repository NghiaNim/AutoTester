import { mkdir, mkdtemp, readFile, rm, writeFile, copyFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { makePdf } from "./helpers/make-pdf";
import { StyleProfileSchema, sectionPoints, styleQuestionCount, styleSectionPointsSum, typeRuns } from "@/lib/schemas";
import { EVALS } from "../evals/defs";
import { CODE_EXAMS } from "../fixtures/src/code-reading";
import { factSurvives } from "../evals/lib/facts";
import { PackManifestSchema, loadPack, loadPacks } from "../evals/lib/packs";

const root = path.resolve(import.meta.dirname, "..");
const packs = await loadPacks(root, true);

async function deckText(file: string): Promise<string> {
  const zip = await JSZip.loadAsync(await readFile(file));
  const slides = Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
  const texts = await Promise.all(slides.map((name) => zip.file(name)!.async("string")));
  return texts
    .flatMap((xml) => [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]!))
    .join("\n")
    .replace(/&amp;/g, "&");
}

function htmlText(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&");
}

describe("style packs", () => {
  it("has at least two dev packs", () => {
    expect(packs.filter((p) => p.manifest.split === "dev").length).toBeGreaterThanOrEqual(2);
  });

  for (const pack of packs) {
    describe(pack.manifest.id, () => {
      it("has a gold profile whose stated total matches its sections", () => {
        expect(styleSectionPointsSum(pack.style)).toBe(pack.style.total_points.value);
        expect(styleQuestionCount(pack.style)).toBeGreaterThan(0);
        expect(pack.style.sections.flatMap((s) => s.questions.map((q) => q.type))).toEqual(expect.arrayContaining(pack.manifest.covers));
      });

      it("has every listed file", async () => {
        const files = [...pack.manifest.samples.map((s) => s.file), pack.manifest.materials.deck!, pack.manifest.materials.web!.snapshot, pack.manifest.materials.topic_list!];
        for (const file of files) expect((await readFile(path.join(pack.dir, file))).length).toBeGreaterThan(0);
      });

      it("plants every fact in the web snapshot", async () => {
        const text = htmlText(await readFile(path.join(pack.dir, pack.manifest.materials.web!.snapshot), "utf8"));
        const lost = pack.plantedFacts.filter((f) => !factSurvives(f, text)).map((f) => f.id);
        expect(lost).toEqual([]);
      });

      it("plants every text fact in the deck, and keeps image-only facts out of its text", async () => {
        const text = await deckText(path.join(pack.dir, pack.manifest.materials.deck!));
        const textFacts = pack.plantedFacts.filter((f) => !f.deck_image_only);
        const imageFacts = pack.plantedFacts.filter((f) => f.deck_image_only);
        expect(textFacts.filter((f) => !factSurvives(f, text)).map((f) => f.id)).toEqual([]);
        expect(imageFacts.length).toBeGreaterThan(0);
        expect(imageFacts.filter((f) => factSurvives(f, text)).map((f) => f.id)).toEqual([]);
      });

      it("lists one topic per line of the topic list", async () => {
        const lines = (await readFile(path.join(pack.dir, pack.manifest.materials.topic_list!), "utf8")).split("\n").filter((l) => l.trim());
        expect(lines).toEqual(pack.topics.map((t) => t.name));
      });
    });
  }
});

describe("topical-final", () => {
  it("topical-final has three samples, one held back, a valid v2 gold, 15 planted facts", () => {
    const pack = packs.find((p) => p.manifest.id === "topical-final");
    expect(pack).toBeDefined();
    const { manifest, style } = pack!;
    expect(manifest.split).toBe("dev");
    expect(manifest.samples).toHaveLength(3);
    expect(manifest.samples.filter((s) => s.held_back)).toHaveLength(1);
    expect(manifest.samples.every((s) => s.file.endsWith(".pdf"))).toBe(true);
    expect(StyleProfileSchema.safeParse(style).success).toBe(true);
    expect(style.schema_version).toBe(2);
    expect(style.sections).toHaveLength(3);
    for (const section of style.sections) {
      expect(section.basis).toBe("topic");
      expect(section.title_template).toBe("Part <n>: {topic} ({points} points)");
      expect(section.questions.map((q) => q.type)).toEqual([...Array(6).fill("multiple_choice"), "short_answer"]);
      expect(section.questions[6]!.parts).toEqual([
        { label: "(a)", points: 2 },
        { label: "(b)", points: 3 },
      ]);
    }
    expect(style.layout.numbering).toBe("per_section");
    expect(pack!.plantedFacts).toHaveLength(15);
    expect(pack!.plantedFacts.some((f) => f.deck_image_only)).toBe(true);
    expect(pack!.plantedFacts.some((f) => !f.deck_image_only)).toBe(true);
  });

  it("the sample PDFs are in the pack folder with their LaTeX sources committed", async () => {
    const pack = packs.find((p) => p.manifest.id === "topical-final")!;
    for (const sample of pack.manifest.samples) {
      const bytes = await readFile(path.join(pack.dir, sample.file));
      expect(bytes.subarray(0, 4).toString()).toBe("%PDF");
      const tex = path.join(root, "fixtures", "src", "topical-final", path.basename(sample.file, ".pdf") + ".tex");
      expect((await readFile(tex, "utf8")).length).toBeGreaterThan(0);
    }
  });
});

describe("fill-in-quiz", () => {
  it("fill-in-quiz has three samples, one held back, a valid v2 gold, 15 planted facts, and covers matching, fill_in and true_false", () => {
    const pack = packs.find((p) => p.manifest.id === "fill-in-quiz");
    expect(pack).toBeDefined();
    const { manifest, style } = pack!;
    expect(manifest.split).toBe("dev");
    expect(manifest.covers).toEqual(["matching", "fill_in", "true_false"]);
    expect(manifest.samples).toHaveLength(3);
    expect(manifest.samples.filter((s) => s.held_back)).toHaveLength(1);
    expect(manifest.samples.every((s) => s.file.endsWith(".pdf") && s.authoring_tool === "HTML printed to PDF by Chrome" && s.pages === 1)).toBe(true);
    expect(StyleProfileSchema.safeParse(style).success).toBe(true);
    expect(style.schema_version).toBe(2);
    expect(style.total_points.value).toBe(20);
    expect(style.time_limit?.minutes).toBe(25);
    expect(style.sections.map((s) => s.basis)).toEqual(["format", "format", "format"]);
    expect(style.sections.map((s) => s.questions.length)).toEqual([1, 8, 6]);
    expect(style.sections.map((s) => [...new Set(s.questions.map((q) => q.type))])).toEqual([["matching"], ["fill_in"], ["true_false"]]);
    expect(style.sections.map((s) => sectionPoints(s))).toEqual([6, 8, 6]);
    expect(pack!.plantedFacts).toHaveLength(15);
    expect(pack!.plantedFacts.filter((f) => f.deck_image_only)).toHaveLength(2);
  });
});

describe("essay-exam", () => {
  const pack = packs.find((p) => p.manifest.id === "essay-exam");

  it("essay-exam is a holdout pack with three samples, one held back, a valid v2 gold of 3 essays, and 15 planted facts", () => {
    expect(pack).toBeDefined();
    const { manifest, style } = pack!;
    expect(manifest.split).toBe("holdout");
    expect(manifest.covers).toEqual(["essay"]);
    expect(manifest.samples).toHaveLength(3);
    expect(manifest.samples.filter((s) => s.held_back)).toHaveLength(1);
    expect(manifest.samples.every((s) => s.file.endsWith(".pdf") && s.authoring_tool === "scanned, image-only PDF" && s.pages === 5)).toBe(true);
    expect(StyleProfileSchema.safeParse(style).success).toBe(true);
    expect(style.total_points.value).toBe(60);
    expect(style.time_limit?.minutes).toBe(75);
    expect(style.sections.flatMap((s) => s.questions.map((q) => [q.type, q.points]))).toEqual([["essay", 15], ["essay", 15], ["essay", 30]]);
    expect(pack!.plantedFacts).toHaveLength(15);
    expect(pack!.plantedFacts.filter((f) => f.deck_image_only)).toHaveLength(2);
  });

  it("essay-exam samples have no text layer", async () => {
    expect(pack).toBeDefined();
    for (const sample of pack!.manifest.samples) {
      const pdf = await PDFDocument.load(await readFile(path.join(pack!.dir, sample.file)));
      expect(pdf.getPageCount()).toBe(sample.pages);
      for (const page of pdf.getPages()) {
        const resources = page.node.Resources();
        const fonts = resources?.get(PDFName.of("Font"));
        const fontDict = fonts ? pdf.context.lookupMaybe(fonts, PDFDict) : undefined;
        expect(fontDict === undefined || fontDict.keys().length === 0).toBe(true);
        expect(resources?.get(PDFName.of("XObject"))).toBeDefined();
      }
    }
  });
});

describe("code-reading", () => {
  const pack = packs.find((p) => p.manifest.id === "code-reading");

  it("code-reading is a holdout pack with three two-page samples, one held back, a valid v2 gold of 14 questions and 42 points, and 15 planted facts", () => {
    expect(pack).toBeDefined();
    const { manifest, style } = pack!;
    expect(manifest.split).toBe("holdout");
    expect(manifest.covers).toEqual(["code_reading", "multiple_choice", "short_answer"]);
    expect(manifest.samples).toHaveLength(3);
    expect(manifest.samples.filter((s) => s.held_back)).toHaveLength(1);
    expect(manifest.samples.every((s) => s.file.endsWith(".pdf") && s.authoring_tool === "pdf-lib 1 (npm), drawn text" && s.pages === 2)).toBe(true);
    expect(StyleProfileSchema.safeParse(style).success).toBe(true);
    expect(style.total_points.value).toBe(42);
    expect(style.time_limit?.minutes).toBe(50);
    expect(styleQuestionCount(style)).toBe(14);
    expect(style.sections.map((s) => [s.questions.length, new Set(s.questions.map((q) => q.type)), new Set(s.questions.map((q) => q.points))])).toEqual([
      [6, new Set(["code_reading"]), new Set([3])],
      [6, new Set(["multiple_choice"]), new Set([2])],
      [2, new Set(["short_answer"]), new Set([6])],
    ]);
    expect(pack!.plantedFacts).toHaveLength(15);
    expect(pack!.plantedFacts.filter((f) => f.deck_image_only)).toHaveLength(2);
  });

  it("code-reading samples are two-page PDFs drawn with Helvetica and Courier", async () => {
    expect(pack).toBeDefined();
    for (const sample of pack!.manifest.samples) {
      const pdf = await PDFDocument.load(await readFile(path.join(pack!.dir, sample.file)));
      expect(pdf.getPageCount()).toBe(2);
      const names = pdf.context
        .enumerateIndirectObjects()
        .flatMap(([, obj]) => (obj instanceof PDFDict ? [obj.get(PDFName.of("BaseFont"))?.toString()] : []))
        .filter(Boolean);
      expect(names).toEqual(expect.arrayContaining(["/Helvetica", "/Courier"]));
    }
  });

  // Python 3.11 reworded UnboundLocalError ("cannot access local variable ..."), and the exams print the new wording.
  const python = spawnSync("python3", ["-I", "-c", "import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)"]).status === 0;
  it.skipIf(!python)("code-reading snippets print what the exams' source says they print (needs Python 3.11 or later)", () => {
    const run = (code: string[]) => spawnSync("python3", ["-I", "-c", code.join("\n")], { encoding: "utf8" });
    for (const exam of CODE_EXAMS) {
      expect(exam.code).toHaveLength(6);
      for (const q of exam.code) {
        expect(q.code.length).toBeGreaterThanOrEqual(6);
        expect(q.code.length).toBeLessThanOrEqual(15);
        expect(run(q.code).stdout.trimEnd()).toBe(q.output);
      }
      for (const q of exam.bugs) {
        const r = run(q.code);
        expect((r.status === 0 ? r.stdout : r.stderr).trim().split("\n").pop()).toBe(q.result);
      }
    }
  });
});

describe("deck size", () => {
  for (const pack of packs.filter((p) => p.manifest.split === "dev" && p.manifest.materials.pdf_deck !== null)) {
    it(`${pack.manifest.id}: every dev pack's PDF deck has at least half as many content pages as its exam has questions`, async () => {
      const pages = (await PDFDocument.load(await readFile(path.join(pack.dir, pack.manifest.materials.pdf_deck![0]!)))).getPageCount();
      expect(pages * 2).toBeGreaterThanOrEqual(styleQuestionCount(pack.style));
    });
  }
});

describe("eval registry", () => {
  it("defines every gate E1 to E13 once, plus the reported numbers", () => {
    const gates = EVALS.filter((e) => e.kind === "gate").map((e) => e.id);
    expect(gates).toEqual(Array.from({ length: 13 }, (_, i) => `E${i + 1}`));
    expect(EVALS.filter((e) => e.kind === "reported")).toHaveLength(5);
    expect(new Set(EVALS.map((e) => e.id)).size).toBe(EVALS.length);
  });
});

async function slideCount(file: string): Promise<number> {
  const zip = await JSZip.loadAsync(await readFile(file));
  return Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).length;
}

describe("PDF decks", () => {
  for (const pack of packs.filter((p) => p.manifest.materials.deck !== null)) {
    const materials = path.join(pack.dir, "materials");

    it(`${pack.manifest.id}: every pack's deck.pdf has as many pages as its deck.pptx has slides`, async () => {
      expect(existsSync(path.join(materials, "deck.pdf"))).toBe(true);
      const pdf = await PDFDocument.load(await readFile(path.join(materials, "deck.pdf")));
      const slides = await slideCount(path.join(pack.dir, pack.manifest.materials.deck!));
      expect(slides).toBeGreaterThan(0);
      expect(pdf.getPageCount()).toBe(slides);
    });

    it(`${pack.manifest.id}: deck-scanned.pdf has no extractable text layer`, async () => {
      expect(existsSync(path.join(materials, "deck-scanned.pdf"))).toBe(true);
      const pdf = await PDFDocument.load(await readFile(path.join(materials, "deck-scanned.pdf")));
      expect(pdf.getPageCount()).toBeGreaterThan(0);
      for (const page of pdf.getPages()) {
        const resources = page.node.Resources();
        const fonts = resources?.get(PDFName.of("Font"));
        const fontDict = fonts ? pdf.context.lookupMaybe(fonts, PDFDict) : undefined;
        expect(fontDict === undefined || fontDict.keys().length === 0).toBe(true);
        const xobjects = resources?.get(PDFName.of("XObject"));
        expect(xobjects).toBeDefined();
      }
    });
  }
});

describe("owner packs", () => {
  async function ownerRoot(): Promise<string> {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "owner-root-"));
    const dir = path.join(tmp, "owner_inputs", "packs", "own-pack");
    await mkdir(dir, { recursive: true });
    for (const name of ["a.pdf", "b.pdf", "c.pdf", "lecture.pdf"]) await writeFile(path.join(dir, name), await makePdf(["hello"]));
    await copyFile(path.join(root, "fixtures", "packs", "mc-quiz", "style.json"), path.join(dir, "style.json"));
    await writeFile(
      path.join(dir, "pack.json"),
      JSON.stringify({
        id: "own-pack",
        split: "owner",
        description: "temporary owner pack",
        covers: ["multiple_choice"],
        sample_subject: "Anything",
        samples: [
          { file: "a.pdf", held_back: false, authoring_tool: "test", pages: 1, words: 1 },
          { file: "b.pdf", held_back: false, authoring_tool: "test", pages: 1, words: 1 },
          { file: "c.pdf", held_back: true, authoring_tool: "test", pages: 1, words: 1 },
        ],
        materials: { subject: "Anything", deck: null, web: null, topic_list: null, pdf_deck: ["lecture.pdf"], scanned_pdf: null },
      }),
    );
    return tmp;
  }

  it("the owner pack loads only with includeOwner", async () => {
    const tmp = await ownerRoot();
    try {
      expect((await loadPacks(tmp, false, false)).map((p) => p.manifest.id)).not.toContain("own-pack");
      expect((await loadPacks(tmp, true, false)).map((p) => p.manifest.id)).not.toContain("own-pack");
      const withOwner = await loadPacks(tmp, false, true);
      expect(withOwner.map((p) => p.manifest.id)).toContain("own-pack");
      expect(withOwner.find((p) => p.manifest.id === "own-pack")!.manifest.split).toBe("owner");
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("an owner pack needs no planted facts or topics.json, but a dev pack still does", async () => {
    const tmp = await ownerRoot();
    try {
      const dir = path.join(tmp, "owner_inputs", "packs", "own-pack");
      const manifest = JSON.parse(await readFile(path.join(dir, "pack.json"), "utf8"));
      expect(PackManifestSchema.safeParse(manifest).success).toBe(true);
      const owner = await loadPack(dir);
      expect(owner.plantedFacts).toEqual([]);
      expect(owner.topics).toEqual([]);

      await writeFile(path.join(dir, "pack.json"), JSON.stringify({ ...manifest, split: "dev" }));
      await expect(loadPack(dir)).rejects.toThrow();
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("schema accepts null deck/web/topic_list and the new PDF forms, and rejects an empty pdf_deck", () => {
    const base = {
      id: "x", split: "dev", description: "d", covers: ["multiple_choice"], sample_subject: "s",
      samples: [
        { file: "a", held_back: false, authoring_tool: "t", pages: 1, words: 1 },
        { file: "b", held_back: true, authoring_tool: "t", pages: 1, words: 1 },
      ],
    };
    const ok = { ...base, materials: { subject: "s", deck: null, web: null, topic_list: null, pdf_deck: ["x.pdf"], scanned_pdf: "y.pdf" } };
    expect(PackManifestSchema.safeParse(ok).success).toBe(true);
    const empty = { ...base, materials: { ...ok.materials, pdf_deck: [] } };
    expect(PackManifestSchema.safeParse(empty).success).toBe(false);
  });

  const cme = path.join(root, "owner_inputs", "packs", "cme295");
  it.skipIf(!existsSync(cme))("cme295 gold: 4 sections of multiple_choice x8 then short_answer x2, 100 points, 90 minutes", async () => {
    const style = StyleProfileSchema.parse(JSON.parse(await readFile(path.join(cme, "style.json"), "utf8")));
    expect(style.sections).toHaveLength(4);
    for (const section of style.sections) {
      expect(typeRuns(section)).toEqual([
        { type: "multiple_choice", count: 8 },
        { type: "short_answer", count: 2 },
      ]);
    }
    expect(style.sections.reduce((t, s) => t + sectionPoints(s), 0)).toBe(100);
    expect(style.total_points.value).toBe(100);
    expect(style.time_limit.minutes).toBe(90);
  });
});
