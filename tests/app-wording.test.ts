import { describe, expect, it } from "vitest";
import { APP_RETRY, appWording } from "@/lib/study/app-wording";

// The two failures the live run showed, word for word.
const PREP = "materials.json: lecture-deck.pdf: pages 1–10 could not be read: Model service error (400): Bad Request. Fix the lecture files listed in course.json and rerun prep.";
const EXAM =
  "mock 1: question 1: the writer call failed: Model service error (400): Bad Request; question 2: the writer call failed: Model service error (400): Bad Request. Rerun `npm run study -- exam <course folder>` to retry the failed questions; it keeps mock 1's number.";

describe("app wording for command failures", () => {
  it("is the retry sentence the app shows", () => {
    expect(APP_RETRY).toBe("Try again; answers already paid for are reused.");
  });

  it("replaces a trailing CLI instruction with the app's retry sentence and keeps the reason", () => {
    expect(appWording(EXAM)).toBe("mock 1: question 1: the writer call failed: Model service error (400): Bad Request; question 2: the writer call failed: Model service error (400): Bad Request. Try again; answers already paid for are reused.");
    expect(appWording(PREP)).toBe("materials.json: lecture-deck.pdf: pages 1–10 could not be read: Model service error (400): Bad Request. Try again; answers already paid for are reused.");
  });

  it("rewrites the other command hints too, and never mentions npm, course.json or rerun", () => {
    for (const e of [
      "mock 2: key.pdf could not be made: boom. Rerun `npm run study -- key <course folder> 2`.",
      "mock 2: grading failed. Rerun the same command; answers already paid for are cached.",
      "x.pdf: pages 1–3 could not be read: missing page(s) 2; the reader's failing answers are cached, so cached answers replay on a rerun. Rerun with `npm run study -- prep <course folder> --fresh`; --fresh reads every file prep reads again, about the cost of the first prep.",
      "prep stopped unexpectedly: disk full. Run it again; answers already paid for are cached.",
    ]) {
      const out = appWording(e);
      expect(out).not.toMatch(/npm run|course\.json|Rerun|Run it again|--fresh/);
      expect(out.endsWith(APP_RETRY)).toBe(true);
    }
  });

  it("leaves a message with no CLI instruction as it is", () => {
    expect(appWording("mock 1 does not exist. Make it first.")).toBe("mock 1 does not exist. Make it first.");
    expect(appWording("Spend cap reached: $3.00 of $3.00")).toBe("Spend cap reached: $3.00 of $3.00");
  });
});
