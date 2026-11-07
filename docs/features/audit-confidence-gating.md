# Confidence gating — a hypothesis never blocks and never becomes work

## Why

A semantic finding is a claim, not a proof. An LLM read a graph slice and
described a possible defect; nothing verified the line, the reachability or the
repro. If the ratchet or `audit promote` treats that claim as a confirmed
finding, one guess becomes a failing merge gate and a roadmap ticket — and the
next guess costs more trust.

The audit already has three different verdicts in flight: deterministic
findings (usually proven by their own rule), semantic findings (hypotheses),
and the adversarial verifier's outcome (confirmed or rejected). This item makes
that distinction the gate:

- **confirmed** is the only confidence that may block a merge or become a
  ticket;
- **hypothesis** is reported in its own section — visible, never actionable
  work;
- **unchecked** names zones the run did not examine, so silence is never
  reported as clean;
- **rejected** claims have no finding at all and live in the verifier's separate
  section.

## What ships

| Piece | File | Responsibility |
|---|---|---|
| Confidence policy | `packages/opencode/src/nocowboy/audit/confidence.ts` | `isGatingFinding`, `splitByConfidence`, `gatingFindings`, `confidenceSections`, `renderConfidenceSections`. One place that answers "may this finding block?". |
| Ratchet gate | `.../audit/ratchet.ts` | `evaluateRatchet` checks confidence first: a non-confirmed finding goes to `hypothesis` and never reaches `blockers`. `belowThreshold` is now confirmed-only. |
| Separate report bucket | `.../audit/ratchet.ts`, `.../audit/workflow.ts` | `RatchetResult.hypothesis`; the workflow exposes `sections: { confirmed, hypothesis, unchecked }`. |
| Workflow reporting | `.../audit/workflow.ts` | `renderWorkflowText` prints the three sections and derives unchecked zones from semantic coverage plus detected languages with no registered rule. |
| Baseline hygiene | `.../audit/workflow.ts` | `--update-baseline` accepts **confirmed findings only**. Baselining a hypothesis would let the same defect later become "legacy" the moment the verifier confirms it. |
| Ticket gate | `.../audit/tickets.ts`, `.../cli/cmd/audit.ts` | Promotion filters confirmed findings; `audit promote` refuses a finding set with no confirmed finding (exit 1) and writes no ticket. |
| Verifier proof chain | `.../audit/verify/verifier.ts` | A confirmation needs verifier evidence **and** a completed repro, or a manual attestation (witness + timestamp). Evidence alone, a timed-out repro, or no repro is rejected. |
| Report command | `.../cli/cmd/audit.ts` | `audit report` renders confirmed / hypothesis / unchecked sections instead of one flat group list. SARIF keeps every result with its `confidence` property. |
| Tests | `test/nocowboy/audit/confidence.test.ts` | Unit policy, promotion and end-to-end mixed-set coverage. |

## How the gate works

1. Detectors produce findings. Deterministic rules emit `confidence:
   "confirmed"`; the semantic validator forces `"hypothesis"` and refuses a
   claim that tries to claim `"confirmed"`.
2. `runAuditWorkflow` applies precision containment: a rule with a clean-corpus
   false positive is rewritten to `"hypothesis"`. Containment can only lower
   confidence.
3. `evaluateRatchet` partitions new findings. A non-confirmed finding lands in
   `hypothesis` regardless of severity; a confirmed finding is checked against
   `minSeverity` and the optional precision `blocks` predicate. Only `blockers`
   affect the exit code (`1`).
4. `--update-baseline` unions only `confirmed` findings into the accepted set.
5. `audit promote` re-filters with `isGatingFinding`; `audit promote` with zero
   confirmed findings exits `1`.
6. The report renders `confirmed`, `hypothesis` and `unchecked` sections. A
   rejected claim is never a finding: the verifier carries it in its own
   `rejected (not in the main report)` section with a reason.

## The verifier proof chain

`verifyFinding` rejects a `confirmed` verdict unless both hold:

- the verifier attached its own evidence (the finding's evidence never counts);
- a repro ran to `status: "completed"`, **or** the decision carries a manual
  attestation (`witness` + ISO `at`).

A repro that writes to the working tree rejects outright. A timed-out, blocked
or spawn-error repro proves nothing. A runner failure is `unverified`, never a
rejection, so precision is not corrupted.

## Running it

```bash
cd packages/opencode

# Three sections on the text report.
bun run --conditions=browser src/index.ts audit report --input findings.json

# Full run: confirmed blocks (exit 1), hypothesis is visible but exits 0.
bun run --conditions=browser src/index.ts audit full --root . \
  --baseline scripts/audit-workflow-baseline.json --seen .nocowboy/audit/seen.json

# Promote: only confirmed findings become tickets; zero confirmed exits 1.
bun run --conditions=browser src/index.ts audit promote --input findings.json
```

Gates:

```bash
cd packages/opencode
bun run typecheck
bun run test audit/confidence audit/workflow audit/semantic audit/verify
bun run test audit
cd ../.. && bun scripts/quality-ratchet.ts
```

## Acceptance criteria → evidence

1. **Hypothesis does not block (exit 0) and creates no ticket.**
   `confidence.test.ts › a hypothesis never blocks at any severity` asserts the
   ratchet exits `0` and the finding is in `hypothesis`. `confidence.test.ts ›
   AC1: a hypothesis-only run exits 0 and never creates a ticket` runs the real
   workflow with a semantic hypothesis, asserts `exitCode === 0`,
   `promoteConfirmedFindings` creates nothing, and `runPromote` exits `1` with
   an unchanged `docs/roadmap.json`.
2. **Confirmed blocks and creates a ticket.**
   `confidence.test.ts › a confirmed finding blocks at or above the threshold`
   asserts exit `1`. `confidence.test.ts › AC2 + AC3 + AC5` runs the real
   `repo-defect` workflow: exit `1`, one confirmed section entry, and exactly
   one ticket whose id equals the confirmed finding's id.
3. **Rejected does not enter the main report.**
   `test/nocowboy/audit/verify/verifier.test.ts › a fabricated finding is
   rejected and never enters the main report` renders only `report.confirmed`
   and asserts the fabricated message is absent, while the rejection appears in
   the separate section. The mixed
   workflow test asserts the rejected claim is not in `result.findings` and not
   in `renderWorkflowText`.
4. **`audit promote` without confirmed findings is refused.**
   `confidence.test.ts › promote refuses a finding set without confirmed
   findings` asserts exit `1`, a `confirmed findings` diagnostic, and an empty
   roadmap. `promoteConfirmedFindings` reports `confirmed: 0` and `created: []`
   for the same input.
5. **Mixed set (confirmed + hypothesis + rejected/unchecked).**
   `confidence.test.ts › AC2 + AC3 + AC5` asserts the exit code, the three
   non-empty report section counts (`1 / 1 / 1`), the rejected claim's absence,
   and that promotion creates exactly the confirmed ticket. The CLI was also
   exercised manually: `audit full` on `repo-defect` prints `confirmed (1)`,
   `hypothesis (0)`, `unchecked (1): rust ...` and exits `1`; `audit full` with a
   semantic hypothesis on `repo-clean` prints `confirmed (0)`, `hypothesis (1)`,
   `unchecked (0)` and exits `0`; `audit promote` on the hypothesis exits `1`
   with `0 ticket(s) created`.

## Residual risks

- The repro requirement is strict by design. A finding whose repro cannot be
  automated needs a manual attestation; without one it stays a hypothesis and
  never blocks. That is the intended trade: a false gate costs more trust than a
  deferred confirmation.
- Rule-less languages produce an `unchecked` entry. They are reported but do not
  affect the exit code; they are a coverage statement, not a gate.
- SARIF remains a flat result list; each result carries `properties.confidence`.
  Machine consumers that want the split must partition on that field — the text
  report is the three-section view.
- Baseline entries written by an older run can name a finding that is now a
  hypothesis. The union update preserves them (never shrinks), and the finding
  is rendered as a hypothesis, not a blocker, on the next run.
