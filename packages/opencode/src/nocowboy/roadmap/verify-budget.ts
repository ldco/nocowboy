/**
 * How many times a refused merge may go back to its worker.
 *
 * A verifier refusal is remediable: the report names the failing check, so the
 * first refusal returns the item to its worker and costs no review budget. The
 * same failure twice is different evidence — the item's code is not the cause
 * (an environment drift such as `base_image_update_available`, a stale pin, a
 * broken gate), and a third blind attempt would just spend another full cycle.
 * At that point a human decides, so the pipeline blocks the item instead.
 *
 * Pure: the caller applies the decision to its own state. No imports, so the
 * pipeline and its tests can both use it.
 */

export const MAX_VERIFY_CYCLES = 2

export interface RefusalFacts {
  /** ISO timestamp of the drain that refused the merge: the consume key. */
  at: string
  /** The verifier report: proof and fix brief in one text. */
  report: string
}

export type Refusal =
  | { kind: "consumed" }
  | { kind: "retry"; at: string; report: string; verifyCycles: number }
  | { kind: "exhausted"; at: string; report: string; verifyCycles: number; finding: string }

/**
 * Classify one recorded refusal against the state that already consumed one.
 * `consumedAt` is the `at` the pipeline applied before, so a re-read of the same
 * record never counts twice; a new drain writes a new `at`.
 */
export function refuseMerge(input: {
  failure: RefusalFacts | undefined
  consumedAt: string | undefined
  verifyCycles: number | undefined
  max?: number
}): Refusal {
  const failure = input.failure
  if (!failure || failure.at === input.consumedAt) return { kind: "consumed" }
  const verifyCycles = (input.verifyCycles ?? 0) + 1
  if (verifyCycles < (input.max ?? MAX_VERIFY_CYCLES)) {
    return { kind: "retry", at: failure.at, report: failure.report, verifyCycles }
  }
  return {
    kind: "exhausted",
    at: failure.at,
    report: failure.report,
    verifyCycles,
    finding: exhaustedFinding(failure.report, verifyCycles),
  }
}

/** The blocked finding: the report first, then why the harness stopped retrying. */
export function exhaustedFinding(report: string, verifyCycles: number): string {
  return [
    report,
    `The stack verifier refused this merge ${verifyCycles} time(s). Retrying cannot fix a cause the item's code does not own. A human decides: fix the gate or the environment, or move the item back to in_progress with a corrected scope.`,
  ].join("\n")
}

/** The P1 escalation: the harness stopped retrying, and a human owns the cause. */
export function escalationReason(id: string, finding: string, verifyCycles: number): string {
  return [
    `Verify budget spent for "${id}": the stack verifier refused its merge ${verifyCycles} time(s).`,
    "The item is blocked instead of retried again — a retry cannot fix a cause the item's code does not own.",
    "",
    finding,
    "",
    "Cure: fix the failing gate or the environment (drift, a stale pin, an unavailable image), then move the item back to in_progress with a corrected scope; the worker resumes from the blocked finding.",
  ].join("\n")
}
