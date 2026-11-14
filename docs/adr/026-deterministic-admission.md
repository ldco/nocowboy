# ADR-026: Deterministic admission and config-driven pipeline activation

**Status:** Accepted
**Date:** 2026-11-14
**Supersedes:** —
**Related:** ADR-006, ADR-018, ADR-021, ADR-022, ADR-024, ADR-025
**Files:** `config/config.ts`, `roadmap/metadata.ts`, `roadmap/item-pipeline.ts`, `roadmap/auto-merge.ts`, `session/autopilot.ts`, `session/prompt.ts`

## Context

ADR-025 closed the `verify` class of the two-week stall (a feature with no runnable proof was claimed, worked, approved and then refused forever by the merge queue). Two systemic gaps remained, each able to reproduce the stall through a different gate.

**Gap 1 — a hidden fork decided whether the pipeline runs.** `item-pipeline.ts` defined `PIPELINE_PREREQUISITES = ["harness-merge-queue-default","harness-auto-merge-on-pass"]`; `pipelineReadiness` read those two ids from **the project's own roadmap**, and `drive` returned `{ready:false}` when they were not `done`. So the per-item pipeline only ran for roadmaps that happened to contain the harness's own feature ids (the NoCowboy app). Every other project silently fell back to conductor-driven review: one binary, two behaviours, decided by the contents of a foreign roadmap.

**Gap 2 — only `verify` was a deterministic stop.** A stop whose cause is in the roadmap data or the trunk state cannot be fixed by a merge retry. `verify` was already escalated once (ADR-025); `drift` (the trunk moved outside the metadata contract — `mergeStopReason` `auto-merge.ts:466`) still retried and told the conductor to "re-run the reviewer", which cannot fix a trunk that moved.

**Corrected during planning:** `dependency-cycle`, `unknown-status`, `duplicate-id` and malformed `depends_on` are **already** detected by `roadmap/health.ts`, and `session/prompt.ts` pauses the run on `health.errors` before any claim (`:3401` run loop, `:4176` command path). Re-implementing that in `roadmapSummaryFrom` would duplicate the validator, so this ADR does **not** add a cycle/status taxonomy — `health.ts` is the run-level preflight, and `unverifiable` (ADR-025) is the item-level blocker.

## Decision

**D1. Pipeline activation is project config, not roadmap content.**
`nocowboy.json` → `roadmap.pipeline` (boolean, default `true`). New `roadmapPipelineFromConfig(config)` in `roadmap/metadata.ts`, independent of `metadata_paths`/`metadata_generate`. `ItemPipeline.drive` takes `enabled` (the conductor passes the config value); `drive` no longer reads `PIPELINE_PREREQUISITES`. `pipelineReadiness`/`readPipelineReadiness` stay exported as pure utilities (tests), but they are no longer the runtime gate. Default `true` removes the hidden fork: one harness, one behaviour, an explicit opt-out.

**D2. A deterministic merge-stop escalates once and never retries.**
`deterministicStop(reason) = reason === "verify" || reason === "drift"`. `stopRepeats(reason, repeated) = deterministicStop(reason) || repeated`, so a deterministic stop repeats from the FIRST attempt. `escalateMergeStop` files one P1 per (item, error) for both `verify` and `drift`, with a reason-specific cure (drift: restore the stage anchor or move the foreign commits to their own branch; do not reset the worktree, the verdict is still valid). `conflict` (worktree-fixable), `audit` (ADR-024 remediation ladder) and `blocked` (ambiguous) stay non-deterministic: they keep the second-identical-stop signal and go through remediation.

**D3. The health gate precedes claim; no new taxonomy.**
Verified: `readRoadmapHealth` runs at the turn boundary before `poolBatch` and pauses the run on errors, so a roadmap with a cycle/unknown status claims nothing and is reported by `formatRoadmapHealth`. `humanBlockedStop` and the run indicator name `unverifiable` items (ADR-025). No duplicate cycle/status detection is added to `RoadmapSummary`; `ineligible` remains the union already wired through `batch`/`poolBatch`/`planSlots`.

## Consequences

- Behaviour change: the per-item pipeline is ON by default for every project (previously only the NoCowboy app). A project opts out with `roadmap.pipeline: false` in `nocowboy.json`.
- `drift` no longer retries and no longer says "re-run the reviewer"; it names the trunk blocker and a one-time escalation, and reports `repeat: true` from the first stop.
- `RoadmapSummary`/`ineligible` shape is unchanged from ADR-025; no cycle taxonomy was added (health owns it).
- `task-worktree start` stays a warning, not a hard refusal (ADR-025 lesson: admission is the gate; resume and reconciliation keep working).

## Acceptance criteria

1. `nocowboy.json` → `roadmap.pipeline: false` disables `ItemPipeline.drive` (`ready:false`); absent or `true` → enabled; activation does not depend on any `docs/roadmap.json` feature id.
2. A merge-stop with `reason=drift` files exactly one escalation per (item, error) and stops after ONE attempt: `deterministicStop("drift") === true`, `stopRepeats("drift", false) === true`; `stopRepeats("conflict", false) === false`.
3. `escalateMergeStop` handles `verify` and `drift`; returns `false` for `conflict`/`audit`/`blocked`; idempotent by `${id}|${hash(error)}`.
4. The drift drain text no longer instructs "re-run the reviewer"; it names the trunk cause and the one-time escalation.
5. The run pauses on `health.errors` before any claim; a roadmap with a `dependency-cycle` claims nothing and is reported by `formatRoadmapHealth` (no duplication in the summary).
6. `unverifiable` still excludes a feature from `batch`/`planSlots` (ADR-025); resume/reconciliation stay green.
7. `bun run typecheck` clean; touched tests green.

## Verification

- `bun run test test/nocowboy/roadmap/auto-merge-verify-stop.test.ts test/nocowboy/roadmap/metadata.test.ts test/nocowboy/item-pipeline.test.ts test/nocowboy/autopilot.test.ts test/nocowboy/slot-pool.test.ts test/nocowboy/roadmap-merge-queue.test.ts test/nocowboy/auto-merge-on-pass.test.ts test/nocowboy/roadmap/roadmap-task-link.test.ts test/nocowboy/config-validation.test.ts test/nocowboy/config-single-source.test.ts test/nocowboy/task-worktree.test.ts test/nocowboy/roadmap-lifecycle.e2e.test.ts`
- `bun run typecheck` (packages/opencode)
