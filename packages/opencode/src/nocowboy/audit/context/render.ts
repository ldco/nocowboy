/**
 * Render the context bundle as prompt-ready text.
 *
 * Rendering is part of the contract, not presentation: the byte budget is
 * measured on this exact output, and the truncation marker is emitted here so a
 * clipped context can never look complete. Ordering is stable — snippets keep
 * selection order (changed, hop, definition, then related categories), while
 * metadata is sorted.
 */

import { neutralizeUntrusted, TRUST_BOUNDARY_HEADING, TRUST_BOUNDARY_NOTICE } from "../sandbox/injection"
import { describeStackBoundary } from "./stackpack"
import type { ContextBundle, ContextDiff, ContextSnippet, StackPackBoundary } from "./types"

/** Section header shared with `semantic/prompt.ts`. */
export const SOURCE_CONTEXT_SECTION = "## Source context"

function extensionOf(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1)
  const dot = base.lastIndexOf(".")
  return dot === -1 ? "" : base.slice(dot + 1).toLowerCase()
}

const FENCE_LANGUAGE: Readonly<Record<string, string>> = {
  cjs: "javascript",
  js: "javascript",
  jsx: "jsx",
  json: "json",
  jsonc: "json",
  md: "markdown",
  mdx: "markdown",
  mjs: "javascript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "bash",
  ts: "typescript",
  tsx: "tsx",
  yml: "yaml",
  yaml: "yaml",
  zsh: "bash",
}

function fenceFor(lines: readonly string[]): string {
  let longest = 0
  for (const line of lines) {
    const runs = line.match(/`+/g) ?? []
    for (const run of runs) longest = Math.max(longest, run.length)
  }
  return "`".repeat(Math.max(3, longest + 1))
}

function fence(path: string, lines: readonly string[]): string[] {
  const marker = fenceFor(lines)
  const language = FENCE_LANGUAGE[extensionOf(path)] ?? extensionOf(path)
  return [`${marker}${language}`, ...lines, marker]
}

/** Render one snippet block. Used by the builder to measure the budget exactly. */
export function renderContextSnippet(snippet: ContextSnippet): string {
  const lines: string[] = []
  lines.push(`### \`${snippet.path}\` lines ${snippet.startLine}-${snippet.endLine} [${snippet.reason}]`)
  if (snippet.lines.length === 0) lines.push("- empty")
  else lines.push(...fence(snippet.path, snippet.lines.map(neutralizeUntrusted)))
  if (snippet.truncated) lines.push(`[snippet truncated at line ${snippet.endLine}]`)
  return lines.join("\n")
}

/** Render one diff block. */
export function renderContextDiff(diff: ContextDiff): string {
  const lines = diff.text.split("\n").map(neutralizeUntrusted)
  const rendered = [`### diff \`${diff.path}\``, ...fence(`${diff.path}.diff`, lines)]
  if (diff.truncated) rendered.push("[diff truncated by the context budget]")
  return rendered.join("\n")
}

function renderBoundaries(boundaries: readonly StackPackBoundary[]): string[] {
  if (boundaries.length === 0) return ["Stacks: none detected."]
  return [`Stacks: ${boundaries.map(describeStackBoundary).join("; ")}`]
}

function renderCallChains(chains: ContextBundle["callChains"]): string[] {
  const lines = [`### Call chains (${chains.length})`, ""]
  if (chains.length === 0) lines.push("- none")
  else {
    for (const chain of chains) {
      lines.push(`- ${chain.nodes.map((node) => `\`${node}\``).join(" -> ")} [${chain.confidence}]`)
    }
  }
  lines.push("")
  return lines
}

function renderDefinitions(definitions: ContextBundle["definitions"]): string[] {
  const lines = [`### Definitions in the zone (${definitions.length})`, ""]
  if (definitions.length === 0) lines.push("- none")
  else {
    for (const definition of definitions) lines.push(`- \`${definition.id}\` (${definition.path})`)
  }
  lines.push("")
  return lines
}

function renderDiffs(diffs: ContextBundle["diffs"]): string[] {
  const lines: string[] = []
  for (const diff of diffs) {
    lines.push(renderContextDiff(diff))
    lines.push("")
  }
  return lines
}

function renderSnippets(snippets: ContextBundle["snippets"]): string[] {
  const lines = [`### Source snippets (${snippets.length})`, ""]
  if (snippets.length === 0) lines.push("- none")
  else {
    for (const snippet of snippets) {
      lines.push(renderContextSnippet(snippet))
      lines.push("")
    }
  }
  return lines
}

function renderUnreadable(unreadable: readonly string[]): string[] {
  if (unreadable.length === 0) return []
  return [
    `### Unreadable files (${unreadable.length})`,
    "",
    "Selected files the reader could not return (missing, binary or oversized); their source is absent, not assumed clean.",
    "",
    ...unreadable.map((path) => `- \`${path}\``),
    "",
  ]
}

function renderRelated(bundle: ContextBundle): string[] {
  const lines: string[] = []
  for (const [title, paths] of [
    ["Relevant tests", bundle.tests],
    ["Relevant docs", bundle.docs],
    ["Relevant config", bundle.config],
  ] as const) {
    lines.push(`### ${title} (${paths.length})`, "")
    if (paths.length === 0) lines.push("- none")
    else for (const path of paths) lines.push(`- \`${path}\``)
    lines.push("")
  }
  return lines
}

/** Render the full context section, including every explicit truncation marker. */
export function renderAuditContext(bundle: ContextBundle | undefined): string {
  const lines: string[] = [SOURCE_CONTEXT_SECTION, ""]
  lines.push(TRUST_BOUNDARY_HEADING, "")
  lines.push(TRUST_BOUNDARY_NOTICE, "")
  if (!bundle) {
    lines.push("No source context was assembled for this subsystem.", "")
    return lines.join("\n")
  }

  const truncated = bundle.budget.truncated
  lines.push(`Context hash: \`sha256:${bundle.hash}\``)
  lines.push(
    `Budget: ${bundle.budget.usedBytes}/${bundle.budget.maxBytes} bytes — ${truncated ? "truncated" : "complete"}.`,
  )
  if (truncated) {
    const dropped = bundle.budget.dropped.length === 0 ? "" : `; dropped: ${bundle.budget.dropped.join(", ")}`
    lines.push(`[context truncated: the source excerpt was cut to the byte budget${dropped}]`)
  }
  lines.push("")
  lines.push(...renderBoundaries(bundle.boundaries))
  if (bundle.fileBoundaries.length > 0) {
    lines.push(`Framework roles: ${bundle.fileBoundaries.map((entry) => `${entry.path}=${entry.role}`).join(", ")}`)
  }
  lines.push("")

  lines.push(...renderCallChains(bundle.callChains))
  lines.push(...renderDefinitions(bundle.definitions))
  lines.push(...renderDiffs(bundle.diffs))
  lines.push(...renderSnippets(bundle.snippets))
  lines.push(...renderUnreadable(bundle.unreadable))
  lines.push(...renderRelated(bundle))
  return lines.join("\n")
}
