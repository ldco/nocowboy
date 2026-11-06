/**
 * Contract-drift allowlist.
 *
 * An allowlist entry is a written decision, not a mute button: every entry
 * names the rule, the exact target and *why* the drift is intentional. A
 * justification is mandatory and must be a real sentence; `validateAllowlist`
 * turns a missing one into an error before the audit runs, so the list cannot
 * silently rot into a blanket suppression.
 *
 * Targets are the adapter's stable symbol: a tool id, an event type, a
 * registry entry name, a handle name or a manifest reference.
 */

export interface ContractAllowlistEntry {
  ruleId: string
  target: string
  justification: string
}

const MIN_JUSTIFICATION_LENGTH = 20

/**
 * Real, reviewed exceptions in this repository.
 *
 * Server lifecycle events are emitted for HTTP SSE clients; the consumer is
 * outside this process, so no in-repo `Bus.subscribe` can exist.
 */
export const CONTRACT_ALLOWLIST: readonly ContractAllowlistEntry[] = [
  {
    ruleId: "contract/event-subscriber",
    target: "server.connected",
    justification: "Delivered to HTTP SSE clients; the subscriber lives outside this process.",
  },
  {
    ruleId: "contract/event-subscriber",
    target: "global.disposed",
    justification: "Delivered to HTTP SSE clients; the subscriber lives outside this process.",
  },
  {
    ruleId: "contract/event-subscriber",
    target: "global.config.updated",
    justification: "Delivered to HTTP SSE clients so external editors reload; no in-process subscriber exists.",
  },
  {
    ruleId: "contract/tool-permission",
    target: "external_directory",
    justification: "Path-sandbox permission enforced by the permission service, not bound to a single tool.",
  },
]

/** Validate every entry; returns human-readable errors, empty when valid. */
export function validateAllowlist(entries: readonly ContractAllowlistEntry[]): string[] {
  const errors: string[] = []
  const seen = new Set<string>()
  for (const [index, entry] of entries.entries()) {
    const label = `allowlist[${index}]`
    if (!entry.ruleId?.trim()) errors.push(`${label} has no ruleId`)
    if (!entry.target?.trim()) errors.push(`${label} has no target`)
    if (!entry.justification?.trim()) {
      errors.push(`${label} has no justification`)
    } else if (entry.justification.trim().length < MIN_JUSTIFICATION_LENGTH) {
      errors.push(`${label} justification is too short to be a written reason`)
    }
    const key = `${entry.ruleId}\u0000${entry.target}`
    if (seen.has(key)) errors.push(`${label} duplicates ${entry.ruleId} / ${entry.target}`)
    seen.add(key)
  }
  return errors
}

/** Index for O(1) lookup; throws when the list is invalid. */
export function createAllowlist(entries: readonly ContractAllowlistEntry[]) {
  const errors = validateAllowlist(entries)
  if (errors.length > 0) throw new Error(`invalid contract allowlist: ${errors.join("; ")}`)
  const index = new Set(entries.map((entry) => `${entry.ruleId}\u0000${entry.target}`))
  return (ruleId: string, target: string): boolean => index.has(`${ruleId}\u0000${target}`)
}
