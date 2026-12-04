import path from "node:path";
import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { USAGE, UsageError, parseArgs, readSpendCap, userPath } from "@/lib/study/args";

const bad = (argv: string[], message: RegExp) => {
  expect(() => parseArgs(argv)).toThrow(UsageError);
  expect(() => parseArgs(argv)).toThrow(message);
};

describe("study command line", () => {
  it("rejects bad input with a plain message", () => {
    bad(["bake", "course"], /unknown command "bake"/);
    bad([], /no command given/);
    bad(["prep"], /needs the course folder/);
    bad(["key", "course", "one"], /mock number needs a whole number above 0, got "one"/);
    bad(["key", "course"], /needs the mock number/);
    bad(["grade", "course"], /needs the mock number and the photos/);
    bad(["grade", "course", "1"], /needs the photos/);
    bad(["prep", "course", "--bogus"], /unknown option --bogus/);
    bad(["exam", "course", "--questions"], /--questions needs a whole number above 0, got nothing/);
    bad(["exam", "course", "--redo"], /--redo only applies to prep/);
  });

  it("has usage text naming every command", () => {
    for (const c of ["prep", "exam", "key", "grade"]) expect(USAGE).toContain(`npm run study -- ${c}`);
  });

  it("reads a valid exam command", () => {
    expect(parseArgs(["exam", "my-course", "--questions", "10", "--minutes", "60"])).toMatchObject({ command: "exam", course: "my-course", questions: 10, minutes: 60, redo: false });
    expect(parseArgs(["key", "my-course", "2"])).toMatchObject({ command: "key", n: 2 });
    expect(parseArgs(["grade", "my-course", "2", "a.jpg", "b.heic"])).toMatchObject({ command: "grade", n: 2, uploads: ["a.jpg", "b.heic"] });
    expect(parseArgs(["prep", "my-course", "--redo"])).toMatchObject({ command: "prep", redo: true });
  });
});

describe("userPath", () => {
  const repo = path.join(path.sep, "repo");
  const shell = path.join(path.sep, "home", "me", "classes");
  it("resolves a relative path against the shell's folder that npm passes as INIT_CWD", () => {
    expect(userPath("my-course", { INIT_CWD: shell }, repo)).toBe(path.join(shell, "my-course"));
    expect(userPath(path.join("photos", "p1.jpg"), { INIT_CWD: shell }, repo)).toBe(path.join(shell, "photos", "p1.jpg"));
  });

  it("falls back to the working folder without INIT_CWD, and keeps an absolute path", () => {
    expect(userPath("my-course", {}, repo)).toBe(path.join(repo, "my-course"));
    const absolute = path.join(path.sep, "data", "course");
    expect(userPath(absolute, { INIT_CWD: shell }, repo)).toBe(absolute);
  });
});

describe("prep --fresh", () => {
  it("is accepted by prep, parsed, and listed in the usage", () => {
    expect(parseArgs(["prep", "course", "--fresh"])).toMatchObject({ command: "prep", fresh: true });
    expect(parseArgs(["prep", "course"]).fresh).toBe(false);
    expect(USAGE).toMatch(/prep <course folder> \[--redo\] \[--fresh\]/);
  });
});

describe("readSpendCap", () => {
  it("reads STUDY_SPEND_CAP_USD from .env.local before the default applies, and refuses a bad value", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "cap-"));
    const saved = process.env.STUDY_SPEND_CAP_USD;
    try {
      delete process.env.STUDY_SPEND_CAP_USD;
      expect(readSpendCap(root)).toEqual({ data: 10, error: null });
      await writeFile(path.join(root, ".env.local"), "STUDY_SPEND_CAP_USD=3.5\n");
      expect(readSpendCap(root)).toEqual({ data: 3.5, error: null });
      delete process.env.STUDY_SPEND_CAP_USD;
      await writeFile(path.join(root, ".env.local"), "STUDY_SPEND_CAP_USD=abc\n");
      expect(readSpendCap(root).error).toMatch(/STUDY_SPEND_CAP_USD must be a positive number of dollars, got "abc"/);
    } finally {
      if (saved === undefined) delete process.env.STUDY_SPEND_CAP_USD;
      else process.env.STUDY_SPEND_CAP_USD = saved;
      await rm(root, { recursive: true, force: true });
    }
  });
});
