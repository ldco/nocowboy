# Audit dead-code shrink continuation (1.25.0)

The 1.24.0 window closed at **1359 graph / 1427 workflow** baseline entries with
a green release budget (1493 / 1627). This feature sets the next ratchet step and
takes it without deleting a single live symbol: the reduction comes from fixing
where the dead-export rule was wrong.

## Target

| detector | start | shrink | target (`ceil(start × 0.9)`) | after |
| --- | ---: | ---: | ---: | ---: |
| graph | 1359 | 10% | 1224 | **1074** |
| workflow | 1427 | 10% | 1285 | **1142** |
| boundary | 4 | 0% | 4 | 4 |

The target is recorded in `scripts/audit-baseline-notes.json → budget` with the
accountable owner, the reason and an expiry, and `renderReleaseBudget` prints all
of them, so `bun run audit:budget` is self-explaining:

```
release budget 1.25.0
  owner nocowboy-core, expires 2026-12-31
  reason: Next ratchet step after 1.24.0 (1359 graph / 1427 workflow) …
  plan:
    - graph/dead-exports (707 of 1074): …
    - graph/import-cycles (207): …
    - graph/unreachable-symbols (157): …
    - language/typescript/ts-hardcoded-secret (58 of 1142 workflow): …
    - packages/opencode leads the graph debt (767), then packages/core (92), …
  graph      1074 /  1224 (start 1359, -10%) OK
  workflow   1142 /  1285 (start 1427, -10%) OK
  boundary      4 /     4 (start 4, -0%) OK
release budget: OK
```

The plan names the rules and packages that produce the most records and what is
done about each: dead exports are removed or wired to a consumer, cycles are
split at their lowest edge, unreachable symbols are deleted or registered as
dynamic entry points, and hardcoded-secret hits are test fixtures that move to a
fixture allowlist.

## What actually shrank the baseline

`graph/dead-exports` was 992 of the 1359 graph entries. Two rule defects produced
most of that mass; both are fixed in `audit/rules/graph.ts`:

1. **Namespace members were reported as module exports.**
   `export namespace N { export const x }` was parsed as two exports of the file,
   `N` and `x`. A consumer that imports `N` and writes `N.x` marked only `N`
   used, so every member looked dead. Member declarations now carry their
   enclosing exported-namespace chain, and a used namespace makes its members
   (and nested namespaces) reachable — the same conservative model the rule
   already used for `import * as N`. A member of an *unused* namespace is still a
   finding; a declaration inside a *non-exported* namespace is not a module
   export at all.
2. **Declarations inside comments, strings and templates were read as exports.**
   A JSDoc `@example export const Foo = …` produced a finding for a symbol that
   never existed (`packages/core/src/schema.ts`). The export/import scans now run
   over a masked source where comments, template literals, string literals and
   regex literals are blanked with offsets preserved. The template scanner is
   stack-based: `${ … }` is scanned as code with its own brace depth, so a nested
   template literal closes at its own backtick instead of ending the outer one.
   Without that, `audit/languages/lint.ts` desynchronised and lost four real
   exports (`normalizeRuleLanguage`, `ruleFixtureKey`, `isLanguagePackRule`,
   `lintRuleRegistry`) plus the story fixtures after it — a false clean. The
   expression frame runs the same regex rules as the top level (`VALUE_END`
   heuristic, `[ … ]` classes, `\` escapes), so a `/` inside `${ }` never
   opens a string or template frame: `${value.replace(/`/g, "'")}` and
   `${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}` mask correctly.
   Regex awareness keeps files such as `packages/nutausik/src/config.ts` (a
   `/…|`/`/` literal) and `config/markdown.ts` intact.

   Measured with the TypeScript 5.8.2 parser as ground truth over all
   `packages/**/*.ts(x)` (2724 files, 9160 exports): **0 real module exports are
   hidden by masking**. Before the regex branch in the expression frame the same
   check reported 4 hidden exports — `config/markdown.ts` `parse`,
   `FrontmatterError`, `ConfigMarkdown` and `audit/semantic/prompt.ts`
   `renderSemanticPrompt`; the earlier single-backtick scanner additionally hid
   the four `lint.ts` exports above.

Total: **285 dead-export records** (88 files) no longer occur, measured against
the 1.24.0 baseline:

| class | count | example |
| --- | ---: | --- |
| members of an exported, used namespace | 278 (84 namespaces) | `session-import/types.ts` (18) |
| declarations that exist only in comments/strings/templates | 6 | `core/src/schema.ts` `Foo`, `ui/src/storybook/fixtures.ts` |
| restored true import edge | 1 | `plugin/index.ts` → `CloudflareWorkersAuthPlugin` |

The masking fix restored one import edge that the desynchronised scanner had
lost (`plugin/index.ts` → `CloudflareWorkersAuthPlugin`), so that export is live
again rather than accepted debt. Nothing was deleted from the source tree; the
only production file edited is the audit rule itself.

### Why no live finding was pruned

Removal used `audit baseline --prune`, whose implicit mode removes an entry only
when **both** conditions hold: its file exists in the scan root and its id is
absent from the current scan. An id the scan still reports is refused
(`still reports it`) and stays in the baseline. The post-prune ratchet is green:

```
audit baseline graph: 1067 scanned, baseline 1074 -> 1074 entries
  new 0, fixed 0, unseen 7, added 0, removed 0, preserved 0
audit baseline workflow: 1135 scanned, baseline 1142 -> 1142 entries
  new 0, fixed 0, unseen 7, added 0, removed 0, preserved 0
audit baseline: OK (no new findings)
```

The 7 `unseen` entries per baseline are the ignored `packaging/mcp-servers/**`
sources that no checkout materializes; they are kept, not pruned. The prune log
in the notes store now records every removed id with the reason and timestamp
(`prunes: [{ at, kind, reason, removed[] }]`), so a shrinking baseline still
explains itself.

### Public API

No production file outside the audit was edited. The rule skips package
`exports` targets and entrypoints before reporting, so every removed record was
an internal surface with no import, call or namespace access; no package
contract was deleted.

## Policy: graph rules stay `hypothesis`

`graph/dead-exports` and `graph/unreachable-symbols` remain
`confidence: "hypothesis"`. A graph rule is promoted to blocking only after a
measured false-positive rate on a clean corpus; until then it is absent from
`BLOCKING_RULE_POLICY`, so the registry cannot make it gate a merge. In 1.25.0
**no graph rule is promoted**, and a test pins that:

- every dead-export finding has `confidence === "hypothesis"`;
- `blockingPolicyFor("any", <graph rule>)` is `undefined` for all four rules.

The confirmed share of the release report is now printed explicitly
(`confirmed share N.N%`), so a release states how much of the finding set is
proven evidence and how much is hypothesis.

## Tests

`packages/opencode/test/nocowboy/audit/graph/graph.test.ts` gained regression
tests for both precision fixes:

- a member of a used namespace is not a finding; a member of an unused
  namespace still is; a member of a non-exported namespace is not a module
  export;
- `export const` written inside a comment or a string is not an export;
- **"a nested template literal in an interpolation does not swallow later
  exports"**: an outer template whose `${ … }` contains a nested template with
  a `/` and a following string is followed by an unused and a used export; the
  unused one is still reported and the used one is not. The test fails on the
  single-backtick scanner and passes on the nested scanner;
- **"a regex literal inside an interpolation does not swallow later exports"**:
  `${value.replace(/`/g, "'")}` and a regex pair for backslash and quote are
  each followed by an unused export; both must still be reported. The test
  fails without the expression-frame regex branch and passes with it;
- dead exports are `hypothesis` and no graph rule is in the blocking policy.

`baseline-control.test.ts` asserts a prune records every removed id and its
reason; `baseline-budget.test.ts` asserts the target prints owner, reason,
expiry and plan.

Reachability tests were not weakened: the fixture-based unreachable/namespace
cases and the repository baseline ratchet test still assert the same behaviour.

## Verification

```
$ bun run --cwd packages/opencode test nocowboy/audit
38 files | 38 passed | 0 failed | 0 flaky | 62.4s

$ bun run typecheck
Tasks: 14 successful, 14 total

$ bun run audit:budget -- --release-version 1.25.0
release budget 1.25.0
  graph      1074 /  1224 (start 1359, -10%) OK
  workflow   1142 /  1285 (start 1427, -10%) OK
  boundary      4 /     4 (start 4, -0%) OK
release budget: OK

$ bun run --cwd packages/opencode --conditions=browser src/index.ts audit baseline --check
audit baseline: OK (no new findings)
```

## Before / after

| | before | after | delta |
| --- | ---: | ---: | ---: |
| graph baseline | 1359 | 1074 | −285 (−21.0%) |
| workflow baseline | 1427 | 1142 | −285 (−20.0%) |
| graph rules in the blocking policy | 0 | 0 | 0 |
| confirmed share in the release report | absent | printed | — |

## Audit #2 re-verification (2026-11-09)

The item was reopened by a failing roadmap audit #2 whose cause was a harness bug,
not the audit itself: the merge queue compiled `{ "type": "test" }` directives to a
root-cwd `bun test`, which the root `bunfig.toml` forbids. Directives are now
`cd packages/<pkg> && bun test <path>`, and the sibling item
`audit-graph-core-rules` merged the two prerequisites this item depends on:

- `84a835180c` removed 17 of the 22 new `graph/dead-exports` findings at source
  (no baseline acceptance), and its sibling `f84d54d866` removed the remaining 5
  certification-contract types, so the repository ratchet reports 0 new findings;
- `84a835180c` also made the graph audit parse each file once
  (`parseFileStructure` in `@nocowboy/indexing`), so the full scan stays inside
  the ≤60 s budget instead of parsing every file three times.

This section re-runs the acceptance evidence on that trunk (`master` 74749ead76).

### Numbers

Baseline entry counts, and the target computed as
`ceil(start × (1 − shrink))` by `renderReleaseBudget`:

| detector | 1.24.0 start | shrink | target | 1.25.0 after | current |
| --- | ---: | ---: | ---: | ---: | ---: |
| graph | 1359 | 10% | **1224** | 1074 | **877** |
| workflow | 1427 | 10% | **1285** | 1142 | **949** |
| boundary | 4 | 0% | **4** | 4 | 4 |
| structure | 1325 | 0% | **1325** | 1325 | 1325 |
| assets | 547 | 0% | **547** | 545 | 545 |

Graph and workflow kept shrinking after 1.25.0 through reviewed precision passes
(the 1.26.x baseline refreshes). The 1.25.0 target is met early: 347 graph and 336 workflow entries of
headroom, and no detector is over its target. The graph count is `896 → 877`
because this pass pruned 19 entries the scan no longer reports (see below).

### Evidence

```
$ bun run audit:budget -- --release-version 1.25.0   # post-prune
release budget 1.25.0
  owner nocowboy-core, expires 2026-12-31
  reason: Next ratchet step after 1.24.0 (1359 graph / 1427 workflow): shrink each detector by 10%. …
  plan:
    - graph/dead-exports (707 of 881): …
    - graph/import-cycles (14 after the self-reexport policy; 193 namespace re-exports moved to graph/self-reexport coverage, not to debt): …
    - graph/unreachable-symbols (157): …
    - language/typescript/ts-hardcoded-secret (58 of 1142 workflow): …
    - packages/opencode leads the graph debt (767), then packages/core (92), packages/ui (55), packages/llm (52), packages/app (48).
    - structure (1325): every entry is 1.25.0 code measured by a rule that shipped with it; …
    - assets (547 baseline entries from 663 warning findings; 353 info observations stay report-only): …
  graph       877 /  1224 (start 1359, -10%) OK
  workflow    949 /  1285 (start 1427, -10%) OK
  boundary      4 /     4 (start 4, -0%) OK
  structure  1325 /  1325 (start 1325, -0%) OK
  assets      545 /   547 (start 547, -0%) OK
release budget: OK
release budget: informational — version 1.25.0 is at or after the 1.25.0 release gate, but enforcement was not requested; pass --enforce on a release branch or release PR to make an over-target budget block
```

Repository ratchet, **before the prune** (`audit baseline --graph --check`; same
`present(path)` scope as the prune):

```
scan findings 1072   baseline entries 896
durationMs 37787     files 3069
new 0   fixed(present) 19   unseen(absent file) 7   legacy 870
fixed by rule: graph/dead-exports x19
unseen by rule: graph/dead-exports x4, graph/unreachable-symbols x3 (all under packaging/mcp-servers/)
```

The two entry points the roadmap and the merge gate run agree on the post-prune
state:

```
$ bun scripts/graph-audit.ts
new findings: 0
legacy findings (baseline): 870
fixed baseline entries: 0
baseline entries whose files are absent from this tree (kept, not fixed): 7
✅ graph audit passed: no new findings

$ bun run --cwd packages/opencode --conditions=browser src/index.ts audit baseline --graph --check
audit baseline graph: 1072 scanned, baseline 877 -> 877 entries
  new 0, fixed 0, unseen 7, added 0, removed 0, preserved 0
audit baseline: OK (no new findings)
```

```
$ cd packages/opencode && bun test test/nocowboy/audit/graph/graph.test.ts test/nocowboy/audit/graph/baseline-budget.test.ts
 47 pass
 0 fail
 205 expect() calls
Ran 47 tests across 2 files. [42.12s]

$ bun run --cwd packages/opencode typecheck
$ tsgo --noEmit
(exit 0)
```

### The 19 fixed entries, classified

All 19 are `graph/dead-exports`; each id was absent from the current scan while
its file exists in the tree, so the CLI classified it as `fixed`, not `unseen`,
and all 19 were pruned (see "Honest prune" below). The classification is from
grep evidence and re-derived from the finding-id
identity (`sha256([language, ruleId, path, symbol])`), because the baseline file
stores only `{id, ruleId, path}`.

Three causes, in order of strength:

1. **A production consumer appeared** (8) — the symbol is imported by a real
   module, so the finding is genuinely gone:

   | id | symbol | consumer |
   | --- | --- | --- |
   | `af_0f745a09eb24a8a3584ff1c13afebd49` | `AuditCacheEntry` | `audit/workflow-cache.ts:17` |
   | `af_895e8cededdc00e4bedda2ec6690f0ac` | `AuditCacheKeyInput` | `audit/workflow-cache.ts:17` |
   | `af_96d2e1beca265cf14c2e733aed98ed89` | `DEFAULT_ENTRYPOINT_PATTERNS` | `audit/workflow-cache-key.ts:30` |
   | `af_c2cb05f359cf9f4ef2247fa742265a44` | `DEFAULT_IMPORT_ALIASES` | `audit/workflow-cache-key.ts:30` |
   | `af_5ff178d8ec79dcb97f966b072156ace8` | `MemoryStatus` | `nocowboy/certification.ts:17` |
   | `af_a0efcc6d5a25fe8c7d24cbc62c34d8f7` | `processStartTime` | `nocowboy/child-registry.ts:26` |
   | `af_da8b26593905d6e4eb93786b8e32bb00` | `VerifierIdentity` | `audit/verify/loader.ts:17` (also `verify/live.ts`, `sandbox/proof.ts`, `cli/cmd/audit.ts`) |
   | `af_f92a68af9b90e1b13f164c838bc757e4` | `VerificationError` | `audit/verify/loader.ts:17` |

2. **The module is reached through a namespace access** (10) — the rule marks the
   whole module namespace used, so no member is reported:

   | id | symbol | namespace access |
   | --- | --- | --- |
   | `af_88a7d8559f6355836ab20884f852dc44` | `ACTIVE_ROADMAP_PATH` | `test/nocowboy/item-pipeline.test.ts:460` — `await import("@/nocowboy/roadmap/archive")` |
   | `af_9f7f0769a81c9891fcb3fb2d4708a55b` | `ArchiveResult` | same |
   | `af_5d533be5a4e80b619369afe03d0ad114` | `FeatureReview` | same |
   | `af_61e3a18962c67ba1790f1dd525d2eb93` | `MarkReviewResult` | same |
   | `af_338f9abd3c6a6a6a290f9d1b48553bcd` | `NormalizeReviewResult` | same |
   | `af_cc6f05d6986e06b17c3260ca271e029a` | `ReopenResult` | same |
   | `af_b71aeb03dd05e54e9ba0a4c4f32c36df` | `RoadmapVersion` | same |
   | `af_9dd7e672584f560650e2dafda37e72b3` | `SettleReviewsResult` | same |
   | `af_abfb76d4b14f400fc692f972ac265493` | `AuditFindingError` | `audit/rules/security/types.ts:480` — type-level `import("../../finding").AuditFinding[]` |
   | `af_782474e044dfb82ebd58b29393bd40a9` | `FindingIdentity` | same |

   This is honest about its strength: the archive symbols are consumed only by a
   test's dynamic import, and the two `finding.ts` symbols are not individually
   imported at all — the type-level `import(...)` is the module reference the rule
   treats as a namespace access. These are rule false negatives (precision gap),
   not source fixes. Pruning them only records that the rule no longer reports
   them; the gap itself stays documented here, and the rule stays `hypothesis`,
   so it cannot gate a merge.

3. **A test named-imports the symbol** (1):

   | id | symbol | consumer |
   | --- | --- | --- |
   | `af_36ca080343ff5c968144c305f68bdfab` | `Parameters` (`tool/worktree.ts`) | `test/nocowboy/worker-sandbox.test.ts:31` — `import { Parameters as WorktreeParameters } from "@/nocowboy/tool/worktree"` |

### Honest prune: graph 896 → 877

Only ids the current scan no longer reports were removed, through the single
documented path. Pre-prune check on this worktree:

```
$ bun run --cwd packages/opencode --conditions=browser src/index.ts audit baseline --graph --check --json
{ "kind": "graph", "scanned": 1072, "before": 896, "after": 896,
  "new": 0, "fixed": 19, "unseen": 7, "added": [], "removed": [], "ok": true }
```

```
$ bun run --cwd packages/opencode --conditions=browser src/index.ts audit baseline --graph --prune \
    --reason "1.25.0 audit #2: the scan no longer reports these 19 graph/dead-exports records — 8 gained a production consumer, 10 are covered by a module namespace access, 1 by a named test import; no live finding and no public API removed" \
    --owner nocowboy-core --expires 2026-12-31
{ "kind": "graph", "scanned": 1072, "before": 896, "after": 877,
  "new": 0, "fixed": 0, "unseen": 7, "removed": [19 entries], "ok": true }
```

The report's `fixed` count is computed against the already-pruned baseline, so
this run shows `fixed: 0` (the 19 are in `removed`); the pre-prune check above is
where `fixed: 19` appears. The prune is recorded in
`scripts/audit-baseline-notes.json → prunes[last]` with
`at: 2026-11-09T16:52:21.340Z`, `kind: "graph"`, `owner: "nocowboy-core"`,
`expires: "2026-12-31"`, the reason above, and all 19 removed ids. No `--update`
ran: no new debt was unioned into the baseline.

Post-prune check — the ratchet that must stay green:

```
$ … audit baseline --graph --check --json
{ "kind": "graph", "scanned": 1072, "before": 877, "after": 877,
  "new": 0, "fixed": 0, "unseen": 7, "added": [], "removed": [], "ok": true }
```

`new: 0` with `ok: true` is the proof that no live record was removed: a pruned
id the scan still reported would reappear as `new` and fail the check. `fixed: 0`
additionally means no stale entry is left behind. The 7 `unseen` ids are the
absent `packaging/mcp-servers/**` entries below; they are kept, never pruned on
absence.

Removed ids (19, all `graph/dead-exports`), grouped by the cause established in
the classification above:

- production consumer appeared (8): `af_0f745a09eb24a8a3584ff1c13afebd49`,
  `af_895e8cededdc00e4bedda2ec6690f0ac`, `af_96d2e1beca265cf14c2e733aed98ed89`,
  `af_c2cb05f359cf9f4ef2247fa742265a44`, `af_5ff178d8ec79dcb97f966b072156ace8`,
  `af_a0efcc6d5a25fe8c7d24cbc62c34d8f7`, `af_da8b26593905d6e4eb93786b8e32bb00`,
  `af_f92a68af9b90e1b13f164c838bc757e4`
- module reached through a namespace access (10):
  `af_88a7d8559f6355836ab20884f852dc44`, `af_9f7f0769a81c9891fcb3fb2d4708a55b`,
  `af_5d533be5a4e80b619369afe03d0ad114`, `af_61e3a18962c67ba1790f1dd525d2eb93`,
  `af_338f9abd3c6a6a6a290f9d1b48553bcd`, `af_cc6f05d6986e06b17c3260ca271e029a`,
  `af_b71aeb03dd05e54e9ba0a4c4f32c36df`, `af_9dd7e672584f560650e2dafda37e72b3`,
  `af_abfb76d4b14f400fc692f972ac265493`, `af_782474e044dfb82ebd58b29393bd40a9`
- named test import (1): `af_36ca080343ff5c968144c305f68bdfab`

Budget after the prune (`bun run audit:budget -- --release-version 1.25.0`):

```
  graph       877 /  1224 (start 1359, -10%) OK
release budget: OK
```

### The 7 absent-file entries (kept, not fixed)

A linked worktree cannot see the ignored `packaging/mcp-servers/**` sources, so
the CLI reports those entries as `unseen` and keeps them; they are not counted as
fixed and are never pruned on absence:

- `packaging/mcp-servers/constitution/src/modules/markdown/rules.ts` — 3 (`graph/dead-exports`)
- `packaging/mcp-servers/constitution/src/modules/markdown/rules/no-false-positives.ts` — 3 (`graph/unreachable-symbols`)
- `packaging/mcp-servers/git/src/prompts.ts` — 1 (`graph/dead-exports`)

### Policy: dead code stays `hypothesis`, no graph rule blocks

The merge-gate policy table `packages/opencode/src/nocowboy/audit/precision/policy.ts`
(`BLOCKING_RULE_POLICY`) contains no `graph/*` rule, so every graph rule resolves
to `undefined`:

```
blockingPolicyFor("any", "graph/import-cycles") = undefined
blockingPolicyFor("any", "graph/self-reexport") = undefined
blockingPolicyFor("any", "graph/layer-violations") = undefined
blockingPolicyFor("any", "graph/dead-exports") = undefined
blockingPolicyFor("any", "graph/unreachable-symbols") = undefined
```

Measured on the current trunk:

```
graph/import-cycles       findings   14  confidence ["confirmed"]  blocking false
graph/self-reexport       findings  202  confidence ["hypothesis"] blocking false
graph/layer-violations    findings    3  confidence ["confirmed"]  blocking false
graph/dead-exports        findings  687  confidence ["hypothesis"] blocking false
graph/unreachable-symbols findings  166  confidence ["hypothesis"] blocking false
```

`import-cycles` and `layer-violations` are `confirmed` because they prove an exact
edge; the dead-code rules (`dead-exports`, `self-reexport`,
`unreachable-symbols`) are all `hypothesis`, and none of the five is blocking.
The release report prints the confirmed share in its run summary
(`release-report.ts`: `confirmed ${…} , hypothesis ${…}, confirmed share ${…}%`),
pinned by `test/nocowboy/audit/release-report.test.ts`
(`expect(result.markdown).toContain("confirmed share 100.0%")`).

### Reachability unchanged

`graph.test.ts` still runs its reachability cases unchanged — a heuristic call
edge is not proof of reachability while an exact edge is, a value reference makes
a symbol reachable, and a member of a used namespace is reachable through it — and
the repository ratchet asserts `newFindings` is empty for the whole tree. Nothing
in this pass weakened those assertions or promoted a rule.
