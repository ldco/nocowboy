# Audit triage (v1.27.0)

**ID:** audit-triage
**Version:** v1.27.0

## Model

Findings must become work, but the backlog stays human-owned.

1. Input is the newest full-audit JSON sidecar (docs/audit/YYYY-MM-DD-audit.json).
   Confirmed and hypothesis findings are both read; each keeps its severity and
   confidence.
2. Dedupe is by the stable finding id, so a re-run, a moved line or richer evidence
   cannot split one defect into two rows.
3. A finding without evidence or without a repro is not a finding: triage drops it
   and reports it in the dropped list. A dropped finding can never become a ticket.
4. Decisions live in .nocowboy/audit/triage.json, one per stable id:
   accepted (real work), rejected (with a reason), suppressed (owner, reason and an
   optional expiry).
5. Suppression expiry is inclusive: the finding stays suppressed through the expiry
   day and is re-flagged the next day, when the row becomes open again and carries
   its expired suppression. An expired suppression is never silent.
6. Owner comes from an explicit assignment or from the suppression owner; the queue
   groups by owner with unassigned findings last. Rows are ordered by severity, then
   confirmed before hypothesis.

## Backlog tickets

- create-ticket writes one markdown file under docs/backlog/<release>/ named
  audit-<rule>-<id12>.md. It carries the finding marker, severity, confidence,
  owner, rule, location, repro and evidence.
- Only confirmed findings can become tickets; a hypothesis or a rejected finding is
  refused with an explanation.
- Dedupe is shared with the promote path through a ticket index that scans
  docs/backlog markers and the roadmap ids. A second attempt returns the existing
  path instead of writing a second file.
- Triage never calls the backlog importer, never moves a file into
  docs/backlog/working/ and never writes docs/roadmap.json. Import remains a human
  action (rule backlog-human-import-only).

## UI

The TUI dialog is opened by the command audit.triage (slash command /audit-triage).
It renders the queue and the detail of the selected finding. Keys:

    a  accept the finding
    x  reject, with a reason prompt
    s  suppress, with owner, reason and expiry prompts
    t  create the backlog ticket
    u  clear the current decision
    j/k or arrows move, esc closes

All logic lives in the tested TriageSession service (rows, groups, summary, act), so
the dialog is a thin renderer over one policy and the testable surface does not need
the terminal.

## Evidence

Verification commands:

    cd packages/opencode && bun run typecheck
    cd packages/opencode && bun run test test/nocowboy/audit/triage.test.ts

The tests cover: backlog file creation with the roadmap and docs/backlog/working
left untouched; dedupe returning the existing ticket and never a second file;
inclusive suppression expiry and re-flagging; suppression validation; state
round-trip and torn-file degradation; dropped findings with no evidence and no
repro; UI rows, grouping, detail and action persistence; newest sidecar selection;
and the no-import invariant (source scan plus behavior).
