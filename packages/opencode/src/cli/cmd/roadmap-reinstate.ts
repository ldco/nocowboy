// Return wrongly promoted rows to "Awaiting completion audit".
//
// The command half of `nocowboy/roadmap/reinstate.ts`: it answers the plan's
// `inHead` probe with the real trunk and prints the proof it used. Kept apart
// from the other roadmap repairs so each module stays under the structure limit.

import { EOL } from "os"
import { planReinstate } from "@/nocowboy/roadmap/reinstate"
import { applyReinstate, readReinstateInput } from "@/nocowboy/roadmap/reinstate-io"
import { isAncestor } from "./roadmap-repair"

/**
 * Return rows a mid-plan completion audit wrongly promoted.
 *
 * Proof is the same one the promotion should have demanded: a passing audit
 * verdict plus a `merged_sha` that is an ancestor of HEAD. Dry-run by default;
 * the review block is preserved so the next drained audit still decides.
 */
export function reinstatePromoted(options: {
  root: string
  apply: boolean
  since?: string
  until?: string
  afterWrite?: () => void
}): number {
  const input = readReinstateInput(options.root)
  if (!input.active) {
    process.stderr.write(`❌ could not read docs/roadmap.json: ${input.error ?? "unknown error"}${EOL}`)
    return 1
  }
  const plan = planReinstate({
    active: input.active,
    ...(input.finished ? { finished: input.finished } : {}),
    inHead: (sha) => isAncestor(options.root, sha),
    ...(options.since ? { since: options.since } : {}),
    ...(options.until ? { until: options.until } : {}),
  })
  for (const item of plan.restore) {
    process.stdout.write(
      `${options.apply ? "restored" : "[dry-run] would restore"} ${item.id}: done -> merged ` +
        `(commit ${item.mergedSha.slice(0, 12)} is in HEAD)${EOL}`,
    )
  }
  for (const skip of plan.skipped) process.stdout.write(`skip ${skip.id}: ${skip.reason}${EOL}`)
  if (plan.restore.length > 0 && options.apply) {
    const written = applyReinstate({ root: options.root, plan })
    if (!written.ok) {
      process.stderr.write(`❌ could not write the reinstated rows: ${written.error ?? "unknown error"}${EOL}`)
      return 1
    }
    options.afterWrite?.()
  }
  process.stdout.write(
    `${options.apply ? "Restored" : "Would restore"} ${plan.restore.length} row(s) to awaiting completion audit; ` +
      `${plan.skipped.length} row(s) stay archived.${EOL}`,
  )
  return 0
}
