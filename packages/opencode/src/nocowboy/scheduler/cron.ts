/**
 * Minimal, dependency-free cron parser.
 *
 * Supports the standard five fields — minute hour day-of-month month day-of-week
 * — with `*`, numbers, ranges (`1-5`), steps (`* / 10`, `0-30/5`, `5/10`) and
 * comma lists. Numeric day-of-week uses 0-6 with Sunday = 0; 7 is accepted as
 * an alias for Sunday. The three-letter names are not supported on purpose:
 * keeping the surface small makes the exactly-once scheduler auditable.
 *
 * Evaluation is UTC. A scheduled task must fire the same way on every machine
 * and in every test, so local time zones — and the DST hour that repeats or
 * skips — are deliberately excluded.
 *
 * Macros: `@hourly`, `@daily`, `@weekly`, `@monthly`, `@yearly`/`@annually`.
 */

export class CronError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "CronError"
  }
}

export type CronFields = {
  minute: Set<number>
  hour: Set<number>
  dayOfMonth: Set<number>
  month: Set<number>
  dayOfWeek: Set<number>
  /** Whether the day field was `*` (or equivalent) — needed for standard OR-day semantics. */
  dayOfMonthWildcard: boolean
  dayOfWeekWildcard: boolean
}

type Bounds = readonly [min: number, max: number]

const BOUNDS: Record<keyof Pick<CronFields, "minute" | "hour" | "dayOfMonth" | "month" | "dayOfWeek">, Bounds> = {
  minute: [0, 59],
  hour: [0, 23],
  dayOfMonth: [1, 31],
  month: [1, 12],
  // 7 is accepted as Sunday and normalised to 0 after parsing.
  dayOfWeek: [0, 7],
}

const MACROS: Record<string, string> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
}

function fieldError(name: string, raw: string, why: string): CronError {
  return new CronError(`invalid cron ${name} field "${raw}": ${why}`)
}

function parseValue(name: string, raw: string, value: string, bounds: Bounds): number {
  if (!/^\d+$/.test(value)) throw fieldError(name, raw, `"${value}" is not a number`)
  const parsed = Number(value)
  if (parsed < bounds[0] || (name === "day-of-week" && parsed > 7) || parsed > bounds[1]) {
    throw fieldError(name, raw, `${parsed} is outside ${bounds[0]}-${bounds[1]}`)
  }
  return parsed
}

function parseField(name: string, raw: string, bounds: Bounds): Set<number> {
  const values = new Set<number>()
  const parts = raw.split(",")
  if (parts.some((part) => part.length === 0)) throw fieldError(name, raw, "empty list item")

  for (const part of parts) {
    const [rangePart, stepPart, ...rest] = part.split("/")
    if (rest.length > 0) throw fieldError(name, raw, `"${part}" has too many steps`)
    const step = stepPart === undefined ? 1 : Number(stepPart)
    if (!Number.isInteger(step) || step <= 0) throw fieldError(name, raw, `step "${stepPart}" must be a positive integer`)
    if (rangePart === undefined || rangePart.length === 0) throw fieldError(name, raw, `"${part}" has no range`)

    let start: number
    let end: number
    if (rangePart === "*") {
      start = bounds[0]
      end = bounds[1]
    } else if (rangePart.includes("-")) {
      const [a, b, ...extra] = rangePart.split("-")
      if (extra.length > 0) throw fieldError(name, raw, `"${rangePart}" has too many dashes`)
      start = parseValue(name, raw, a!, bounds)
      end = parseValue(name, raw, b!, bounds)
      if (start > end) throw fieldError(name, raw, `range ${start}-${end} is reversed`)
    } else {
      start = parseValue(name, raw, rangePart, bounds)
      // `5/10` is shorthand for `5-max/10`; a bare value is a single point.
      end = stepPart === undefined ? start : bounds[1]
    }

    for (let value = start; value <= end; value += step) values.add(value)
  }

  if (values.size === 0) throw fieldError(name, raw, "matches no value")
  return values
}

export function parseCron(expression: string): CronFields {
  const trimmed = expression.trim()
  if (!trimmed) throw new CronError("cron expression is empty")
  const expanded = MACROS[trimmed.toLowerCase()] ?? trimmed
  const parts = expanded.split(/\s+/)
  if (parts.length !== 5) {
    throw new CronError(`cron expression must have 5 fields (minute hour day-of-month month day-of-week), got ${parts.length}: "${expression}"`)
  }

  const minute = parseField("minute", parts[0]!, BOUNDS.minute)
  const hour = parseField("hour", parts[1]!, BOUNDS.hour)
  const dayOfMonth = parseField("day-of-month", parts[2]!, BOUNDS.dayOfMonth)
  const month = parseField("month", parts[3]!, BOUNDS.month)
  const dayOfWeekRaw = parseField("day-of-week", parts[4]!, BOUNDS.dayOfWeek)
  const dayOfWeek = new Set([...dayOfWeekRaw].map((value) => (value === 7 ? 0 : value)))

  return {
    minute,
    hour,
    dayOfMonth,
    month,
    dayOfWeek,
    dayOfMonthWildcard: dayOfMonth.size === BOUNDS.dayOfMonth[1] - BOUNDS.dayOfMonth[0] + 1,
    dayOfWeekWildcard: dayOfWeek.size === 7,
  }
}

function matches(fields: CronFields, date: Date): boolean {
  if (!fields.minute.has(date.getUTCMinutes())) return false
  if (!fields.hour.has(date.getUTCHours())) return false
  if (!fields.month.has(date.getUTCMonth() + 1)) return false
  const dayOfMonth = date.getUTCDate()
  const dayOfWeek = date.getUTCDay()
  // Standard cron: when both day fields are restricted, either one matching is
  // enough. When one is `*`, the other must match.
  if (fields.dayOfMonthWildcard && fields.dayOfWeekWildcard) return true
  if (fields.dayOfMonthWildcard) return fields.dayOfWeek.has(dayOfWeek)
  if (fields.dayOfWeekWildcard) return fields.dayOfMonth.has(dayOfMonth)
  return fields.dayOfMonth.has(dayOfMonth) || fields.dayOfWeek.has(dayOfWeek)
}

const MINUTE = 60_000
/** A matching instant always exists within eight years (Feb 29 spans a leap cycle). */
const SEARCH_WINDOW = 8 * 366 * 24 * 60 * MINUTE

/**
 * The first matching instant strictly after `after` (epoch milliseconds), or
 * `undefined` when the expression can never match again (e.g. `0 0 30 2 *`).
 */
export function nextCron(expression: string, after: number): number | undefined {
  const fields = parseCron(expression)
  const limit = after + SEARCH_WINDOW
  // Start at the next whole minute: a task due at 10:00 fires once, and the
  // claim advances `nextRunAt` — re-evaluating the same minute must never match.
  let candidate = Math.floor(after / MINUTE) * MINUTE + MINUTE
  while (candidate <= limit) {
    if (matches(fields, new Date(candidate))) return candidate
    candidate += MINUTE
  }
  return undefined
}

/** Render an instant as an ISO string for CLI/TUI output; `undefined` prints as `-`. */
export function formatInstant(value: number | undefined): string {
  if (value === undefined) return "-"
  return new Date(value).toISOString()
}
