# ADR-028: Turn decomposition and a structure gate that refuses growth

- **Status:** Accepted (2026-11-15)
- **Context:** the 200-line rule existed but no file could fail it, and one file became the turn

## Problem

Two facts, both measured on 2026-11-15:

1. The structure rule never fired on growth. A finding identity is
   `stableFindingId({language, ruleId, path, symbol})` (`audit/finding.ts`); the magnitude
   (lines, complexity) is not part of it. `AuditBaselineEntry` stored only `{id, ruleId, path}`,
   and `compareFindings` matched by id alone. A file accepted once at 201 lines was accepted
   forever: `session/prompt.ts` grew past 5000 lines with an unchanged id and every gate stayed
   green.
2. The rule was not in any lane. `scripts/audit-ci.ts` (the pre-commit and CI entry point) did
   not mention structure at all; `scripts/quality-ratchet.ts` covers count-based rules only;
   `bun scripts/structure-audit.ts` reported 1803 findings and 500 new against the baseline.

The same construction caused the 2026-11-14 stall: `session/prompt.ts` (5307 lines, 66
`nocowboy_change` blocks, 76 edits in 14 days) runs, inside one turn and before the model is
called, `staleBuildStop`, `TaskWorktree.reconcile`, the merge queue with pre-merge verify and
`ItemPipeline.drive`. In the PM4 log `2026-11-14T214922.log` verify `pnpm run test:unit` ran
327062 ms; no LLM call was started in that window, no worker was spawned, and the turn showed
no progress.

## Decision

### Gate: identity names the defect, value names its size

- `AuditFinding.value?: number` (optional, additive; the JSON schema, the runtime guard and
  `mergeFindings` take the max). Structure rules fill it: lines for `structure/file-length`,
  lines for `structure/function-length`, decision points for `structure/cyclomatic-complexity`.
- `AuditBaselineEntry.value?: number`. `createBaseline` records it, `parseBaseline` preserves it.
- `compareFindings`: unknown id, or `finding.value > entry.value`, is a regression; equality and
  shrinkage are accepted. A metric-bearing finding whose entry has no recorded value is a
  regression too, so a pre-value baseline must be rebuilt instead of silently accepting growth.
- `AUDIT_BASELINE_VERSION` stays 1. The field is additive and optional; bumping the shared
  version would force a rewrite of four unrelated baselines (graph, workflow, boundary, assets)
  with no schema gain and a real risk of dropping entries in a partial tree.

### Lanes: one comparison, two scopes

- `audit/structure-gate.ts` runs the scan and the comparison. `runStructureLane` resolves the
  selection: the diff lane reads changed paths (staged, base ref, explicit list), the full lane
  reads `listAuditSourceFiles`.
- `scripts/audit-ci.ts` runs the structure gate before the merge gate, so the pre-commit hook and
  both CI jobs enforce it without a new hook line. Exit 0 clean, 1 regression, 2 cannot run.
- `scripts/quality-ratchet.ts` is deliberately not extended: it counts findings over source
  directories, while this gate compares magnitudes per path. Wiring both would double the
  pre-commit scan for the same rule.

### Scope: generated code is not hand-written code

`declaresGeneratedSource(source)` reads the file head for `@generated`, `auto-generated` or
`do not edit`. `scanStructurePaths` skips such files. This removed the 71726-line
`packages/core/src/models-snapshot.js` from the metric without renaming it, and removed its stale
baseline entry.

### Turn: gates stay out of the first model step

- A gate does not block the first LLM call of a turn. Drain work (stale check, reconcile, merge
  queue, pre-merge verify, item pipeline) moves out of the loop body into `TurnBoundary` and
  either runs after the first step or in a visible, bounded background path.
- Goal judging and continuation move into `TurnEnd`.
- Handoff parsing, chain guard and routing live in `session/router.ts`; tool resolution and
  deadline wrappers live in `nocowboy/session/tool-runtime.ts`.
- Progress is visible: a merge or verify in flight emits a session text part with the command and
  a heartbeat, so minutes of work never read as a hang.

## Phases

| Phase | Scope | Acceptance |
|---|---|---|
| 0 | value-based no-grow gate, generated scope, audit-ci lane, baseline rebuilt | growth exits 1, unchanged exits 0, full lane clean, tests green |
| 1 | `TurnBoundary.drain` out of `prompt.ts`, non-blocking with visible progress | first LLM call within 2 s while verify runs |
| 2 | `TurnEnd.judge` out of `prompt.ts` | goal/roadmap completion tests green |
| 3 | handoff loop/chain guard into `router.ts` | router and handoff tests green |
| 4 | `resolveTools` and deadline wrappers into `tool-runtime.ts` | tool deadline tests green |
| 5 | `task-worktree.ts` split (`finishInternal` 842 lines) | no function over 80 lines, facade under 200 |
| 6 | `roadmap/audit.ts`, `session/autopilot.ts`, `audit/release-report.ts` | module tests green, values fall |
| 7 | TUI `routes/session/index.tsx`, `component/prompt/index.tsx`, `i18n-catalog.ts` | module tests green, values fall |

Ordering rule: the gate lands first, so every later phase has an objective number that must go
down and cannot rise again.

## Completion

- `session/prompt.ts` under 500 lines, `finishInternal` under 80.
- Structure audit green, enforced in pre-commit and CI.
- A turn starts its first LLM call within 2 s while verify is running, and the verify progress is
  visible in the session.
- `bun run typecheck` exits 0; touched suites are green.

## Consequences

The gate can now block work, which is the point: a commit that adds a line to an accepted file
fails until the file is split or the baseline is deliberately rebuilt with a reason. This makes
decomposition mandatory instead of advisory, which is the failure this ADR exists to end.
