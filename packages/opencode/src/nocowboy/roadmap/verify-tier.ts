/**
 * Stage vs release verify tiers (ADR-031).
 *
 * A `verify` list conflated two different proofs: the item's own proof (affordable
 * per item, runs at finish and in the audit) and the project gate (a whole-suite
 * command that proves the release, not the item). PM4 declared both on every
 * item — 68 directives across 10 features, 20 distinct commands — so one audit
 * paid for the project gate ten times.
 *
 * The tier is written on the directive and defaults to `stage`, so an existing
 * roadmap keeps working unchanged: `compileVerifyTier(feature, "stage")` on a
 * list with no tiers behaves exactly like `compileVerify(feature)`.
 *
 * Pure: no filesystem, no engine.
 */

import { compileVerify } from "./verify"

export type VerifyTier = "stage" | "release"

/** The tier of one directive; anything that is not `release` is `stage`. */
export function tierOf(directive: unknown): VerifyTier {
  if (directive && typeof directive === "object" && !Array.isArray(directive)) {
    return (directive as { tier?: unknown }).tier === "release" ? "release" : "stage"
  }
  return "stage"
}

/** The verify directives of a feature, or `[]` when it declares none. */
export function directivesOf(feature: unknown): unknown[] {
  if (!feature || typeof feature !== "object") return []
  const verify = (feature as { verify?: unknown }).verify
  return Array.isArray(verify) ? verify : []
}

/** A shallow copy of the feature carrying only the directives of `tier`. */
export function filterTier(feature: unknown, tier: VerifyTier): unknown {
  if (!feature || typeof feature !== "object" || Array.isArray(feature)) return feature
  const verify = directivesOf(feature).filter((directive) => tierOf(directive) === tier)
  return { ...(feature as Record<string, unknown>), verify }
}

/** True when the feature declares at least one directive of `tier`. */
export function hasTierVerify(feature: unknown, tier: VerifyTier): boolean {
  return directivesOf(feature).some((directive) => tierOf(directive) === tier)
}

function featureId(feature: unknown): string {
  const id = feature && typeof feature === "object" ? (feature as { id?: unknown }).id : undefined
  return typeof id === "string" && id ? `"${id}"` : "this feature"
}

/**
 * Compile the directives of one tier. The refusal is explicit per tier: a merge
 * gate cannot be proven by a command that is deliberately not run per item, and
 * a release gate has nothing to run when no command is marked for it.
 */
export function compileVerifyTier(
  feature: unknown,
  tier: VerifyTier,
  workspaceDirs?: readonly string[],
): ReturnType<typeof compileVerify> {
  const filtered = filterTier(feature, tier)
  const compiled = compileVerify(filtered, workspaceDirs)
  if (compiled.ok) return compiled
  // An empty list is not a tier problem: the base refusal already names the
  // missing proof, and it is the message every caller and test knows.
  if (directivesOf(feature).length === 0 || directivesOf(filtered).length > 0) return compiled
  const cure =
    tier === "stage"
      ? `the merge gate needs its own proof: add a targeted file/grep/test directive, or mark a project-wide command with tier: "release"`
      : `no command is marked tier: "release": mark the project gate (typecheck, the full test suite, validate:*, check:all) with tier: "release"`
  return { ok: false, error: `${featureId(feature)} has no ${tier} verify directive; ${cure}` }
}

/** One release proof, already compiled, with the features that declared it. */
export interface ReleaseProof {
  cmd: string
  /** The feature ids that declared this command. */
  declaredBy: string[]
}

/**
 * The union of every feature's `release` directives, compiled and deduped by the
 * command that actually runs. The completion and full audits execute this list
 * ONCE, instead of once per item (ADR-031 D1).
 */
export function releaseProofs(features: readonly unknown[], workspaceDirs?: readonly string[]): ReleaseProof[] {
  const byCommand = new Map<string, string[]>()
  for (const feature of features) {
    const id = featureId(feature)
    if (!hasTierVerify(feature, "release")) continue
    const compiled = compileVerifyTier(feature, "release", workspaceDirs)
    // An unusable release directive is a lint finding, not a reason to hide the
    // proofs that do compile.
    if (!compiled.ok) continue
    for (const command of compiled.commands) {
      const declared = byCommand.get(command.cmd) ?? []
      if (!declared.includes(id)) declared.push(id)
      byCommand.set(command.cmd, declared)
    }
  }
  return [...byCommand.entries()].map(([cmd, declaredBy]) => ({ cmd, declaredBy }))
}
