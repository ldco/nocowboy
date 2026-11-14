# ADR-025: A feature without a runnable verify directive is unmergeable — the harness must not spend work on it

**Status:** Accepted
**Date:** 2026-11-14
**Supersedes:** —
**Related:** ADR-006 (autopilot continuation), ADR-021 (always-refill slot pool), ADR-024 (blocker classification/escalation)
**Files:** `packages/opencode/src/nocowboy/roadmap/{verify,backlog-import,backlog-verify,slot-pool,auto-merge,task-worktree}.ts`, `packages/opencode/src/nocowboy/session/autopilot.ts`, `packages/opencode/src/cli/cmd/roadmap.ts`

## Context

PM4, run 2026-11-14 13:41 MSK: a batch of 8 items was claimed (`slot-pool.json`, `width: 8`). 2h22m later the run had produced 3 commits and **0 merges**. `ops-03-backup-retention-false-failure` was reviewer-APPROVED (`proof.json` verdict `APPROVED`, all 4 AC `pass`), yet the merge queue refused it four times with `stopped reason=verify` — "has no verify directives (verify is not an array)" (`merge-events.json`, `merge-stop-streak.json` count=4). Root facts:

1. **The gate is fail-closed everywhere.** `compileVerify` (`verify.ts:120-134`) refuses a feature with no `verify` array; `merge-queue.ts:311` refuses the whole stack; `task-worktree.ts:2038` refuses `finish`; `audit.ts:1029` + `audit-scope.ts:82-86` score an unverifiable real merge as a failure and reopen it. There is no bypass: an unverifiable feature is dead by construction.
2. **The importer dropped the proof.** `mergeBacklogEntries` built the feature from `id/title/status/version/notes/source` — no `verify`. The ticket body (including its `## Verification`/`## Проверка` section) was preserved verbatim in `notes`, but never extracted.
3. **The claim path never checked.** Admission = `batch(summary, width)` → `firstTouchWindow` → `planSlots` fill loop, which re-checked `depends_on` "defense in depth" but never `verify`. `roadmapSummaryFrom` mapped each feature to a scheduling row and dropped `verify`.
4. **Start warned instead of refusing.** `task-worktree.ts:959-967` pushed a warning "finish will refuse the merge" and proceeded — and its advice ("add verify to docs/roadmap.json") contradicted `backlog-human-import-only`.
5. **The repeat stop was prose.** `noteStop` marked `repeat` on the second identical stop; the drain text said "escalate to the human", but nothing filed an escalation, so the conductor retried the merge four times and kept the slots busy.

## Decision

**D1. `verify` is authored at import, derived from the ticket; a run never edits `docs/roadmap.json`.**
`deriveVerify(ticketBody)` (`verify.ts`) extracts proof with two precedences: (a) a fenced `json` block under a "Предлагаемые roadmap-метаданные" / "Suggested roadmap metadata" heading whose `verify` array passes `compileVerify`; (b) the fenced `bash`/`sh` lines under a "Verification" / "Проверка" heading, one runnable command per line, mapped to `{ type: "cmd" }`. The derivation is conservative (`isRunnableCommandLine`: a known program prefix, no shell sequencing, no `echo`); when nothing qualifies the feature imports **without** `verify` and is reported. The importer calls it (`mergeBacklogEntries`), so the human-authored ticket stays the single source of proof and no agent hand-edits a feature.

**D2. Fail-fast at claim.**
`RoadmapSummary.unverifiable` lists startable features with no runnable proof. `batch()` excludes them from admission (including the touch-map window); `planSlots` re-checks the same set via `ineligible` — the same defense-in-depth pattern as `depends_on`. An unverifiable feature never holds a slot.

**D3. Unverifiable is a human blocker, not silence.**
`humanBlockedStop` treats unverifiable items as human work: a run whose only remaining frontier is unverifiable ends `human-blocked` naming them, and the text says to author the proof and run `roadmap backfill-verify`. "done" is never asserted while a non-terminal item remains. No machine retry loop.

**D4. A `verify`-reason merge stop is a deterministic human blocker.**
`escalateMergeStop` files one P1 escalation per (item, error) through the ADR-024 seam (`callTool("nutausik_escalate", …)`, key persisted before the call), and `stopRepeats` treats `verify` as repeated from the FIRST stop. The conductor escalates instead of retrying; a legacy in-flight unverifiable row may re-adopt a slot until the human runs the backfill, which the escalation text names as the cure.

**D5. Backfill is a human-triggered, idempotent repair.**
`nocowboy roadmap backfill-verify [--dry-run]` (`backlog-verify.ts`) applies the same `deriveVerify` to every feature with a `source` and no runnable proof, reading the canonical ticket (fallback: `notes`). Fill-missing-only: an existing `verify` is never overwritten. The conductor never runs it — attaching proof to a planned item is the human's import decision (`backlog-human-import-only`).

## Options considered

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| Worker authors `verify` during implementation (status quo warning) | reuses the existing instruction | violates `backlog-human-import-only`; work spent before proof exists | rejected |
| Human authors `verify` manually for every item | explicit | slow, error-prone, does not scale to autopilot runs | rejected (kept as the fallback for tickets with no verification section) |
| Derive at import only, no fail-fast | fixes new imports | PM4's in-flight batch still burns, still retries | rejected |
| **Derive at import + fail-fast claim + verify-stop escalation + backfill** | prevents and contains; proof single-sourced in the ticket | extends the summary/claim/admission surfaces | **chosen** |

## Consequences

- `RoadmapSummary` grows `unverifiable`; `batch`, `planSlots`/`stepSlots`, `roadmapSummaryFrom`, `humanBlockedStop`, `mergeBacklogEntries`, `drainPending` all touch the claim/admission path.
- `task-worktree.ts` start keeps a warning (corrected cure: `backfill-verify`, not a hand edit): admission — not the low-level primitive — is the gate, so resume and merged-but-unrecorded reconciliation keep working for legacy verify-less rows.
- A `verify` merge stop becomes one escalation and one drain attempt instead of a 4× loop.
- A legacy roadmap where no feature carries `verify` claims nothing and reports `human-blocked`; the cure is `roadmap backfill-verify`, which is deliberate — starting work that cannot merge is pure cost.
- `verify` stays runnable (`file|grep|test|typecheck|cmd`) only; `agent|overseer|reviewer` and prose are never derived, and a repair that only edits a test/baseline is still rejected (ADR-024 D4).

## Acceptance criteria

1. A ticket with a `## Verification` bash block imports with runnable `verify` (`{type:"cmd"}`); a ticket with no verification section imports `planned` without `verify` and is named in `ImportResult.unverifiable`. `deriveVerify` prefers a runnable metadata JSON block and rejects a non-runnable type.
2. An unverifiable `planned` feature is never claimed: `batch()` excludes it and `planSlots` re-checks `ineligible`; the run's pool provisions zero worktrees for it.
3. A run whose only ready frontier is unverifiable ends `human-blocked` naming them; "done" is never asserted while a non-terminal item remains.
4. An APPROVED item whose merge stops with `reason=verify` files exactly one escalation (idempotent by item+error), and the drain stops after one attempt (`stopRepeats("verify", false) === true`).
5. `roadmap backfill-verify` fills `verify` on features from their source tickets idempotently, never overwrites an existing directive, and `--dry-run` writes nothing; `compileVerify` accepts every filled directive.
6. `verify` remains `file|grep|test|typecheck|cmd` only — `agent|overseer|reviewer` and prose are never derived.
