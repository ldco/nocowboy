# ADR-031: Verify tiers, a proof cache that outlives a wave, and failures that cannot be fixed by rework

**Status:** Accepted
**Date:** 2026-11-22
**Supersedes:** —
**Related:** ADR-023 (audit demotion bounded), ADR-024 (blocker classification), ADR-025 (verify at import), ADR-028 (no-grow gate), ADR-030 (two work modes)
**Files:** `packages/opencode/src/nocowboy/roadmap/{verify-tier,failure-causes,verify-proof-cache,verify-lint,notes}.ts`, `roadmap/audit/{verifier-cached,release-half,verify-directive,verify-feature,verifier-half,full-sweep,completion,completion-final,completion-gates,prepare,wave-setup}.ts`, `roadmap/{remediation,archive,merge-queue,task-worktree-finish-verify}.ts`, `roadmap/task-worktree/queue-items.ts`

## Context

On 2026-11-20/22 the harness ran a completion audit on PM4 four times in two
hours (`9375d973` 04:46, `3e646c65` 06:01, `022c1497` 06:02, `3261434a` 06:08)
and returned the *same five items* every time. The run cost two days of wall
clock and still did not finish the plan. Every fact below is measured on that
checkout, not estimated.

**1. The per-item proof is the whole project gate, duplicated.**

| Measurement | Value |
|---|---|
| active features | 10 |
| verify directives across them | 68 |
| distinct commands | 20 |
| `pnpm run docs:check` | 7 copies |
| `pnpm run check:all` | 6 copies |
| `pnpm exec vitest run --shard=1/2 …` | 6 copies |
| directives on one item (`ds-20`) | 13 |

Each item re-declares `validate:pm4`, `check:all`, both vitest shards, `test:ssr`,
`build`, `docs:*` and one targeted spec. There is no distinction between "this
item's proof" and "the release gate", so the audit pays for the release gate once
per item.

**2. The dedupe cache dies with the wave.** `WaveContext.cache`
(`audit/wave-setup.ts:68`) is a `Map` created per wave. The full sweep does not
use it at all: `reviewedHalf` → `verifyFeatureDirectives` is called without a
cache (`audit/verifier-half.ts:122`), so 68 − 20 = 48 duplicate runs in one
sweep. Across the four waves every run started from an empty map.

**3. One environment break blames every item at once.** At
`2026-11-22T03:02:12` five items failed inside the same 1 ms window
(`.278Z`, `.279Z`, `.280Z`): they were all running the identical shared
directive. `ds-24` was re-opened for a fix whose cause was
`i18n/system-seed.json is in the seed but missing from the translations table —
run pnpm run db:seed`; `ds-23` was escalated P0 for
`IndexedDB open failed` in a vitest worker. Neither is a defect in the item's
code.

**4. That failure is classified as `unknown` and routed to the full ladder.**
`completionGates.addPlan` builds `{ type: "cmd", target: directive }` with no
`detail` (`audit/completion-gates.ts:71`), so `classifyFailure` sees empty
evidence and returns `unknown`; "ambiguous" then runs architect → planner →
worker for a failure no worker can fix. `FailureKind` has no `environment` value
at all (`roadmap/remediation.ts:18`).

**5. Metadata grows without bound.** 298 finished features carry 912 KB of
`notes` inside a 1.6 MB file; a single active item carries 13 KB. `archive.ts`
appends to `notes` at eleven sites with the same inline expression and no cap.

The four `docs(roadmap): completion audit wave` commits converged on one root
cause: a wave cannot remember what it proved, and it cannot tell "your code is
broken" from "this machine is broken".

## Decision

**D1. A verify directive has a tier; absent means `stage`.**

```jsonc
{ "type": "cmd", "command": "pnpm run check:all", "tier": "release" }
```

- `stage` is the item's own proof: it must be affordable per item and is run by
  `finish`, the merge-queue pre-check and the scoped audit.
- `release` is the project gate: project-wide commands (`typecheck`, the full
  test suite, `verify-roadmap`, `validate:*`, `check:all`, `docs:*`, `build`)
  that prove the *release*, not the item. The completion and full audits run the
  union of all `release` directives **once per audit**, not once per item.
- Absent stays `stage`, so every existing roadmap keeps working unchanged; only
  the cost moves when a project marks its shared gates.

`tier` is additive metadata: `compileVerify` is untouched (a project may still
compile the whole list), and `compileVerifyTier` (`roadmap/verify-tier.ts`)
filters first. A stage gate refuses a feature whose only proof is `release` with
a message that names the missing stage proof — a merge cannot be proven by a
command that is deliberately not run per item.

**D2. A proof is cached by code tree + command, and the cache outlives the wave.**

`<root>/.nocowboy/cache/verify/<code-tree>/<sha256(command)>.json`. The key is
the git tree of `HEAD` with `BUILTIN_COMMIT_PATHS` excluded — the files the
harness itself rewrites (`docs/roadmap.json`, `docs/roadmap-finished.json`,
`docs/ROADMAP.md`, `docs/CHANGELOG.md`, `docs/BACKLOG.md`, `docs/features/`,
`docs/attestations/`). Without that exclusion the wave's own checkpoint commit
changes the tree and invalidates every proof it just earned — the loop this ADR
exists to end. The same shape is already proven in `verifyStage`
(`readVerifySection` keyed by `rebasedTree`).

- An `ok` verdict for the same tree + command is reused and reported as
  `⟳ proved on this tree at <time>`; it is never silently green.
- A failed verdict is recorded but never served: a failure is retried on every
  run until the tree changes.
- `timeout`, `cancelled` and signal kills are not cached: they are not verdicts.
- Entries for the 6 newest trees are kept; older tree directories are pruned.
- `NOCOWBOY_NO_VERIFY_CACHE=1` disables read and write for one run.

**D3. A cause the item's code does not own never re-opens the item.**

Two new `FailureKind` values, both with no machine ladder:

- `environment` — the evidence names a machine/state cause: a missing seed,
  `IndexedDB open failed`, `EADDRINUSE`/port in use, `ECONNREFUSED`, a locked
  database, `ENOSPC`, OOM, docker/daemon unavailable, a network failure.
- `flake` — the same command already failed on the same code tree in an earlier
  run, or passed on that tree and failed now. Retrying cannot change the result.

Both are classified from the failure's *evidence* (the verifier tail), not from
the directive: `completionGates.addPlan` passes `detail: failure.text` so the
classifier finally sees what the output said. An `environment`/`flake` failure
escalates once (P1) with the evidence attached and records
`remediation.kind = "human"`; the item keeps its status. The same rule already
exists for a human cause (`classifyBlockKind`) — this extends the vocabulary, it
does not add a mechanism.

**D4. Verify lint makes the mistake visible where it is made.**

`lintVerify(feature)` reports, per feature:

1. `release-in-stage` — a stage directive whose command is project-wide (as
   listed in D1). The fix is one word: `"tier": "release"`.
2. `duplicate-command` — the same command twice inside one feature.
3. `no-stage-proof` — every directive is `release`, so the merge gate has
   nothing of its own to run.

The audit pre-flight prints the findings as warnings; the import path
(`backlog-verify`) reports them next to the derived proof. It is a lint, not a
new refusal: a project can merge with a noisy verify list, it just stops being
surprising.

**D5. `notes` is a bounded summary, not a log.**

`appendNote(feature, note)` keeps the newest 4000 characters at a line boundary
and prefixes `… (earlier notes truncated: N chars dropped)`. All eleven
append sites in `archive.ts` go through it. The detailed evidence stays where it
already is: `remediation.failed[].detail`, the merge artifact and the audit
report — none of which live inside `roadmap.json`.

**D6. One metadata commit per wave — already true, recorded here.**

`commitReviewMetadata` regenerates the derived views and commits them together
with the JSON (`audit/promote.ts:43-46`), and a wave commits at its checkpoint
(`wave-setup.ts:83`). This ADR does not change it. It is written down because a
change that splits the regeneration into its own commit re-introduces the
`chore(docs): regenerate…` churn (43 of 98 commits in the measured window were
roadmap metadata).

## Options considered

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| Only cache the wave (make `WaveContext.cache` a module singleton) | one-line change | dies with the process; four waves still paid four times | rejected |
| Cache by `HEAD` tree | trivial to key | every metadata checkpoint invalidates every proof — the failure being fixed | rejected |
| Run only the project verifier and drop per-item directives | cheapest | an item's own targeted proof disappears; a merge could pass on someone else's test | rejected |
| Mark every shared command `release` in the harness | no project work | the harness cannot know which command proves which item; guessing is worse than a lint | rejected |
| Treat any repeat failure as private and drop it | no rework | a real regression that repeats silently promotes | rejected |
| **Tier + tree-keyed proof cache + environment/flake classification + lint + bounded notes** | each fixes one measured cause; existing roadmaps keep working; every reuse is visible | one migration per project (`tier: "release"` on shared gates) | **chosen** |

## Consequences

- A project that does nothing keeps today's behaviour: unmarked directives stay
  `stage`, so nothing disappears from a merge gate; it only keeps paying the
  duplicate cost, and the lint says so.
- PM4's 68 directives collapse to 20 distinct commands per audit; the shared
  gates move to `release` and run once. This is the migration ADR-032 covers for
  the style work.
- A wave with no source change and a warm cache costs seconds instead of
  minutes. A wave with a source change re-runs only the commands whose code
  changed — the tree key is precise by construction.
- `classifyFailure` now routes `environment` away from the worker ladder, so the
  "re-opened for an i18n seed" and "P0 for IndexedDB" outcomes become one
  escalation naming the environment instead of five reworked items.
- `notes` stops being an append-only log; the run history lives in
  `remediation`, the merge artifact and the audit report.
- Structure gate: every new module stays under the 200-line limit and no
  baselined file grows (ADR-028). `verify.ts`, `remediation.ts` and `archive.ts`
  are at their recorded sizes, so the new code lives in new modules and the
  edits there are size-neutral.

## Acceptance criteria

1. `compileVerifyTier(feature, "stage")` excludes `tier: "release"` directives
   and `compileVerifyTier(feature, "release")` includes only them; a feature with
   only release directives is refused by the stage gate with an error naming the
   missing stage proof.
2. Completion/full audit runs the union of release directives once: a roadmap
   with the same `tier: "release"` command on three features executes it once,
   and the run reports it once.
3. `verdictFor` reuses an `ok` proof for the same code tree + command and reports
   the reuse; it re-runs a cached failure; it never caches timeout/cancel/signal.
4. A metadata-only commit (roadmap JSON + generated docs) does not invalidate a
   cached proof on the same source tree; a source change does.
5. `classifyFailure` returns `environment` for `run pnpm run db:seed` and
   `IndexedDB open failed` evidence, and `planRemediation` gives that failure no
   machine ladder (`agents: []`, `kind: "human"`).
6. `lintVerify` reports `release-in-stage`, `duplicate-command` and
   `no-stage-proof`; the audit pre-flight prints them as warnings.
7. `appendNote` keeps the newest content bounded at the limit and marks the
   truncation; `archive.ts` has no remaining inline `feature.notes = …` append.
8. `bun run typecheck`, the roadmap test suites and
   `bun scripts/structure-audit.ts` are green with no new baseline entry.
