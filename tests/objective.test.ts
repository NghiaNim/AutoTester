import { describe, expect, it } from "vitest";
import { firstNumber, matchOptionLabel, normalizeAnswer } from "@/lib/grade/objective";

describe("answer matching helpers", () => {
  it("normalizes accepted answers: trims, collapses spaces, folds case unless case-sensitive", () => {
    expect(normalizeAnswer("  Pangaea \n super  continent ", false)).toBe("pangaea super continent");
    expect(normalizeAnswer(" NaCl ", true)).toBe("NaCl");
  });

  it("finds the first number, with signs, decimals, thousands separators and exponents", () => {
    expect(firstNumber("about 19.62 m/s")).toBe(19.62);
    expect(firstNumber("−4.5 °C")).toBe(-4.5);
    expect(firstNumber("1,250 kg")).toBe(1250);
    expect(firstNumber("6.02e23 particles")).toBe(6.02e23);
    expect(firstNumber("no number here")).toBeNull();
  });

  it("reads an option label written in the usual ways", () => {
    const labels = ["A", "B", "C", "D"];
    expect(matchOptionLabel("B", ["A.", "B.", "C."])).toBe("B.");
    expect(matchOptionLabel("(c)", ["(A)", "(B)", "(C)"])).toBe("(C)");
    expect(matchOptionLabel("B", labels)).toBe("B");
    expect(matchOptionLabel("b.", labels)).toBe("B");
    expect(matchOptionLabel("(c)", labels)).toBe("C");
    expect(matchOptionLabel("D) Vacuole", labels)).toBe("D");
    expect(matchOptionLabel("Option A", labels)).toBe("A");
    expect(matchOptionLabel("true", ["True", "False"])).toBe("True");
  });

  it("refuses anything that is not exactly one option on the paper", () => {
    const labels = ["A", "B", "C", "D"];
    expect(matchOptionLabel("E", labels)).toBeNull();
    expect(matchOptionLabel("B and C", labels)).toBeNull();
    expect(matchOptionLabel("B, C", labels)).toBeNull();
    expect(matchOptionLabel("", labels)).toBeNull();
  });
});
