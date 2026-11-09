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

## Baseline and rollout

The module is intentionally library-only until the workflow item wires it into
the audit command. Nothing in production imports it yet, so the graph audit sees
its exports as dead and its helpers as unreachable. The 17 resulting entries (15
`graph/dead-exports`, 2 `graph/unreachable-symbols`) are recorded in
`scripts/audit-baseline.json` as accepted legacy: the baseline was merged by id,
preserving every existing entry, including the `packaging/mcp-servers/**`
entries that a clean worktree cannot see. The baseline now holds 1684 entries.
When the workflow item consumes the module, those 17 entries disappear from the
audit and should be removed from the baseline then.

## Evidence

- `bun run typecheck` — green.
- `bun scripts/graph-audit.ts` — 0 new findings, exit 0 (1684 baseline entries).
- `bun run --cwd packages/opencode test nocowboy/audit` — 24 files, 24 passed, 0 failed.
- `bun run --cwd packages/opencode test nocowboy/audit/semantic` — 3 files, 3 passed.
- Raw gate: `cd packages/opencode && bun test test/nocowboy/audit/semantic/semantic.test.ts --preload ./test/preload.ts --conditions=browser --timeout 120000` — 21 pass, exit 0.

## Acceptance criteria coverage

| AC | Test |
| --- | --- |
| Graph slice + zone findings; no whole file contents (critical) | `semantic.test.ts` — builds a real AST graph from fixture files containing a sentinel and asserts the prompt never contains it. |
| Validator rejects missing/empty/whitespace evidence, missing or invalid `file:line`, missing repro, and non-hypothesis confidence | `semantic.test.ts` — one test per branch. |
| Coverage ledger lists checked and unchecked subsystems | `semantic.test.ts`, `ledger.test.ts`. |
| Prompt carries `language` and pack idioms; key sections pinned | `prompt.test.ts`, `semantic.test.ts`. |
| One subsystem returns schema-valid findings or explicit clean | `semantic.test.ts` — `isAuditFinding` on findings, `status: "clean"` on empty. |
| `unknown` language is unchecked, not clean | `semantic.test.ts` — asserts the agent is never called. |
| Typecheck, targeted tests, graph audit and full audit suite green | Evidence above. |

## Re-verification after audit #2 (2026-11-09)

Audit #2 re-opened this feature with `exit: 1` and **zero tests executed**. The
failure was in the gate, not in the feature: the verifier ran
`bun test 'packages/opencode/test/nocowboy/audit/semantic/semantic.test.ts'`
with the repository root as cwd. The root `bunfig.toml` pins
`[test] root = "./do-not-run-tests-from-root"`, so bun refused to scan:

```
Failed to scan non-existent root directory for tests: ".../do-not-run-tests-from-root"
```

No assertion ran and no source line changed. The fix is merged on the trunk:
`verify.ts` now runs test directives with their package as cwd
(`e50fc996fb fix(roadmap): run test directives with the package as cwd`), and a
directive spells that cwd explicitly as `cd packages/opencode && bun test <path>`.
Re-running the same tests from a fresh worktree reproduces them green, so this
document records the corrected evidence rather than a new implementation.

### Environment

The worktree is fresh (no `node_modules`, no built workspace packages), so the
reproduction installs and builds the workspace dependency before measuring:

- `bun install --frozen-lockfile` — 2694 packages installed, lockfile unchanged.
- `cd packages/nutausik && bun run build` — exit 0; `@nocowboy/nutausik/mcp`
  types resolve from `packages/nutausik/dist`, which is not committed.
- `git status --short` — empty before the doc change.

### Verify directives

All three `cmd` directives, run from the repository root exactly as written:

| Directive | Result |
| --- | --- |
| `cd packages/opencode && bun test test/nocowboy/audit/semantic/semantic.test.ts` | 21 pass, 0 fail, 105 `expect()` calls, exit 0 |
| `cd packages/opencode && bun test test/nocowboy/audit/semantic/prompt.test.ts` | 4 pass, 0 fail, 32 `expect()` calls, exit 0 |
| `cd packages/opencode && bun test test/nocowboy/audit/semantic/ledger.test.ts` | 4 pass, 0 fail, 11 `expect()` calls, exit 0 |

All six `file` directives exist:

```
OK packages/opencode/src/nocowboy/audit/semantic/slice.ts
OK packages/opencode/src/nocowboy/audit/semantic/prompt.ts
OK packages/opencode/src/nocowboy/audit/semantic/runner.ts
OK packages/opencode/src/nocowboy/audit/semantic/validator.ts
OK packages/opencode/src/nocowboy/audit/semantic/ledger.ts
OK docs/features/audit-semantic-subsystems.md
```

### Typecheck and neighbouring suites

- `cd packages/opencode && bun run typecheck` (`tsgo --noEmit`) — exit 0.
- `cd packages/opencode && bun run test nocowboy/audit/semantic` — 5 files, 5
  passed, 0 failed, 0 flaky (includes the `corpus.test.ts` and `live.test.ts`
  that also consume this module).
- `cd packages/opencode && bun run test nocowboy/audit` — 68 files, 68 passed, 0
  failed, 0 flaky (the run is ~90 s here; wall-clock is environment-dependent,
  the file/pass/fail counts are the evidence).

### AC → assertion

| AC | Implementation | Assertion |
| --- | --- | --- |
| Agent input is a graph slice plus zone findings; whole files are not sent (critical) | `slice.ts:116` builds symbols/calls/imports from `GraphSnapshot`; `slice.ts:145` keeps only non-semantic findings inside the zone; `slice.ts:117` drops ignored dirs. Source text arrives only as the bounded, redacted `ContextBundle` (`audit/context/types.ts:91` — 24000 bytes, 24 snippets, 120 lines/snippet). | `semantic.test.ts:139` builds a real AST graph from fixture files; `:168` `expect(prompt).not.toContain(SOURCE_SENTINEL)`; `:169` `expect(prompt).toContain(SOURCE_LINE)`; `:170` `expect(prompt).toContain("[REDACTED:credential]")`; `:172` the deterministic zone finding is present. |
| Validator drops a finding without evidence, `file:line` or repro | `validator.ts:101` file, `:110` 1-based integer line, `:113` non-empty evidence, `:116` repro, `:120` confidence must be `hypothesis`. | `semantic.test.ts:225` (missing evidence), `:231` (`[]`, `[""]`, `["   "]`), `:239` (`0`, `-1`, `1.5`, `"7"`), `:253` (missing file *and* missing line both mention `file:line`), `:263` (blank repro), `:269` (outside zone). |
| Coverage ledger lists checked and unchecked subsystems | `ledger.ts:89` `renderSemanticCoverage` renders both blocks — `:94` writes `checked:`, `:105` writes `unchecked:`; `SemanticCoverageLedger.record` at `ledger.ts:74` records incrementally, `coverage()` at `:79`. | `semantic.test.ts:372` asserts `checked: ["src/core"]`, `unchecked: ["legacy"]` and both rendered lines; `ledger.test.ts:47-56` aggregates checked/unchecked totals (assertions `:52-55`); `ledger.test.ts:58-67` a retry replaces the entry instead of duplicating it (assertions `:64-66`). |
| Prompt carries `language` and pack idioms; key sections pinned | `prompt.ts:34` exported section table, `:132` language line, `:156` pack idioms. | `prompt.test.ts:25` iterates *every* section; `:31` ``language: `python` (Python)`` plus both idioms; `:38` output fields and the discard rule; `:47` empty slice sections render `none`; `semantic.test.ts:216` ``language: `typescript` ``. |
| One subsystem run yields schema findings or an explicit clean | `runner.ts:188` dedupes valid findings plus injection findings, `:192` `status: findings \| clean`. | `semantic.test.ts:292` clean with `checked: true`, `reason: ""`; `:304` one valid claim survives `isAuditFinding` as `detector: "semantic"`, `confidence: "hypothesis"` while the repro-less claim lands in `rejected`. |
| `unknown` language is unchecked, never clean | `runner.ts:147` returns `unchecked` before the agent call. | `semantic.test.ts:318` `status: "unchecked"`, `checked: false`, `reason: "unknown-language"`, and `forbidden.state.called === false`; `:349` covers a language without a pack (`unsupported-language`); `:336` malformed output and `:357` a thrown agent error are also `unchecked`. |
| Typecheck and targeted tests green | — | Exit codes above. |

No source change was required: every AC is already asserted by the listed tests,
and the only failure was the gate's cwd. The implementation and its tests are
byte-identical to what audit #2 inspected.
