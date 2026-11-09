# Audit workflow: findings → roadmap, ratchet and `/audit`

**ID:** `audit-workflow`
**Status:** `done`
**Version:** `v1.23.0`

## What it does

The audit platform already produced contract-valid findings, a tracked baseline
and a language-pack registry. This feature closes the loop: a finding becomes
work, and a regression becomes a failing run.

- **Promotion.** Every `confirmed` finding becomes one backlog document with its
  `repro`, `severity`, rule and location. It lands in `docs/backlog/<release>/`
  — the human inbox — and nothing imports it: importing into the roadmap is a
  human decision (`.nocowboy/rules/backlog-human-import-only.md`). The marker
  `<!-- audit-finding: af_… -->` is scanned in the backlog tree and the roadmap,
  so a re-run — even after the ticket was archived — cannot create a second
  ticket.
- **Unified ratchet.** `audit/ratchet.ts` compares the run against the tracked
  workflow baseline `scripts/audit-workflow-baseline.json` (graph rules plus
  language packs). A new stable id exits non-zero; legacy ids are accepted;
  fixed ids are reported as removable baseline entries. `--update-baseline`
  accepts the current tree, and only an unfiltered full run may do so. The
  graph-only `scripts/audit-baseline.json` stays the input of
  `scripts/graph-audit.ts`. A duplicate baseline id is rejected so one defect
  cannot occupy two slots.
- **Modes.** `nocowboy audit full` audits the whole scope; `diff` audits the
  changed files plus their one-hop knowledge-graph zone (reusing
  `audit/incremental.ts`). `rules` and `report` remain, and `promote` creates
  tickets.
- **Language coverage.** `--language <lang|ext>` filters a run (`py` and
  `python` are the same language). The report groups findings by canonical
  language and prints both `languages with rules` and
  `languages without rules`; a language without a rule is never silently
  treated as clean.
- **Semantic pass.** `full --semantic --semantic-output <file>` consumes the
  `audit/semantic/*` module through `semantic/pipeline.ts`. The agent is
  injectable (`SemanticAgent`); tests use a deterministic fake. Unchecked
  subsystems stay in the coverage ledger and make the run incomplete instead of
  clean.
- **Cross-run identity.** `audit/seen.ts` stores one row per stable id under
  `.nocowboy/audit/seen.json` (excluded from every repo scan; the path is
  injectable). A re-run reports `seen: 0 new, N already recorded` while the
  findings themselves are rebuilt from source every time.

## Where it lives

| Path | Responsibility |
|------|----------------|
| `packages/opencode/src/nocowboy/audit/workflow.ts` | full/diff orchestration, language canonicalization, coverage, grouping |
| `packages/opencode/src/nocowboy/audit/ratchet.ts` | baseline comparison and exit codes |
| `packages/opencode/src/nocowboy/audit/tickets.ts` | confirmed finding → backlog → roadmap, idempotent by stable id |
| `packages/opencode/src/nocowboy/audit/seen.ts` | persistent cross-run seen state |
| `packages/opencode/src/nocowboy/audit/semantic/pipeline.ts` | production semantic pass with an injected agent |
| `packages/opencode/src/nocowboy/audit/report.ts` | finding detail + coverage footer |
| `packages/opencode/src/nocowboy/audit/confidence.ts` | confirmed/hypothesis/unchecked sections; gating policy |
| `packages/opencode/src/cli/cmd/audit.ts` | `full`, `diff`, `rules`, `report`, `promote`, `verify` |
| `.nocowboy/command/audit.md` | `/audit` slash command |

## CLI

```
nocowboy audit full   [--root <dir>] [--language <lang|ext>] [--baseline <file>]
                      [--update-baseline] [--seen <file>] [--json]
                      [--semantic --semantic-output <file>]
nocowboy audit diff   [--root <dir>] [--changed a,b] [--language <lang|ext>]
                      [--baseline <file>] [--seen <file>] [--json]
nocowboy audit rules  [--json]
nocowboy audit report [--input <file|->] [--language <lang|ext>] [--json] [--metrics <file>]
nocowboy audit promote --input <file> [--root <dir>] [--release <tag>] [--json]
```

Exit codes: `0` clean, `1` new finding above the baseline, `2` incomplete run
(unchecked language, budget stop, detector error).

## Baseline

The 17 temporary `audit/semantic/*` entries (15 dead exports and 2 unreachable
prompt helpers) were accepted only until this item wired the module. They were
removed by hand from the graph baseline; every other entry is preserved. The
graph baseline `scripts/audit-baseline.json` now has **877** entries
(870 present in this tree + 7 whose files are absent), and
`bun scripts/graph-audit.ts` reports **0 new findings**.

The workflow baseline `scripts/audit-workflow-baseline.json` has **949** entries
(graph rules plus language packs) and `nocowboy audit full` exits 0 on the
current tree with 0 blockers. The baseline only ever grows through
`nocowboy audit full --update-baseline` (unfiltered full run, `--reason`
required) and is pruned by `audit baseline --prune` under the trunk authority
guard — the same rule as the graph and boundary baselines.

## Tests

`packages/opencode/test/nocowboy/audit/workflow/`:

- `workflow.test.ts` — confirmed finding promotion with repro/severity,
  idempotent re-run, ratchet both directions, workflow-baseline update and
  fixed-entry reporting, stable-id dedupe, seen state, semantic fake agent +
  rejected claim, grouped coverage, E2E defect → finding → item → fix →
  finding gone.
- `cli.test.ts` — real yargs tree for `full`/`diff`/`rules`/`report`, the
  `--language py` filter, `promote --release` (with the global `--version`
  regression), `full --semantic`, and the `/audit` command file.

Verification run: `bun run typecheck`, `bun run --cwd packages/opencode test
nocowboy/audit`, `bun scripts/graph-audit.ts`, `bun scripts/quality-ratchet.ts`,
`bun scripts/contract-audit.ts`.

## Re-verification after audit #2

**Date:** 2026-11-09 · **Branch:** `task/audit-workflow` · **Verdict:** PASS — no code change.

### Root cause

Audit #2 did not find a defect in this feature. It reopened it because the
`{type: "test"}` verify directive was executed from the repository root as
`bun test 'packages/opencode/test/nocowboy/audit/workflow/workflow.test.ts'`.
The root `bunfig.toml` sends bun's test scanner to a sentinel directory
(`[test] root = "./do-not-run-tests-from-root"`), so the process exited 1
before executing any test:

```
Failed to scan non-existent root directory for tests: "…/do-not-run-tests-from-root"
```

The gate bug is fixed on the trunk (`e50fc996fb fix(roadmap): run test
directives with the package as cwd`): a test path under a workspace package is
compiled to run from the package root, and this feature's directives now use
the explicit `cd packages/opencode && bun test test/…` form. Nothing in the
feature's source or tests changed for this re-verification.

### Fresh-worktree preconditions

A new worktree has no installed dependencies and no build artifacts. Before
these checks, `bun install --frozen-lockfile` (repo root) and
`bun --cwd packages/nutausik run build` were run. Without them the same
commands fail for environmental reasons unrelated to the feature —
`Cannot find package 'drizzle-orm'` while loading a test, and
`src/index.ts(56,43): error TS2307: Cannot find module
'@nocowboy/nutausik/mcp'` during typecheck (that package resolves `./mcp` from
its built `dist/`).

### Verify directives

| Command (from the repository root) | Result |
|---|---|
| `cd packages/opencode && bun test test/nocowboy/audit/workflow/workflow.test.ts` | **17 pass, 0 fail**, 83 `expect()` calls, exit 0 |
| `cd packages/opencode && bun test test/nocowboy/audit/workflow/cli.test.ts` | **7 pass, 0 fail**, 42 `expect()` calls, exit 0 |
| `cd packages/opencode && bun run typecheck` (`tsgo --noEmit`) | exit **0**, no diagnostics |
| `bun scripts/graph-audit.ts` | exit 0 — **0 new** findings, 870 legacy, 7 baseline entries whose files are absent |

The two remaining workflow tests were also run:

| Command | Result |
|---|---|
| `cd packages/opencode && bun test test/nocowboy/audit/workflow/merge-gate.test.ts` | 16 pass, 0 fail, 65 `expect()` calls |
| `cd packages/opencode && bun test test/nocowboy/audit/workflow/workflow-cache.test.ts` | 8 pass, 0 fail, 47 `expect()` calls |

Every `{type: "file"}` directive resolves: `audit/workflow.ts`,
`audit/ratchet.ts`, `audit/tickets.ts`, `audit/seen.ts`,
`audit/semantic/pipeline.ts`, `cli/cmd/audit.ts`,
`.nocowboy/command/audit.md`, `scripts/audit-workflow-baseline.json`,
`docs/features/audit-workflow.md`.

### AC → assertion

| AC | Implementation | Test assertion |
|---|---|---|
| Confirmed finding creates a backlog doc with repro and severity | `audit/tickets.ts:180-199` (`createBacklogTicket`), `:120-148` (ticket body writes `**Severity:**` and `**Repro:**`) | `workflow.test.ts:199-222` — exactly one file, `[audit]`, `**Severity:** error`, `**Repro:**`, no `docs/backlog/working`, roadmap byte-identical, second run skips |
| Ratchet blocks new findings and reports fixed ones | `audit/ratchet.ts:81-120` (blockers/exit code), `:67-75` (duplicate baseline id rejected) | `workflow.test.ts:91-118` (new → exit 1, accepted legacy, fixed counted), `:151-154` (duplicate id throws), `:342-374` (accepted growth, then fix reported) |
| `/audit` and `nocowboy audit full\|diff\|rules\|report` work | `cli/cmd/audit.ts:936` (`AuditCommand`), `:105` rules, `:263` report, `:387` full, `:580` diff, `:619` promote | `cli.test.ts:74-103` drives the real yargs tree for `rules`/`full`/`diff`; `:284-293` asserts the slash command file documents every mode |
| `report --language py` filters, grouping by language, uncovered languages named | `audit/workflow.ts:275-285` (`canonicalizeLanguage`), `:302-357` (`buildReportCoverage`) | `workflow.test.ts:282-317` (groups sorted, `withRules`/`withoutRules`); `cli.test.ts:105-164` (`[python]` kept, `[typescript]` filtered out, `languages without rules: java`) |
| Findings dedupe across runs by stable id | `audit/finding.ts` stable ids, `audit/seen.ts:117-142` (`record`), `audit/workflow.ts:842-849` | `workflow.test.ts:158-195` (same ids on re-run, dedupe merges evidence), `:320-338` (`new`/`known` deltas) |
| E2E defect → finding → ticket → fix → finding gone | `audit/tickets.ts:231-259` (`promoteConfirmedFindings`), `audit/workflow.ts:481` | `workflow.test.ts:224-239` |
| `bun run typecheck` and target tests green | — | table above |

### Behaviour on the real tree

`nocowboy audit full --root <worktree> --seen /tmp/… --json` (real CLI, exit 0):

```
findings 2032 · ratchet: 0 blockers, 923 legacy, 26 fixed, baseline 949
new-but-non-gating hypotheses 599 · precision 46 clean-corpus cases, 0 false
withoutRules ["shell"] · incomplete false
```

The 599 "new" entries are `hypothesis` findings: they are reported and never
ratchet, which is the documented confidence gate (`ratchet.ts:93-104`). The 26
fixed ids are removable baseline entries; pruning belongs to
`audit baseline --prune`, not to this feature.

### Documentation corrections

Re-verification exposed two stale statements in this document, now fixed:

- **Promotion.** The text claimed the ticket goes through backlog import and
  moves to `docs/backlog/working/`. The code (`tickets.ts:9-11`, tests at
  `workflow.test.ts:214-216`) writes the inbox file and never imports or
  touches the roadmap — per `.nocowboy/rules/backlog-human-import-only.md`.
- **Baseline counts.** The graph baseline has **877** entries (not 1667) and
  the workflow baseline **949** (not 1799); both were regenerated on the trunk
  after the earlier seeding. Counts above are measured, and
  `bun scripts/graph-audit.ts` / `audit full` confirm 0 new gating findings.
