Read `AGENTS.md`, `PROGRESS.md`, `DECISIONS.md` and `evals/SCOREBOARD.md` at the start of every session. The build spec is `Mock test app build prompt.md`.

## Commands

Checked on 2026-12-03. There is no CI workflow in this repo; everything runs locally.

| Purpose | Command |
| --- | --- |
| One test file | `npx vitest run tests/<name>.test.ts` |
| One test by name | `npx vitest run tests/<name>.test.ts -t "<test name>"` |
| Regression suite (deterministic, no model calls) | `npm test`, then `npm run typecheck` and `npm run lint` |
| One eval (real model calls, costs money) | `npm run eval -- E<n>` (`--fresh` ignores the call cache) |
| Every eval gate (rewrites `evals/SCOREBOARD.md`) | `npm run eval:all` |

Tests are vitest files in `tests/**/*.test.ts`; model calls in them go through the scripted fake in `tests/helpers/fake-llm.ts`. Evals live in `evals/` and call real models. The eval commands were not run when this table was written. Never start a paid eval run that could pass the build spec's spend cap without the owner's approval.

## How to build a feature or fix a bug

One process for every change. Acceptance checks are vitest tests for deterministic behaviour and evals for model-backed behaviour; the build spec's "evals before features" is the same rule.

1. **Pin the behaviour.** Read the spec or issue and write down what must be observably true when the work is done. Resolve ambiguities that would change that behaviour before writing code or tests; ask the owner when only they can answer.
2. **Split the work.** The main agent orchestrates and owns implementation, integration and verification. Reuse existing tests and evals that already cover the behaviour. When new coverage is needed and the behaviour is clear, give one subagent the spec and ownership of the relevant test and eval files to write the acceptance checks. Meanwhile the main agent inspects the code and implements in other files (or dispatches implementer subagents task by task) if the interface is agreed. If the interface is still open, explore the implementation and draft test cases in parallel, then agree the interface before either side goes further.
3. **Red, then green.** Run the new checks against the pre-change code when practical and confirm they fail for the expected reason. Then run them against the implementation, fix from the output and rerun without waiting for another prompt. Keep the acceptance criteria fixed unless the owner approves a change; the build spec's "Rules that protect the evals" also apply. The test runner is the source of pass/fail.
4. **Review.** For a substantial change, ask a read-only subagent to compare the finished diff and test coverage with the spec. Address concrete findings, then run the regression suite before finishing.
5. **Report.** Say what changed, which commands ran and their results, and what remains unverified. Flag decisions or blockers that need the owner.

Every subagent uses the superpowers skills that fit its job, such as `superpowers:test-driven-development` when writing code, `superpowers:systematic-debugging` for a failure and `superpowers:verification-before-completion` before reporting done. Say so in each subagent's prompt.

Keep it proportional: a one-line fix needs a targeted test and the regression suite, not a review subagent.
