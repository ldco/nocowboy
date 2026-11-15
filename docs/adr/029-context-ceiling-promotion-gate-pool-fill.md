# ADR-029: Context ceiling, promotion drain gate, and pool admission vs the touch-map window

- **Status:** Accepted (2026-11-15)
- **Related:** ADR-006, ADR-021, ADR-023, ADR-025, ADR-026, ADR-028
- **Files:** `nocowboy/session/{overflow,context-profile}.ts`, `nocowboy/roadmap/{promotion-gate,reinstate,reinstate-io,declared-zone,touch-map,pool-admission,batch-selection,slot-outcome}.ts`, `cli/cmd/{roadmap,roadmap-repair,roadmap-reinstate}.ts`, `config/config.ts`

## Context — three defects measured on PM4, 2026-11-15

**1. The context ceiling was a percentage of a 1M window.** `deepseek-flash` has
`limit.context = 1_048_576`; the default threshold of 80 % is ~838 k, so a long
agent run never compacted. Session `ses_e26d55e8fffeSUcSQsJ4AiMQrr` reached 520 k
tokens per call (625 calls, 218 M `cache.read`) and the whole database carries
2.35 B `input` / 37.5 B `cache.read`.

**2. A promoting completion audit could run mid-plan.** `resolveAuditMode` guards
every entry point, but `runCompletionWave` settles each merged row with
`promote: true` (`audit.ts`). On 14 November 39 merged rows became `done` while
18 items were startable; the drain fix `c650603399` was committed at 18:16 but
the running binary was 1.27.6 until the next morning.

**3. The pool did not fill.** `poolBatch` fed `stepSlots` the output of
`Autopilot.batch`, which returns only the FIRST non-overlapping window. PM4 ran
width 8 with five claims and three idle slots while seven items were ready. A
second cause: `parseDeclaredZone` fell back to every inline-code token in the
ticket body (doc-02 declared 35 paths, including `.md`), fabricating overlaps.

## Decision

**D1 — An absolute context ceiling, not a percentage of the window.**
`compaction.max_context_tokens` (default `160_000`, `0` disables it) is applied
after the fraction: `limit() = min(usable, context × percent, capTokens)`.
`resolveContextProfile` returns `capTokens`: the ceiling for `standard`/`compact`,
`budget.max_tokens` for `deep` (deep already requires an explicit budget), and it
receives the configured ceiling so a custom value is never replaced by the
default. A 128 k window keeps 80 % (102 400); a 1 M window compacts at 160 k.

**D2 — The drain gate is a last line, not only an entry check.**
`guardPromotionMode` runs inside `runLocked`, after the roadmap is re-read under
the trunk lock. A `completion` mode with any `actionable` id degrades to `scoped`
(which never promotes) and records the reason. Every entry point keeps its own
`resolveAuditMode` call; this is defense in depth against a stale snapshot or a
future caller.

**D3 — A repair is a command with proof, bounded to the incident.**
`roadmap reinstate-promoted` moves a `done` row back to `merged` only when its
`review.audit.ok` is true, its `merged_sha` is an ancestor of `HEAD`, and its
`review.audit.at` falls inside the requested `--since/--until` window. The review
block is preserved verbatim, the row leaves the archive, and a second run is a
no-op. Without the window every audited `done` row is a candidate — including
legitimate drained-run promotions (PM4: 73 instead of 39) — so a repair names
when the mid-plan waves ran.

**D4 — A declared zone comes from ticket fields, never from prose.**
`parseDeclaredZone` reads an explicit `zone:`/`files:` line (which wins), then the
`## Точки кода`/`## Files`/`## Zone` section, then the YAML frontmatter
`related_files:`/`files:` list. No declaration means an empty zone. `conflictSet`
exposes the pairwise conflicts the windows are built from, so the pool and the
window can never disagree about what a conflict is.

**D5 — The pool fills every free slot it may legally fill.**
The pool asks a different question than the window: "may this ready item join
what is RUNNING?" (window: "what is the largest set that may run together?").
`selectAdmission` walks the ordered frontier, skips an item that conflicts with a
live claim or with an item picked in the same step, and stops at
`width − active`. Conflicts are made symmetric by construction, and a claim the
same step releases does not count against the fill.

## Options considered (D1 and D5)

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| Keep the percentage of the window | no new field | 838 k threshold on a 1 M model; unbounded growth | rejected |
| Absolute ceiling, configurable | one field, one `min`, bounded cost | changes the default for windows > 200 k | **chosen** |
| Force `context_profile: compact` | already exists | breaks legitimate deep work; needs manual config | rejected |
| Pool keeps `windows[0]` as admission | no change | the pool can never be full | rejected |
| Pool admits every ready item | simple | runs two writers on one file | rejected |
| Greedy admission against live claims | full pool, real conflicts respected, deterministic | more logic in `poolBatch` | **chosen** |

## Consequences

- A 1 M-token model compacts at 160 k; the per-call context, and therefore
  `cache.read`, falls by roughly the ratio of the old threshold to the new one.
  `deep` remains an explicit, budgeted opt-in. A custom ceiling is honoured on
  every profile.
- Promotion is impossible while the plan can start work, regardless of caller.
- Restoring wrongly promoted rows is a reviewable command, not a hand edit, and
  cannot reopen legitimately completed work when the window is named.
- Zone noise disappears; parallel windows become honest. The pool fills all free
  slots until the remaining ready items genuinely conflict with live work.
- The changes are additive modules: `audit.ts`, `autopilot.ts`, `slot-pool.ts`,
  `touch-map.ts` and `roadmap.ts` did not grow (several shrank), so the ADR-028
  structure gate stays green.

## Verification

```bash
bun run --cwd packages/opencode test test/nocowboy/roadmap/promotion-gate.test.ts
bun run --cwd packages/opencode test test/nocowboy/roadmap/reinstate.test.ts
bun run --cwd packages/opencode test test/nocowboy/declared-zone.test.ts
bun run --cwd packages/opencode test test/nocowboy/roadmap/pool-admission.test.ts
bun run --cwd packages/opencode test test/nocowboy/slot-pool.test.ts
bun run --cwd packages/opencode test test/nocowboy/session/overflow.test.ts
bun run --cwd packages/opencode typecheck
bun run scripts/audit-ci.ts --full
```

PM4 evidence: reinstate with `--since 2026-11-14T15:00:00Z --until
2026-11-14T16:00:00Z` restored exactly 39 rows (merged 6 → 45, archive 271 →
232, commit `42428f8d`); zone replay `doc-02` 35 → 6 paths; pool replay claims
every non-conflicting ready item; build smoke reports `1.27.7+2cfb39f335`.
