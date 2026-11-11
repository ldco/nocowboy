# Audit terminology

**Roadmap item:** `audit-terminology` (release `v1.27.0`)

## What it does

The harness used one word - "audit" - for four different things: a 0-LLM
detector run, a per-merge gate, a whole-roadmap gate and a menu button. It also
used "review" for both an LLM review and a status transition, and a legacy
comment claimed that `in_review` meant "merged, awaiting the second audit".

This item fixes the vocabulary everywhere it is user-facing and everywhere a
comment explains the pipeline. After it, each name states its LLM cost and its
job: `scan` and `verify` are 0-LLM checks, `merge-gate` and `completion-audit`
are 0-LLM gates, `item-review`, `batch-review` and `diff-review` are LLM passes,
and `project-audit` is the ad-hoc whole-project artifact. The canonical page is
`docs/reference/audit-terminology.md`, linked from `AGENTS.md`.

## Vocabulary

| Term | LLM | When | Consequence |
|---|---:|---|---|
| `item-review` | yes | before merge | APPROVED or REJECTED, no code edits |
| `merge-gate` | **0** | at merge | merge allowed or rejected; no report |
| `batch-review` | yes | after a batch | blocks the next batch; re-opens items |
| `completion-audit` | **0** | when the run drains | `merged` -> `done`, or back to `in_progress` |
| `project-audit` | yes (0 today by default) | ad hoc | promotes nothing |
| `diff-review` | yes | ad hoc | advisory only |
| `scan` | **0** | before an agent or on demand | findings and coverage |
| `verify` and `test` | **0** | before merge and inside `completion-audit` | pass or fail |

Roadmap statuses: `in_review` = item-review running, `merged` = in the trunk and
awaiting `completion-audit`, `done` = `completion-audit` passed.

## Rename table applied

### CLI (`packages/opencode/src/cli/`)

| Old | New | Kind |
|---|---|---|
| `audit scan` | `nocowboy scan [full\|diff]` | new top-level command; old subcommand kept as a deprecated alias |
| `audit full`, `audit` (agent) | `nocowboy project-audit` | new top-level command; `audit project-audit` (alias `full`) kept as deprecated |
| (none) | `nocowboy completion-audit` | new top-level command for the whole-roadmap gate |
| `audit project-report` | unchanged | it already writes the project-audit report |

`cli/cmd/scan.ts`, `cli/cmd/project-audit.ts` and `cli/cmd/completion-audit.ts`
are new. The project-audit options and handler were extracted in
`cli/cmd/audit.ts` (`projectAuditBuilder`, `runProjectAudit`,
`PROJECT_AUDIT_DESCRIBE`) so the top-level command and the deprecated subgroup
command cannot drift. That extraction also removed a duplicated `--out` option
that yargs was silently resolving to the last declaration.

### Slash commands and tool (`packages/opencode/src/command/index.ts`, `nocowboy/autopilot/`)

| Old | New |
|---|---|
| `/audit` | `/project-audit` (alias kept, deprecated) |
| `/roadmap-audit` | `/completion-audit` (alias kept, deprecated) |
| `roadmap_audit` tool | `completion_audit` tool (not aliased) |
| `autopilot/audit.txt` | `autopilot/project-audit.txt` |
| `autopilot/roadmap-audit.txt` | `autopilot/completion-audit.txt` |
| `roadmapAuditCommand()` | `completionAuditCommand()` |
| `auditCommand()` | `projectAuditCommand()` |

The aliases are visible as deprecated in the command catalog and the run starts
with `deprecated alias: use ... (removed after v1.27.0)` in the live output.

### TUI (`packages/opencode/src/nocowboy/cli/`, plugins, i18n)

| Old | New |
|---|---|
| action `audit.full`, "Run the full audit" | `project.audit`, "Run the project audit" |
| toast/error label "Full audit" | "Project audit" |
| section "In review" | "Item review" |
| section "Merged" | "Awaiting completion audit" |
| i18n keys `roadmap.auditAutoRun`, `auditAutoNextRun`, `auditLastFailed`, `auditBlockedByRunning` | `roadmap.completionAuditAutoRun`, `completionAuditAutoNextRun`, `completionAuditFailed`, `completionAuditBlockedByRunning` |
| i18n key `activity.systemAuditing` | `activity.systemCompletionAudit` |
| worktree action titles "Worktree in review" and "Worktree review failed" | "Item review started" and "Item review stage failed" |

### Comments, prompts and user-facing prose

- `audit #1` -> `merge-gate`, `audit #2` -> `completion-audit` across
  `packages/opencode/src`, `packages/opencode/test`, `scripts`, `packaging` and
  `.nocowboy` (rubric, prompts, permission descriptions, sandbox notes).
- `completion_audit` (the tool) replaces `roadmap_audit` in `auto.txt`,
  `auto.ru.txt`, `autopilot.txt`, the completion-audit template, the sidebar's
  running-tool probe, the per-tool deadline table, the workspace lease and the
  contract allowlist.
- `status.ts`: the merged doc now says "in the trunk and awaiting
  completion-audit"; the legacy alias comment no longer claims that `review`
  meant "merged, awaiting audit #2" - it is a read-only data alias.
- Repro strings (`nocowboy audit full`) now print `nocowboy audit
  project-audit`; the audit-run output says `audit project-audit report:` etc.

### Reports

No path change was needed: `audit-market-report` already split
`fullAuditReportPath` -> `docs/audit/<date>-project-audit.md` and
`completionAuditReportPath` -> `docs/audit/<date>-completion-audit.md`, with
titles "Project audit report" and "Completion audit report". This item only
corrected stale docstrings that still pointed at `<date>-audit.md`, and asserts
in tests that the two labels are distinct and that `merge-gate` writes no
report (it only appends to the review trail).

## Alias decision

Aliases exist for exactly one release (v1.27.0) and are removed in v1.28.0:

- CLI: `audit scan`, `audit project-audit`, `audit full` - each prints a
  deprecation notice to stderr.
- Slash: `/audit`, `/roadmap-audit` - each is described as a deprecated
  alias in the command catalog and prefixes the run with a deprecation line.
- The `roadmap_audit` tool is **not** aliased. Tool names ship with the binary
  that references them; two tools with the same effect would recreate the
  ambiguity this item removes. The rename is called out here and in the
  terminology page.

## Files

| Area | File |
|---|---|
| Canonical page | `docs/reference/audit-terminology.md` |
| Link | `AGENTS.md` |
| CLI | `src/cli/registry.ts`, `src/cli/cmd/scan.ts`, `src/cli/cmd/project-audit.ts`, `src/cli/cmd/completion-audit.ts`, `src/cli/cmd/audit.ts` |
| Slash commands | `src/command/index.ts`, `src/nocowboy/autopilot/command.ts`, `src/nocowboy/autopilot/project-audit.txt`, `src/nocowboy/autopilot/completion-audit.txt` |
| Agent loop | `src/session/prompt.ts`, `src/nocowboy/session/autopilot.ts`, `src/nocowboy/roadmap/*`, `src/nocowboy/tool/worktree.ts` |
| Tool | `src/nocowboy/tool/completion-audit.ts`, `src/nocowboy/tool/registry.ts`, `src/nocowboy/session/tool-deadline.ts`, `src/nocowboy/workspace/lease.ts`, `src/nocowboy/audit/contract/allowlist.ts` |
| TUI | `src/nocowboy/cli/cmd/tui/app.tsx`, `.../component/autopilot-row.tsx`, `.../routes/session/sidebar.tsx`, `src/cli/cmd/tui/context/i18n-catalog.ts`, `src/nocowboy/plugins/*`, `src/nocowboy/components/activity-log.ts` |
| Statuses | `src/nocowboy/roadmap/status.ts` |
| Tests | `test/nocowboy/audit/terminology.test.ts` (new), `test/cli/tui/audit-button.test.tsx`, `test/cli/tui/roadmap-sidebar.test.tsx`, `test/nocowboy/roadmap-audit-tool.test.ts`, plus renamed-string assertions across `test/nocowboy/*` |

## Testing

| Test file | What it covers |
|---|---|
| `test/nocowboy/audit/terminology.test.ts` | registry names and descriptions (`scan`, `project-audit`, `completion-audit`), slash command names, tool id `completion_audit`, status meanings, completion-audit verdict labels, i18n labels, and a scan that no user-facing string keeps `Audit #1`/`Audit #2`/`Full audit` |
| `test/cli/tui/audit-button.test.tsx` | the palette exposes "Run the project audit" and no "Full audit" |
| `test/cli/tui/roadmap-sidebar.test.tsx` | "Item review" and "Awaiting completion audit" sections |
| `test/nocowboy/roadmap-audit-tool.test.ts` | the `completion_audit` tool and the completion-audit runner (file name kept because archived roadmap verify directives reference it) |

## AC evidence

| AC | Evidence |
|---|---|
| `docs/reference/audit-terminology.md` exists and is linked from `AGENTS.md` | the file; the "Словарь аудита" line in `AGENTS.md` |
| CLI/TUI use `scan`, `project-audit`, `completion-audit`, `merge-gate`, `item-review` | `src/cli/registry.ts` entries; `terminology.test.ts` "canonical CLI names"; TUI labels test |
| `audit` is never used for a 0-LLM run | `scan` is the only 0-LLM detector command; `completion-audit` and `merge-gate` are gates; `terminology.test.ts` asserts the scan description says "0 LLM" and "not an audit" |
| `batch-review` is distinct | `docs/reference/audit-terminology.md` dictionary and invariants 5-6; no CLI/UI mixes it with `item-review`, `merge-gate` or `completion-audit` |
| `merged` is "awaiting completion-audit"; legacy `review` meaning gone | `status.ts` docs; `terminology.test.ts` statuses; sidebar label "Awaiting completion audit" |
| Report titles and distinct paths; `merge-gate` writes no report | `full-report.ts` path functions and `release-report.ts` titles; `merge-gate.ts` has no writer; the audit suite's contract and graph tests pass |
| `rg "audit #1|audit #2"` in user-facing text is 0 | command output below: 0 outside `docs/` |
| Backlog tickets use one vocabulary | deviation recorded below |
| Tests cover UI labels/commands; typecheck green | verification table |

## Verification

| Command | Result |
|---|---|
| `cd packages/opencode && bun run typecheck` | `tsgo --noEmit`, clean |
| `cd packages/opencode && bun run test test/nocowboy/roadmap/` | 8 files, 8 passed |
| `cd packages/opencode && bun run test test/nocowboy/audit/` | 92 files, 92 passed (after the graph dead-export fix and the test-file name restore) |
| `rg -n "audit #1|audit #2" packages/opencode/src packages/opencode/test packaging scripts .nocowboy` | 0 |
| `rg -n "roadmap_audit|Full audit|Run the full audit" packages/opencode/src packaging scripts .nocowboy` | 0 (the only remaining hits are two test assertions that pin the absence of "Full audit") |

## Deviations

1. **Backlog tickets are not edited.** The item asked for
   `docs/backlog/working/1.27.0/audit-orchestrator.md`,
   `audit-codex-level.md` and `audit-release-acceptance.md` to be reworded. In
   this checkout `audit-orchestrator.md` and `audit-codex-level.md` are archived
   under `docs/backlog/finished/1.27.0/` (historical records of completed work),
   and `audit-release-acceptance.md` contains no legacy vocabulary. The
   repository rule (`.nocowboy/rules/backlog-human-import-only.md`) makes the
   backlog a human inbox and forbids an agent from rewriting backlog history, so
   the canonical wording lives in `docs/reference/audit-terminology.md` instead.
2. **The rename table's first row is stale.** It maps `audit full` (0-LLM) to
   `scan full`. That was true before `audit-codex-level` merged: today
   `audit full` is the agent path and `audit scan` is the 0-LLM path. The
   applied mapping follows the semantics the AC asks for: `audit scan` ->
   `scan`, `audit full` and `audit` -> `project-audit`. Both old subcommands
   stay as deprecated aliases for one release, so no caller breaks.
3. **The `roadmap_audit` tool is renamed without an alias**, as described in
   "Alias decision". The AC's alias clause is about command names; a second tool
   would be a silent duplicate.
