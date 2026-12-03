import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fillPrompt, loadPrompt } from "@/lib/prompts/load";
import { StyleProfileDraftSchema, StyleProfileSchema } from "@/lib/schemas";
import { mapLimit } from "@/lib/utils/concurrency";
import { seededRandom, shortHash } from "@/lib/utils/hash";

describe("prompt files", () => {
  it("loads a versioned prompt and names its version", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "prompts-"));
    await writeFile(path.join(dir, "extract-style.v2.md"), "Extract the style.");
    const prompt = await loadPrompt("extract-style", 2, dir);
    expect(prompt).toEqual({ version: "extract-style.v2", text: "Extract the style." });
  });

  it("names the missing file", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "prompts-"));
    await expect(loadPrompt("nope", 1, dir)).rejects.toThrow(/nope\.v1\.md/);
  });

  it("fills every placeholder and refuses to leave one empty", () => {
    expect(fillPrompt("a {{x}} b {{x}}", { x: "1" })).toBe("a 1 b 1");
    expect(() => fillPrompt("{{y}} and {{z}}", { y: "ok" })).toThrow(/z/);
  });
});

describe("mapLimit", () => {
  it("keeps input order and never exceeds the limit", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const results = await mapLimit([30, 10, 20, 5], 2, async (ms, i) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, ms));
      inFlight -= 1;
      return `${i}:${ms}`;
    });
    expect(results).toEqual(["0:30", "1:10", "2:20", "3:5"]);
    expect(maxInFlight).toBe(2);
  });

  it("rejects when one item fails", async () => {
    await expect(mapLimit([1, 2], 2, async (n) => {
      if (n === 2) throw new Error("boom");
      return n;
    })).rejects.toThrow("boom");
  });
});

describe("hash helpers", () => {
  it("repeats a seeded sequence and changes it with the seed", () => {
    const a = seededRandom("s");
    const b = seededRandom("s");
    const c = seededRandom("t");
    const first = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(first);
    expect([c(), c(), c()]).not.toEqual(first);
    for (const n of first) expect(n >= 0 && n < 1).toBe(true);
  });

  it("gives a short stable hex hash", () => {
    expect(shortHash({ a: 1 })).toMatch(/^[0-9a-f]{12}$/);
    expect(shortHash({ a: 1 })).toBe(shortHash({ a: 1 }));
    expect(shortHash({ a: 2 })).not.toBe(shortHash({ a: 1 }));
    expect(shortHash("x", 8)).toHaveLength(8);
  });
});

describe("style profile draft", () => {
  const draft = {
    schema_version: 2,
    name: "Quiz",
    general_instructions: "",
    time_limit: { minutes: 20, provenance: "stated" },
    total_points: { value: 99, provenance: "estimated" },
    sections: [{ id: "s1", basis: "format", title_template: "", instructions: "", questions: [{ type: "multiple_choice", points: 1, parts: null }, { type: "multiple_choice", points: 1, parts: null }] }],
    question_types: [
      {
        question_type: "multiple_choice",
        stem_words: { min: 5, max: 20 },
        options: { count: 2, labels: ["A", "B"] },
        sub_parts: null,
        answer_space: { kind: "mark_option", lines: 0 },
        show_work: false,
      },
    ],
    difficulty_mix: { recall: 1, apply: 0, analyze: 0 },
    voice_notes: [],
    exemplars: [],
    layout: { paper_size: "letter", columns: 1, numbering: "continuous", number_format: "1.", points_placement: "none", part_points: "none" },
    not_reproduced: [],
    disagreements: [],
    source_samples: [],
  };

  it("accepts a total the final profile would reject, so code can fix it", () => {
    expect(StyleProfileDraftSchema.safeParse(draft).success).toBe(true);
    expect(StyleProfileSchema.safeParse(draft).success).toBe(false);
  });
});
