import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { extractStyle } from "@/lib/pipeline";
import { StyleProfileSchema } from "@/lib/schemas";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";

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
    expect(request.prompt_version).toBe("extract-style.v1");
    const text = llm.textOf(request);
    expect(text).toContain("Sample 1: quiz-3-cell-structure.docx");
    expect(text).toContain("Sample 2: quiz-4-membranes.docx");
    expect(text).toContain("1. Which organelle is the primary site of ATP production in eukaryotic cells?");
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

  it("says PDF samples are not supported yet", async () => {
    const result = await extractStyle([{ name: "midterm.pdf", mime: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) }], fakeDeps(fakeLlm({})));
    expect(result).toMatchObject({ status: 415 });
    expect(result.error).toMatch(/PDF samples are not supported yet/);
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
    const llm = fakeLlm({ style_profile: { ...gold, sections: [{ ...gold.sections[0], question_type: "essay" }] } });
    const result = await extractStyle([await docx("quiz-3-cell-structure.docx")], fakeDeps(llm));
    expect(result).toMatchObject({ status: 502 });
    expect(result.error).toMatch(/question_types does not describe it/);
  });
});
