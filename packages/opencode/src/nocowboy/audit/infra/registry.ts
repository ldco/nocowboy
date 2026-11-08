/**
 * Devops adapter registry with a conformance gate.
 *
 * Mirrors the language-pack registry: an adapter registers only after its
 * conformance corpus passes. A duplicate id or a failing corpus throws, so the
 * shipped set cannot silently lose an adapter or admit a false positive.
 */

import { InfraConformanceError, runInfraConformance, type InfraConformanceIssue } from "./conformance"
import { INFRA_ADAPTERS } from "./adapters"
import type { InfraAdapter } from "./types"

export class InfraAdapterRegistry {
  private readonly byId = new Map<string, InfraAdapter>()

  register(adapter: InfraAdapter): InfraAdapter {
    if (this.byId.has(adapter.id)) throw new Error(`duplicate devops adapter: ${adapter.id}`)
    const issues = runInfraConformance(adapter)
    if (issues.length > 0) throw new InfraConformanceError(adapter.id, issues)
    this.byId.set(adapter.id, adapter)
    return adapter
  }

  get(id: string): InfraAdapter | undefined {
    return this.byId.get(id)
  }

  ids(): string[] {
    return [...this.byId.keys()].sort()
  }

  adapters(): InfraAdapter[] {
    return [...this.byId.values()].sort((left, right) => left.id.localeCompare(right.id))
  }
}

/** The shipped adapters, each registered through its conformance corpus. */
export function shippedInfraRegistry(): InfraAdapterRegistry {
  const registry = new InfraAdapterRegistry()
  for (const adapter of INFRA_ADAPTERS) registry.register(adapter)
  return registry
}

/** Conformance report for every shipped adapter (empty means all passed). */
export function runShippedInfraConformance(): InfraConformanceIssue[] {
  return INFRA_ADAPTERS.flatMap((adapter) => runInfraConformance(adapter))
}
