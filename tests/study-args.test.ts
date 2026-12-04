import { describe, expect, it } from "vitest";
import { USAGE, UsageError, parseArgs } from "@/lib/study/args";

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
