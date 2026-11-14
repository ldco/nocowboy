/**
 * Markdown control-line unwrapping and fence detection.
 *
 * Kept apart from `router.ts` so the directive parser stays small and the two
 * pure line rules can be tested without the rest of the router.
 */

/** Markdown markers a model wraps a control line in: `#route: x`, **#route: x**. */
const WRAP_MARKERS = ["`", "*", "_"] as const

/** Longest-first so `**` wins over a lone `*`. */
const OPEN_MARKERS = ["```", "**", "__", "`", "*", "_"] as const

/** Punctuation a model puts between an inline directive and its explanation. */
const TAIL_SEPARATORS = /^[\s:—–\-,.;]+/

/**
 * Unwrap one line from a symmetric markdown emphasis or inline-code marker.
 *
 * Models style control lines: a reviewer wrote `` `#route: auto ...` `` and the
 * literal backtick defeated the parser, so the session stayed on the reviewer
 * instead of returning to auto (2026-11-12). Only a symmetric wrapper is
 * removed and only whole-marker pairs match, so ordinary prose is untouched.
 * Fenced blocks are handled separately: a directive shown there is an example.
 */
export function unwrapControlLine(line: string): string {
  let text = line.trim()
  for (;;) {
    const marker = WRAP_MARKERS.find(
      (candidate) => text.length >= candidate.length * 2 && text.startsWith(candidate) && text.endsWith(candidate),
    )
    if (!marker) break
    text = text.slice(marker.length, -marker.length).trim()
  }

  // Inline control line with trailing prose: "`#route: worker` — do it".
  // The symmetric loop above only matches a line that ENDS with the marker, so
  // a styled directive followed by an explanation stayed invisible and the
  // chain silently stopped (2026-11-12, third occurrence in one session). The
  // wrapped `#route:` prefix is still the control line; the explanation after
  // the closing marker becomes its description.
  for (const marker of OPEN_MARKERS) {
    if (!text.startsWith(marker)) continue
    const inner = text.slice(marker.length)
    if (!inner.startsWith("#route:")) continue
    const close = inner.indexOf(marker)
    if (close === -1) return text
    const header = inner.slice(0, close).trim()
    const tail = inner.slice(close + marker.length).trim().replace(TAIL_SEPARATORS, "")
    return tail ? `${header} ${tail}` : header
  }
  return text
}

/**
 * Indices of lines inside a fenced code block. A `#route:` line shown inside a
 * fence is documentation, not a handoff — removing or executing it would make
 * an example act as a real directive.
 */
export function fencedLineIndices(lines: readonly string[]): Set<number> {
  const fenced = new Set<number>()
  let marker: string | undefined
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(lines[i] ?? "")?.[1]
    if (marker === undefined) {
      if (fence) {
        marker = fence
        fenced.add(i)
      }
      continue
    }
    fenced.add(i)
    if (fence && fence[0] === marker[0] && fence.length >= marker.length) marker = undefined
  }
  return fenced
}
