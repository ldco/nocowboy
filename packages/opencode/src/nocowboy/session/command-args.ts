/**
 * Shared command argument parsers (`--max-turns` and friends).
 *
 * Extracted from `nocowboy/session/prompt.ts` so the `/autopilot` handler can
 * live in its own module without a circular import.
 */

/**
 * Strip `--max-turns N` (or `--turns N`) out of an argument list, returning
 * the parsed budget and the remaining words. Shared by /goal and /autopilot.
 */
export function parseMaxTurns(argv: string[]): { maxTurns?: number; words: string[] } {
  let maxTurns: number | undefined
  const words: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === "--max-turns" || token === "--turns") {
      const parsed = Number(argv[i + 1])
      if (Number.isFinite(parsed) && parsed > 0) {
        maxTurns = Math.floor(parsed)
        i++
      }
      continue
    }
    words.push(token)
  }
  return { maxTurns, words }
}
