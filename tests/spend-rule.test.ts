import { describe, expect, it } from "vitest";
import { CALL_CONCURRENCY, MIN_JOB_USD, inFlightMargin, jobBudget, minJobBudget } from "@/lib/app/spend-rule";

describe("the shared job budget rule (web and worker)", () => {
  it("a job needs the in-flight margin (4 calls at MAX_CALL_USD) plus $0.05", () => {
    expect(CALL_CONCURRENCY).toBe(4);
    expect(MIN_JOB_USD).toBe(0.05);
    expect(inFlightMargin(0.25)).toBe(1);
    expect(minJobBudget(0.25)).toBe(1.05);
    expect(minJobBudget(0.1)).toBe(0.45);
    expect(minJobBudget(0.1, 2, 0.1)).toBe(0.3);
  });

  it("the budget is the least of the job cap, the row's cap and what is left of the user's cap, in whole cents", () => {
    expect(jobBudget({ jobCapUsd: 2, userCapUsd: 5, spentUsd: 3.5 })).toBe(1.5);
    expect(jobBudget({ jobCapUsd: 2, userCapUsd: 5, spentUsd: 0, rowCapUsd: 1.234 })).toBe(1.23);
    expect(jobBudget({ jobCapUsd: 2, userCapUsd: 5, spentUsd: 6 })).toBe(0);
    expect(jobBudget({ jobCapUsd: 3, userCapUsd: 15, spentUsd: 14.999 })).toBe(0);
  });
});
