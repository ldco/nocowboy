/**
 * Text-level code-quality detectors.
 *
 * These rules need no parser: they pin defect classes that are visible in the
 * source text and that the existing detectors do not cover:
 *
 *   - an empty catch block with no explanation swallows a failure;
 *   - an `as`-`any` assertion escapes the type system;
 *   - a `TODO`/`FIXME` comment marks documentation that no longer matches the
 *     code;
 *   - a test that sleeps or draws a random number depends on wall-clock timing
 *     or chance and is flaky by construction.
 *
 * The detectors return plain hits; `code-quality.ts` turns them into the
 * unified finding contract, so this module stays pure and is safe to import
 * from the pre-commit ratchet without loading a tree-sitter parser.
 *
 * Empty-catch detection is shared with `scripts/quality-ratchet.ts`; the
 * script and the audit rule must never drift.
 */

export interface CodeQualitySource {
  /** Repository-relative path, forward slashes. */
  path: string
  source: string
}

export interface TextHit {
  path: string
  /** 1-based line. */
  line: number
  /** Short human-readable detail used in the finding evidence. */
  detail: string
}

interface EmptyCatchScan {
  /** Every empty catch block, explained or not. */
  total: number
  /** Empty catch blocks with no explanation. */
  hits: TextHit[]
}

const EMPTY_CATCH = /catch\s*(\([^)]*\))?\s*\{/
const HAS_COMMENT = /\/\/|\/\*/

interface CatchBlock {
  lines: string[]
  body: string
}

function readCatchBlock(lines: readonly string[], index: number, line: string, afterBrace: string): CatchBlock {
  const closesHere = afterBrace.includes("}")
  const inlineBody = closesHere ? afterBrace.slice(0, afterBrace.indexOf("}")) : afterBrace
  const blockLines = [line]
  if (!closesHere) {
    for (let next = index + 1; next < lines.length; next++) {
      blockLines.push(lines[next] ?? "")
      if ((lines[next] ?? "").includes("}")) break
    }
  }
  const body = closesHere ? inlineBody : blockLines.slice(1).join("\n").replace(/\}\s*$/, "")
  return { lines: blockLines, body }
}

/**
 * Find empty catch blocks without a comment explaining why swallowing is
 * correct. A trailing comment counts, so a catch block with `/* expected *\/` is clean.
 */
export function findUncommentedEmptyCatches(files: readonly CodeQualitySource[]): EmptyCatchScan {
  const hits: TextHit[] = []
  let total = 0
  for (const file of files) {
    const lines = file.source.split("\n")
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index] ?? ""
      const match = line.match(EMPTY_CATCH)
      if (!match) continue
      // How much of the block is on this line after `{`, and is it closed here?
      const afterBrace = line.slice((match.index ?? 0) + match[0].length)
      const block = readCatchBlock(lines, index, line, afterBrace)
      if (block.body.trim().length !== 0) continue
      total++
      const hasComment = HAS_COMMENT.test(line) || HAS_COMMENT.test(block.lines.join("\n"))
      if (hasComment) continue
      hits.push({ path: file.path, line: index + 1, detail: "catch block is empty and has no explanation" })
    }
  }
  return { total, hits }
}

const AS_ANY = /\bas\s+any\b/

/** Find `as`-`any` assertions; the count is ratcheted, never auto-fixed. */
export function findAsAnyHits(files: readonly CodeQualitySource[]): TextHit[] {
  const hits: TextHit[] = []
  for (const file of files) {
    const lines = file.source.split("\n")
    lines.forEach((line, index) => {
      if (!AS_ANY.test(line)) return
      hits.push({ path: file.path, line: index + 1, detail: "`as`-`any` assertion escapes the type system" })
    })
  }
  return hits
}

const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|#|<!--|--)\s*(.*)$/
const STALE_MARKER = /\b(TODO|FIXME|HACK|XXX)\b/

/**
 * Find stale-work markers in comments only. Restricting the scan to comment
 * lines keeps the word inside a string literal or a Markdown link from being
 * reported as a source defect.
 */
export function findStaleTodoHits(file: CodeQualitySource): TextHit[] {
  const hits: TextHit[] = []
  const lines = file.source.split("\n")
  lines.forEach((line, index) => {
    const comment = line.match(COMMENT_LINE)
    if (!comment) return
    const marker = (comment[1] ?? "").match(STALE_MARKER)
    if (!marker) return
    hits.push({
      path: file.path,
      line: index + 1,
      detail: `${marker[1]} comment marks unfinished or stale work`,
    })
  })
  return hits
}

const TEST_PATH = /(^|\/)(test|tests|__tests__|spec|specs)\//
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/

/** True for a test file by directory convention or `*.test.*`/`*.spec.*`. */
export function isTestPath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/")
  return TEST_PATH.test(normalized) || TEST_FILE.test(normalized)
}

const FLAKY_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bBun\.sleep\s*\(/, reason: "waits on wall-clock time (`Bun.sleep`)" },
  { pattern: /\bMath\.random\s*\(/, reason: "draws a random number (`Math.random`)" },
]

/**
 * Find non-deterministic test inputs. Only the two unambiguous classes are
 * reported: a sleep and an unseeded random draw. A raw `setTimeout` is not
 * reported because it is the normal way to drive fake timers.
 */
export function findFlakyTestHits(file: CodeQualitySource): TextHit[] {
  if (!isTestPath(file.path)) return []
  const hits: TextHit[] = []
  const lines = file.source.split("\n")
  lines.forEach((line, index) => {
    for (const entry of FLAKY_PATTERNS) {
      if (!entry.pattern.test(line)) continue
      hits.push({ path: file.path, line: index + 1, detail: `test ${entry.reason}` })
      return
    }
  })
  return hits
}
