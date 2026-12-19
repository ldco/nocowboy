/**
 * Triage decision classification and owner resolution.
 *
 * Pure helpers over the persisted decision shape; the caller keeps the concrete
 * decision types of the state contract.
 */

interface DecisionLike {
  kind: string
  owner?: string
  expires?: string
}

export function classifyTriageDecision<T extends DecisionLike>(
  decision: T | undefined,
  today: string,
): { status: "open" | "accepted" | "rejected" | "suppressed"; expiredSuppression?: T } {
  if (decision?.kind === "suppressed") {
    if (decision.expires !== undefined && decision.expires < today) {
      return { status: "open", expiredSuppression: decision }
    }
    return { status: "suppressed" }
  }
  if (decision?.kind === "rejected") return { status: "rejected" }
  if (decision?.kind === "accepted") return { status: "accepted" }
  return { status: "open" }
}

export function resolveTriageOwner(
  decision: DecisionLike | undefined,
  owners: ReadonlyMap<string, string>,
  id: string,
): string | undefined {
  const fromState = owners.get(id)
  if (fromState !== undefined) return fromState
  return decision?.kind === "suppressed" ? decision.owner : undefined
}
