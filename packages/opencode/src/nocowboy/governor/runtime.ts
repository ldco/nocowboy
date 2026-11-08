// Wiring: map the `governor` config block onto the shared governors.
//
// The config schema uses snake_case (like every other block in nocowboy.json);
// the governor modules use camelCase. This is the one place the two meet, so a
// tool only has to call `configureGovernor(config.governor)` and both the heavy
// semaphore and the provider bucket pick up the same limits.

import { resolveGovernorLimits, type GovernorLimits } from "./limits"
import { sharedHeavyGovernor } from "./heavy"
import { sharedProviderGovernor } from "./provider"

interface GovernorConfig {
  heavy_concurrency?: number | null
  provider_concurrency?: number | null
  provider_per_hour?: number | null
  provider_max_retries?: number | null
  provider_base_backoff_ms?: number | null
  provider_max_backoff_ms?: number | null
  port_range_start?: number | null
  port_range_size?: number | null
}

function numberOrUndefined(value: number | null | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

export function limitsFromConfig(config: GovernorConfig | undefined): Partial<GovernorLimits> {
  const out: Partial<GovernorLimits> = {}
  if (!config) return out
  const heavyConcurrency = numberOrUndefined(config.heavy_concurrency)
  const providerConcurrency = numberOrUndefined(config.provider_concurrency)
  const providerPerHour = numberOrUndefined(config.provider_per_hour)
  const providerMaxRetries = numberOrUndefined(config.provider_max_retries)
  const providerBaseBackoffMs = numberOrUndefined(config.provider_base_backoff_ms)
  const providerMaxBackoffMs = numberOrUndefined(config.provider_max_backoff_ms)
  const portRangeStart = numberOrUndefined(config.port_range_start)
  const portRangeSize = numberOrUndefined(config.port_range_size)
  if (heavyConcurrency !== undefined) out.heavyConcurrency = heavyConcurrency
  if (providerConcurrency !== undefined) out.providerConcurrency = providerConcurrency
  if (providerPerHour !== undefined) out.providerPerHour = providerPerHour
  if (providerMaxRetries !== undefined) out.providerMaxRetries = providerMaxRetries
  if (providerBaseBackoffMs !== undefined) out.providerBaseBackoffMs = providerBaseBackoffMs
  if (providerMaxBackoffMs !== undefined) out.providerMaxBackoffMs = providerMaxBackoffMs
  if (portRangeStart !== undefined) out.portRangeStart = portRangeStart
  if (portRangeSize !== undefined) out.portRangeSize = portRangeSize
  return out
}

let current = resolveGovernorLimits()

/** Apply config limits to the process-wide governors; returns the effective values. */
export function configureGovernor(config: GovernorConfig | undefined): GovernorLimits {
  const limits = resolveGovernorLimits(limitsFromConfig(config))
  current = limits
  sharedHeavyGovernor().setLimit(limits.heavyConcurrency)
  sharedProviderGovernor().setLimits(limits)
  return limits
}

/** The effective limits (defaults until `configureGovernor` runs). */
export function governorLimits(): GovernorLimits {
  return current
}
