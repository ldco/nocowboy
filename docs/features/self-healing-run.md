# Self-healing run (ADR-024)

**Status:** implemented
**ADR:** `docs/adr/024-self-healing-run.md`
**Spec:** `.nocowboy/specs/self-healing-run.md`

## What it does

A failed completion audit no longer collapses every cause into "blocked for a
human after three tries". The failure is classified and the run keeps moving:

| Cause | Kind | What happens |
|---|---|---|
| test/build/type/grep failure | machine | attempt 1 rework → attempt 2 diagnose first → attempt 3 re-verify only → `P1` escalation with the trail |
| missing credential/secret | human | `P0` on the first attach; no worktree, no retry |
| release/publish/destructive/external access | human | `P0` on the first attach |
| product/owner decision | human | `P0` on the first attach |
| interrupted audit, no verdict | machine | retry machinery (HEAD-keyed); no escalation on a timeout |

`blocked` now means one thing: **escalated, awaiting a human.** While every
remaining blocker is escalated, the batch selector keeps starting ready work
(`autopilot.batch`), so one human-blocked item cannot freeze the roadmap. When
nothing machine-workable is left, the run ends `human-blocked` with the item ids
and a visible toast instead of spinning to the turn budget or claiming "done".

## Data

`docs/roadmap.json` rows gain optional fields under `remediation`:

- `kind: "machine" | "human"` (set by `planRemediation`);
- `strategy: RemediationAgent[]` (the ladder that attempt actually ran);
- `escalation_pending: { kind, severity, at, attempts? }` — written by
  `archive.ts` when the item blocks;
- `escalated_at` / `escalation_id` — stamped by `audit.ts` after the
  `nutausik_escalate` call, which is what makes the next wave silent.

## Files

- `roadmap/remediation.ts` — `BlockKind`, `classifyBlockKind`, `HUMAN_CAUSES`,
  `remediationStrategy`, per-attempt `remediationSteps`, escalation markers.
- `roadmap/archive.ts` — marks `escalation_pending`; an escalated row is
  terminal until a human re-arms it (a later wave cannot bump its attempts).
- `roadmap/audit.ts` — `escalateRemediationPending` files the escalation once
  and stamps the row.
- `session/autopilot.ts` — `RoadmapSummary.escalated`, `humanBlockedStop`,
  escalated-aware `batch` and `blockedInstruction`.
- `session/prompt.ts` — ends a run `human-blocked` with a visible summary.

## Verification

```bash
cd packages/opencode
bun test test/nocowboy/remediation.test.ts test/nocowboy/archive.test.ts \
  test/nocowboy/autopilot.test.ts test/nocowboy/roadmap-escalation.test.ts
bun run typecheck
bun run test
```

## Constraints kept

- `MAX_ATTEMPTS` stays 3 and `MAX_ROUTE_HOPS` stays 8.
- A repair that only changes a test or a baseline is still rejected at merge;
  the loop counts it as a failed attempt.
- Roadmap fields are additive and optional; no migration, no schema bump.
