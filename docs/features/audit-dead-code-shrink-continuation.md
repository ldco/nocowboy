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
