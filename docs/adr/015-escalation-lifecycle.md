# ADR-015: Escalation as a work item — trigger, staleness, stop-gate, dedup

**Status:** Accepted
**Date:** 2026-11-11
**Author:** NoCowboy Architect
**Related:** ADR-008 (independent harness), ADR-006 (autopilot continuation),
`packages/nutausik/src/service/escalation.ts`,
`packages/opencode/src/tool/escalate.ts`,
`packages/opencode/src/nocowboy/session/autopilot.ts`,
`packages/opencode/src/nocowboy/cli/cmd/tui/component/escalation-row.tsx`

## Context

An escalation is created by the `escalate` tool and persisted in NUTAUSIK
(`escalations` table). Its only consumers are the sidebar badge (a 15 s poll
rendering a read-only `<text>`), the session handoff, and an explicit
`escalation_list`. Nothing turns an escalation into work, nothing re-checks
whether the cause is still present, and `blocking: true` blocks nothing.

Observed cost (2026-11-11): a P0 recorded 05:22 and a P1 recorded 00:16 sat
untouched for hours because no agent saw them until a human asked; both were
already fixed on the ground (root-guard reinstalled 08:29 / timer disabled
08:54; audit defects fixed in `93fa5ef703`) and were re-verified at token cost.
The badge physically sits next to the roadmap `finish` controls, so two
different mechanisms — roadmap item completion and escalation — are confused as
one.

## Decision

1. **Trigger = deterministic injection, not a background poller.** Open
   escalations are injected into `Autopilot.preflightInstruction` and
   `resumeHandoff` as the first priority block (most severe first). `shouldContinue`
   returns `false` while an open blocking P0 exists — the loop does not spin
   another step until the human resolves the blocker.
2. **Staleness = close only with evidence.** New `escalationResolve(id,
   resolution)` with a required non-empty `resolution`; persisted as
   `resolution` + `resolved_at`. The dispatched agent must REPRODUCE the cause
   first (debug-loop step 1); if gone, resolve with evidence. Plain `ack`
   remains valid only for the human P0 prompt path. No eyeball closing.
3. **Stop-gate = autopilot continuation only.** Blocking P0 halts `shouldContinue`.
   Pre-commit is untouched: an escalation is not about the diff. P1/P2 never block.
4. **Dedup.** `dedup_key = sha1(severity + source_task_id + reason)` unique;
   a repeated `escalate` returns the existing record (metadata `alreadyOpen`).
5. **UI.** `EscalationRow` becomes a focusable element with an action
   (Enter → list → resolve/recheck), visually separated from the `finish` controls.
6. **Autonomous P0.** With no human present the P0 stays open and lands in
   preflight/resume as a blocking item, not only as an `escalate` output line.

## Rejected alternatives

- **Background escalation worker** — duplicates the autopilot loop, adds a second
  driver for the same session (the 2026-11-10 routed-vs-autopilot loop).
- **Pre-commit gate on open escalations** — couples an orthogonal concern to the
  diff; an escalation about memory cannot block a docs commit.
- **Auto-ack by task/roadmap status alone** — a done task proves the task is
  done, not that this escalation's cause was verified gone; evidence must be
  explicit.

## Consequences

**Easier:** an open blocker becomes the next work step instead of a badge;
stale records self-resolve with proof instead of accumulating.

**Risks:**
- 🟡 `shouldContinue` reading escalations adds a NUTAUSIK read per turn — bounded
  by the existing handoff attachment; degrade to "no escalations" on read failure.
- 🟡 Dedup by reason hash misses two genuinely different blockers with identical
  text — acceptable; a human can still file with a distinct reason.

## Revisit triggers

1. A real-time dispatch is needed inside a single turn (not just at turn/session
   boundary) — revisit the injected-instruction trigger.
2. Escalations grow past a few per run — add severity-ordered queue instead of a
   flat preflight block.
