// Deterministic markdown primitives shared by the audit reports and the
// feature evidence report.
//
// This module is deliberately dependency-free (node builtins only): the docs
// generator imports it from `scripts/generate-docs.ts`, so pulling the whole
// audit engine in would make the version gate depend on the audit graph. The
// renderers stay here once, so the audit report and the feature page cannot
// drift into two markdown dialects.

export type GitText = (args: readonly string[], cwd: string) => string | undefined

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export function defaultGitText(args: readonly string[], cwd: string): string | undefined {
  const result = Bun.spawnSync(["git", ...args], { killSignal: "SIGKILL", timeout: 60_000, cwd, stdout: "pipe", stderr: "ignore" })
  if (result.exitCode !== 0) return undefined
  const text = new TextDecoder().decode(result.stdout).trim()
  return text === "" ? undefined : text
}

/**
 * Deterministic date: explicit > last commit date > `SOURCE_DATE_EPOCH`. A
 * wall-clock fallback would make two runs differ, so it is refused instead.
 */
export function resolveReportDate(root: string, explicit?: string, git: GitText = defaultGitText): string {
  if (explicit !== undefined) {
    if (!ISO_DATE.test(explicit)) throw new Error(`--date must be YYYY-MM-DD, got "${explicit}"`)
    return explicit
  }
  const commitDate = (git ?? defaultGitText)(["log", "-1", "--format=%cs"], root)
  if (commitDate && ISO_DATE.test(commitDate)) return commitDate
  const epoch = process.env.SOURCE_DATE_EPOCH
  if (epoch && /^\d+$/.test(epoch)) {
    const date = new Date(Number(epoch) * 1000).toISOString().slice(0, 10)
    if (ISO_DATE.test(date)) return date
  }
  throw new Error("cannot determine a deterministic date: pass --date or set SOURCE_DATE_EPOCH")
}

/**
 * Locale-independent string order: UTF-16 code units, ascending.
 *
 * `String.prototype.localeCompare` depends on the host's default locale (and
 * on the ICU build), so a report that sorts with it can render different bytes
 * on a different machine. Every sort whose result reaches the artifact uses
 * this comparator instead, which is what makes "no locale" in the report
 * headers a fact rather than a hope.
 */
export function compareCodepoints(left: string, right: string): number {
  if (left === right) return 0
  return left < right ? -1 : 1
}

/** Escape a value for a markdown table cell. */
export function markdownCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\n/g, " ")
}

/** One `##` section of a markdown report. */
export interface MarkdownSection {
  heading: string
  lines: readonly string[]
}

/**
 * Render a deterministic markdown table. Column alignment is per position;
 * every cell is escaped, so a value containing `|` cannot break the table.
 */
export function renderMarkdownTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  align: readonly ("left" | "right")[] = [],
): string[] {
  const separator = headers.map((_, index) => (align[index] === "right" ? "---:" : "---"))
  return [
    `| ${headers.join(" | ")} |`,
    `| ${separator.join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(markdownCell).join(" | ")} |`),
  ]
}

/**
 * Render a report document from its title, bullet metadata and sections. The
 * audit report and the feature evidence report share this renderer, so the two
 * artifacts cannot drift into two markdown dialects.
 */
export function renderMarkdownDocument(input: {
  title: string
  /** A blockquote note printed directly under the title (ownership marker). */
  note?: string
  meta?: readonly string[]
  sections: readonly MarkdownSection[]
}): string {
  const lines: string[] = [input.title, ""]
  if (input.note) lines.push(`> ${input.note}`, "")
  if (input.meta && input.meta.length > 0) lines.push(...input.meta, "")
  for (const section of input.sections) {
    lines.push(`## ${section.heading}`, "", ...section.lines, "")
  }
  return lines.join("\n")
}
