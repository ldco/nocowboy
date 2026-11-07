# Semantic LLM audit over knowledge-graph slices

> Roadmap id: `audit-semantic-subsystems` — status is tracked in `docs/roadmap.json`.

## Scope

The deterministic audit proves what rules can prove. This stage adds the second
pass: an LLM agent looks for defects rules cannot prove — broken logic, races,
wrong conditions and violated invariants — one subsystem at a time, without
re-reading the repository.

The agent input is a bounded knowledge-graph slice, not source files:

- symbols, call edges and import edges from the subsystem's zone;
- the deterministic findings already reported in that zone;
- the language id, idioms and typical defects from the language pack.

## Modules

| File | Responsibility |
| --- | --- |
| `packages/opencode/src/nocowboy/audit/semantic/slice.ts` | Builds the bounded slice (symbols/calls/imports + zone findings). Never reads filesystem or file contents. Excludes `.nocowboy/`, dependencies and build output; caps symbols/edges. |
| `packages/opencode/src/nocowboy/audit/semantic/prompt.ts` | Language-aware prompt contract: semantic defect classes only, style/formatting forbidden, deterministic findings listed as already-reported, output schema pinned. |
| `packages/opencode/src/nocowboy/audit/semantic/validator.ts` | Trust-boundary validation of model JSON: requires `claim`, `evidence`, `file:line`, `repro` and `confidence`; converts a valid claim to an `AuditFinding` with `detector: "semantic"` and `confidence: "hypothesis"`. |
| `packages/opencode/src/nocowboy/audit/semantic/runner.ts` | Runs one subsystem through an injected `SemanticAgent`. Returns `findings` or an explicit `clean` result; `unknown` language and missing packs are `unchecked`. |
| `packages/opencode/src/nocowboy/audit/semantic/ledger.ts` | Coverage ledger listing checked and unchecked subsystems, with finding/rejection counts. |

## Contract

- The prompt is built from graph metadata, the language pack and deterministic
  findings. Whole file contents are never read and never embedded.
- A semantic claim without `evidence`, `file:line` or `repro` is discarded with
  every problem recorded in `rejected`.
- Semantic findings are hypotheses until the adversarial verifier
  (`audit/verify/verifier.ts`) confirms them.
- `unknown` language or a missing language pack never reaches the agent and is
  recorded as `unchecked`, never `clean`.
- The runner takes a `SemanticAgent`; tests inject a fake, so no test performs a
  real model or network call.

## Evidence

- `bun run typecheck` — green.
- `bun run --cwd packages/opencode test nocowboy/audit/semantic` — 3 files, 3 passed.
- Raw gate: `cd packages/opencode && bun test test/nocowboy/audit/semantic/semantic.test.ts --preload ./test/preload.ts --conditions=browser --timeout 120000` — 15 pass, exit 0.

## Acceptance criteria coverage

| AC | Test |
| --- | --- |
| Graph slice + zone findings; no whole file contents (critical) | `semantic.test.ts` — builds a real AST graph from fixture files containing a sentinel and asserts the prompt never contains it. |
| Validator rejects missing evidence / `file:line` / repro | `semantic.test.ts` — one test per missing field. |
| Coverage ledger lists checked and unchecked subsystems | `semantic.test.ts`, `ledger.test.ts`. |
| Prompt carries `language` and pack idioms; key sections pinned | `prompt.test.ts`, `semantic.test.ts`. |
| One subsystem returns schema-valid findings or explicit clean | `semantic.test.ts` — `isAuditFinding` on findings, `status: "clean"` on empty. |
| `unknown` language is unchecked, not clean | `semantic.test.ts` — asserts the agent is never called. |
| Typecheck and targeted tests green | Evidence above. |
