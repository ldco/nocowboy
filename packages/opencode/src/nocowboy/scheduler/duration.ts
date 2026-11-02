/** Human duration parsing for `schedule add --in 10m`. */

export class DurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "DurationError"
  }
}

const UNITS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
}

const TOKEN = /(\d+(?:\.\d+)?)(ms|s|m|h|d|w)/gi

/**
 * Parse `30s`, `5m`, `2h`, `1d`, `1w` and combinations such as `1h30m`.
 * A bare number is rejected: "in 5" is ambiguous, and a schedule that fires at
 * an unexpected time is worse than an honest parse error.
 */
export function parseDuration(input: string): number {
  const text = input.trim().toLowerCase()
  if (!text) throw new DurationError("duration is empty")
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    throw new DurationError(`duration "${input}" has no unit — use e.g. 30s, 5m, 1h30m`)
  }

  let total = 0
  let consumed = 0
  for (const match of text.matchAll(TOKEN)) {
    const index = match.index ?? 0
    if (index !== consumed) break
    const value = Number(match[1])
    const unit = match[2]!.toLowerCase()
    if (!Number.isFinite(value)) throw new DurationError(`invalid duration "${input}"`)
    total += value * UNITS[unit]!
    consumed = index + match[0].length
  }

  if (consumed !== text.length || total <= 0) {
    throw new DurationError(`invalid duration "${input}" — use e.g. 30s, 5m, 1h30m`)
  }
  return Math.round(total)
}

/** Parse an absolute instant (`2026-11-02T12:00:00Z`) into epoch milliseconds. */
export function parseInstant(input: string): number {
  const value = Date.parse(input)
  if (!Number.isFinite(value)) throw new DurationError(`invalid instant "${input}" — use an ISO timestamp such as 2026-11-02T12:00:00Z`)
  return value
}
