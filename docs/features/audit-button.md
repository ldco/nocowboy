# Audit button — user-facing full audit

**Item:** `audit-button` (v1.25.0)
**Status:** implemented on `task/audit-button`

## What it does

- The TUI command palette has a **Run the full audit** action (`audit.full`).
  It starts a session command exactly like the roadmap launcher, so the chat
  row shows the live progress and `Esc` cancels the run.
- `/audit` is a registered command. `SessionPrompt.command` intercepts it
  deterministically (like `/roadmap-audit` and `/commit-clean`) and runs the
  same code as the button.
- The run writes `docs/audit/<date>-audit.md`: summary, findings by language and
  rule, confirmed/hypothesis findings, unchecked zones and the reproduce command.
- The report date is deterministic: an explicit `--date`, otherwise the last
  commit date, otherwise `SOURCE_DATE_EPOCH`. The wall clock is never read.
- Cancellation is safe: the report is written to a temp file and renamed only
  after the scan finished; an aborted run removes the temp file and leaves any
  previous report untouched.
- After a **completion** roadmap audit (audit #2 with scope `all`, i.e. the run is
  finishing), the same report is written automatically. Audit #2 itself is not
  replaced or weakened; a pre-flight (`active`) audit stays cheap and writes no
  report. A cancelled or errored audit writes nothing.
- The audit path never imports the backlog and never modifies
  `docs/roadmap.json`.

## Files

| File | Change |
| --- | --- |
| `packages/opencode/src/nocowboy/audit/full-report.ts` | New thin module (`runFullAuditReport`, `writeFullAuditReport`): resolves the deterministic date, renders through the release-report renderer, and owns the atomic `docs/audit` write + cancellation checks. |
| `packages/opencode/src/nocowboy/autopilot/command.ts` + `audit.txt` | `auditCommand()` registration and the fallback template. |
| `packages/opencode/src/command/index.ts` | Registers `/audit`. |
| `packages/opencode/src/session/prompt.ts` | Deterministic `/audit` handler as a tool part (progress + cancellation). |
| `packages/opencode/src/nocowboy/roadmap/audit.ts` | Completion audit writes the report automatically (`AuditRun.fullReport`). |
| `packages/opencode/src/nocowboy/audit/release-report.ts` | `buildReleaseReport` accepts a reproduce-command override so the same renderer serves `docs/audit`; the release path is unchanged. |
| `packages/opencode/src/cli/cmd/audit.ts` | `audit full --report [--out <path>] [--date <date>]` reuses the same writer. |
| `packages/opencode/src/nocowboy/cli/cmd/tui/app.tsx`, `component/autopilot-row.tsx`, i18n catalog | Palette action and toast copy. |
| `packages/opencode/test/nocowboy/audit/full-report.test.ts` | Sections, determinism, path, cancellation, no-backlog assertions. |
| `packages/opencode/test/nocowboy/audit-command.test.ts` | `/audit` registration and fallback template. |
| `packages/opencode/test/nocowboy/audit/cli.test.ts` | `audit full --report` writes the artifact. |
| `packages/opencode/test/nocowboy/roadmap-audit-tool.test.ts` | Automatic report after a completion audit; pre-flight stays cheap; real runner writes the file. |
| `packages/opencode/test/cli/tui/audit-button.test.tsx` | Real app shell: the command palette exposes the action. |

## Verification

From the worktree root:

```bash
bun run typecheck
bun run --cwd packages/opencode test audit/full-report
bun run --cwd packages/opencode test audit-command
bun run --cwd packages/opencode test nocowboy/audit/cli
bun run --cwd packages/opencode test roadmap-audit-tool
bun run --cwd packages/opencode test cli/tui/audit-button
bun run --cwd packages/opencode test cli/tui/command-palette-labels
bun run scripts/quality-ratchet.ts
```

All commands exit 0 (see the commit message / worktree report for the raw output).

## Notes for the sibling `audit-full-report` item

The audit button reuses the release-report renderer through
`buildReleaseReport`, so `docs/audit/<date>-audit.md` and
`docs/releases/<version>-audit.md` cannot drift. The sibling `audit-full-report`
item extends the renderer/data in `release-report.ts`; `writeFullAuditReport`
already owns the `docs/audit` path, deterministic date, atomic write and
cancellation, so the command/CLI plumbing does not need to change.
