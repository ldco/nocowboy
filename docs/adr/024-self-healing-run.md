# ADR-024: A blocking failure is classified, escalated with a trail, and never stops the run for machine work

**Status:** Proposed
**Date:** 2026-11-14
**Supersedes:** the "blocked for a human" wording of ADR-023 (keeps its pool-bounded demotion)
**Related:** ADR-006, ADR-015, ADR-021, ADR-022, ADR-023
**Files:** `packages/opencode/src/nocowboy/roadmap/{remediation,archive,audit,slot-pool}.ts`, `packages/opencode/src/nocowboy/session/{autopilot,goal}.ts`

## Context

The harness already owns the *repair* half of a failing completion audit: `remediation.ts` classifies the failed directive (`FailureKind`: doc/spec/type/test/build/grep/missing-module) and routes a ladder `architect → planner → worker → reviewer` (`remediation.ts:109-159`), records attempts (`remediation.ts:205`), and caps them at `MAX_ATTEMPTS = 3` (`remediation.ts:56,209`). What it does **not** own is the *stop*:

1. **No machine/human distinction.** Every `FailureKind` is machine-fixable. A genuinely human-only blocker (missing secret, release decision, destructive operation, product call) is not a `FailureKind` at all, so it runs the machine ladder three times and *then* blocks — the machine burns attempts it cannot spend, and the human is told "failed 3 times" instead of "this needs you".
2. **Attempt N+1 is attempt N.** `remediationRecord` only increments the counter; the plan (`agents`, `steps`) is identical each time (`remediation.ts:205-211`). Three identical attempts is a retry loop, not a strategy.
3. **Exhaustion is a string, not a record.** On exhaustion the feature becomes `blocked` and `notes` gains `COMPLETION AUDIT failed N times — blocked for a human: <reason>` (`archive.ts:1384-1394`, `:1490-1496`). No escalation id, no machine-readable reason class, no pointer to the trail.
4. **The run stops on `blocked`.** `autopilot.ts` treats `blocked` as terminal for scheduling (`TERMINAL_STATUSES`, `autopilot.ts:279`) and ends the run when the frontier is empty. Correct for genuinely-human work, but today `blocked` also absorbs machine work that merely exhausted three identical tries — so a run can end with machine-fixable items unfinished (PM4 `bundle-budget-payback` sat `merged` for hours across three failed audits).

## Decision

**D1. `BlockKind`: machine vs human, decided by a deterministic classifier, not by count.**
`RemediationPlan` gains `kind: "machine" | "human"`. `planRemediation` derives it from the failed directives and the reason. Every existing `FailureKind` is `machine`; a new `FailureKind.human` is produced when the reason, directive target or its output matches an explicit allowlist of human-only causes (missing credential/secret, release/publish, destructive operation, external access denied, product/design decision requested). A matched human cause wins over machine evidence. With no evidence at all (an interrupted audit, no verdict) the kind is `machine`: the attempt guard is already keyed by HEAD, and a pivot on a missing verdict would escalate on a timeout.

**D2. Attempts escalate the strategy, not the counter.**
`MAX_ATTEMPTS` stays 3, but each attempt is a different strategy, and the plan records which:
- attempt 1 — rework with the failed directive's output as context (status quo);
- attempt 2 — a different role/strategy: diagnose first (`architect` when the ladder was short; bisect/diagnosis for a pure test/build failure), never the same worker re-running the same edit;
- attempt 3 — re-verify only: re-run the exact directive on the audited HEAD; if it passes, the failure was a flaky gate and the item re-enters the audit; if it fails, escalate.
`remediationSteps` renders the per-attempt strategy, so the continuation prompt cannot replay the previous step.

**D3. Exhaustion and human blockers become a structured escalation, and the run keeps going.**
On `kind === "human"` (attempt 0) or machine exhaustion (attempt 3), file an escalation through ADR-015 (`callTool("nutausik_escalate", …)`, the pattern `audit.ts:2566 escalateStuckAudit` already uses) carrying the trail (attempts, SHAs, failing directives, strategy). Severity: `P0` for human-only/destructive, `P1` for machine-exhausted. The escalation is filed once per (item, state) — the row records `remediation.escalated_at`/`escalation_id`, so an audit wave does not re-file every pass. `blocked` now means *only* "escalated, awaiting a human". The run continues every other item; it stops only when the sole remaining frontier is escalated items, and the run summary names them with their escalation ids.

**D4. A repair must not mask.**
An attempt whose diff only changes a test to match broken code, or accepts a finding into a baseline, is rejected at merge by the reviewer + merge gate; the loop counts a rejected attempt as a failed attempt and records why. The fix is code or rule, never the ratchet.

**D5. Run termination is four-valued and explicit.**
`goal`/`autopilot` already distinguishes goal-met / impossible / budget-exhausted. Add `human-blocked`: the run ends with the escalated ids and the count of unfinished items. "Roadmap done" is asserted only when zero non-terminal items remain; a run that ends `human-blocked` never reports "done".

## Options considered

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| Unbounded retry (drop `MAX_ATTEMPTS`) | keeps working | infinite loop + cost; a real dead-end spins forever | rejected |
| No human escalation at all (fully autonomous) | satisfies "never stop" literally | destructive/credential/product calls must stop | rejected |
| 3 identical attempts, then prose (status quo) | simple | does not satisfy "resolves blockers"; retries are loops | rejected |
| **Classify + escalating strategies + structured escalation + continue others** | machine work keeps moving; human-only stops immediately with a trail; no masking | extends `RemediationPlan` and the stop reason | **chosen** |

## Consequences

- `RemediationPlan.kind` and `FailureKind.human` + allowlist are new; `archive.ts`/`audit.ts` write the escalation instead of the `notes` string and read it back so a resume does not re-escalate the same id.
- A resume with an escalated item keeps it `blocked` (idempotent), works everything else, and drains the machine frontier first.
- PM4's `bundle-budget-payback` would resolve as: attempt 1 rework, attempt 2 diagnose, attempt 3 re-verify, `P1` escalation with the byte-budget trail, while the other 4.6 items keep flowing.
- `blocked` narrows its meaning; callers reading it as "skip silently" (sidebar, summary) must also surface the escalation id.

## Acceptance criteria

1. A `verify`/test/build failure reaches `done` through: audit fail → machine attempt 1 → re-audit; on second fail the strategy differs from attempt 1; on third fail the item is `blocked` **and** an escalation exists with `kind=machine`, `attempts=3`, the SHAs and the failing directive.
2. A human-only cause escalates on attempt 0 with `kind=human`, never spawns a worktree, never auto-retries.
3. The run with one escalated item and other ready items continues the others; the summary names the escalated ids; "done" is never reported while a non-terminal item remains.
4. A rejected repair (test-only or baseline-only diff) counts as a failed attempt and is recorded; a green merge requires the reviewer's PASS against the original AC.
5. Each attempt writes `remediation.attempts`, `remediation.kind`, the strategy and the SHA; no silent stop on the machine path.
6. `MAX_ROUTE_HOPS` (per-chain) is unchanged; `human-blocked` is a distinct, visible run outcome, not a hop-limit or pair-guard stop.
