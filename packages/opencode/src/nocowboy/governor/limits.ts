// Resource governor limits.
//
// The harness runs many heavy commands and model calls at once. Beyond a
// hardware-dependent concurrency, more parallelism only adds context switching,
// thermal throttling and provider 429s: each item finishes later, not sooner.
// These limits are the single source of truth for every governor component so
// the heavy-command semaphore, the provider bucket and the e2e environment
// allocator cannot drift apart.
//
// Resolution order: explicit input, then environment (a test/operator seam),
// then the defaults. The config block (`governor`) is mapped onto the same
// shape by `fromConfig` in `runtime.ts`.

export interface GovernorLimits {
  /** Heavy commands (`test`, `typecheck`, audit, build) allowed at once. */
  heavyConcurrency: number
  /** Concurrent model calls across every subagent and session. */
  providerConcurrency: number
  /** Model calls admitted per rolling hour (token bucket capacity). */
  providerPerHour: number
  /** Retries allowed after a 429 before the governor stops the loop. */
  providerMaxRetries: number
  /** First backoff step after a 429. */
  providerBaseBackoffMs: number
  /** Backoff ceiling; also the global cooldown after a storm. */
  providerMaxBackoffMs: number
  /** First port handed to an e2e lease. */
  portRangeStart: number
  /** How many ports one allocation may scan before failing. */
  portRangeSize: number
}

const DEFAULT_GOVERNOR_LIMITS: GovernorLimits = {
  heavyConcurrency: 4,
  providerConcurrency: 6,
  providerPerHour: 240,
  providerMaxRetries: 3,
  providerBaseBackoffMs: 1_000,
  providerMaxBackoffMs: 30_000,
  portRangeStart: 41_000,
  portRangeSize: 200,
}

function positive(value: string | undefined, fallback: number): number {
  if (!value) return fallback
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function nonNegative(value: string | undefined, fallback: number): number {
  if (!value) return fallback
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback
}

/** Resolve limits from overrides, environment and defaults, in that order. */
export function resolveGovernorLimits(
  overrides: Partial<GovernorLimits> = {},
  env: Record<string, string | undefined> = process.env,
): GovernorLimits {
  return {
    heavyConcurrency:
      overrides.heavyConcurrency ?? positive(env.NOCOWBOY_HEAVY_CONCURRENCY, DEFAULT_GOVERNOR_LIMITS.heavyConcurrency),
    providerConcurrency:
      overrides.providerConcurrency ??
      positive(env.NOCOWBOY_PROVIDER_CONCURRENCY, DEFAULT_GOVERNOR_LIMITS.providerConcurrency),
    providerPerHour:
      overrides.providerPerHour ?? positive(env.NOCOWBOY_PROVIDER_PER_HOUR, DEFAULT_GOVERNOR_LIMITS.providerPerHour),
    providerMaxRetries:
      overrides.providerMaxRetries ??
      nonNegative(env.NOCOWBOY_PROVIDER_MAX_RETRIES, DEFAULT_GOVERNOR_LIMITS.providerMaxRetries),
    providerBaseBackoffMs:
      overrides.providerBaseBackoffMs ??
      positive(env.NOCOWBOY_PROVIDER_BASE_BACKOFF_MS, DEFAULT_GOVERNOR_LIMITS.providerBaseBackoffMs),
    providerMaxBackoffMs:
      overrides.providerMaxBackoffMs ??
      positive(env.NOCOWBOY_PROVIDER_MAX_BACKOFF_MS, DEFAULT_GOVERNOR_LIMITS.providerMaxBackoffMs),
    portRangeStart:
      overrides.portRangeStart ?? positive(env.NOCOWBOY_E2E_PORT_START, DEFAULT_GOVERNOR_LIMITS.portRangeStart),
    portRangeSize:
      overrides.portRangeSize ?? positive(env.NOCOWBOY_E2E_PORT_SIZE, DEFAULT_GOVERNOR_LIMITS.portRangeSize),
  }
}

/** A deterministic hash used to spread items across the port range. */
export function stableHash(value: string): number {
  let hash = 2_166_136_261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16_777_619)
  }
  return hash >>> 0
}
