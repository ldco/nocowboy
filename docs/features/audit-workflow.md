# Audit workflow: findings → roadmap, ratchet and `/audit`

**ID:** `audit-workflow`
**Status:** `done`
**Version:** `v1.23.0`

## What it does

The audit platform already produced contract-valid findings, a tracked baseline
and a language-pack registry. This feature closes the loop: a finding becomes
work, and a regression becomes a failing run.

- **Promotion.** Every `confirmed` finding becomes one backlog document with its
  `repro`, `severity`, rule and location, then goes through the existing
  backlog import (`roadmap/backlog-import.ts`), which appends the roadmap
  feature and moves the file to `docs/backlog/working/`. The marker
  `<!-- audit-finding: af_… -->` is scanned in the backlog tree and the roadmap,
  so a re-run — even after the file moved — cannot create a second ticket.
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
graph baseline now has **1667** entries (1684 − 17), and
`bun scripts/graph-audit.ts` reports **0 new findings**.

The workflow baseline `scripts/audit-workflow-baseline.json` was seeded from
the actual `nocowboy audit full` scan in this worktree with **1799** entries
(graph rules plus language packs), so `audit full` exits 0 on the current tree. That worktree lacks the untracked
`packaging/mcp-servers/**` sources; the trunk may find additional packaging
findings, so the baseline must be regenerated there with
`nocowboy audit full --update-baseline` after merge — the same rule as the
graph and boundary baselines.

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
