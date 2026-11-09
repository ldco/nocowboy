/**
 * Prompt contract for the semantic audit.
 *
 * The deterministic audit already proved what rules can prove. The semantic
 * agent gets the remaining surface: structure from the knowledge graph and the
 * findings already known for the zone, and is asked only for defects that need
 * judgement — broken logic, races, wrong conditions, broken invariants.
 *
 * The prompt is language-aware: the language pack supplies the language id,
 * its idioms and its typical defects. Style, formatting and naming are
 * explicitly out of scope, because those are rule territory and would drown the
 * semantic signal.
 *
 * Source truth is now a bounded context bundle: a reviewer cannot find a wrong
 * condition without the condition. The bundle is assembled and budgeted by
 * `audit/context/`, redacted there, and carried in the slice; this renderer
 * never reads a file.
 *
 * Pure: the renderer receives a slice, never the filesystem.
 */

import type { LanguagePack } from "../languages/types"
import type { Requirement } from "../requirements"
import { renderRequirementsForZone, REQUIREMENTS_SECTION } from "../requirements"
import { DOMAIN_REGISTRY, renderDomainPrompt, type AuditDomainId } from "../routing"
import type { StackPromptSection } from "../stacks/types"
import { renderAuditContext, SOURCE_CONTEXT_SECTION } from "../context/render"
import type { SemanticSlice, SliceEdge, SliceSymbol } from "./slice"
import { renderSemanticCodeQualitySection } from "./code-quality"
import { renderSemanticSecuritySection } from "./security"
import { renderSemanticLegalSection } from "../legal/semantic"
import { renderUiSemanticSection } from "../ui/semantic"
import { renderSemanticDevopsSection } from "./devops"

export type SemanticPromptPack = Pick<LanguagePack, "language" | "title" | "idioms">

/** Section headers, exported so tests pin the contract instead of prose. */
export const SEMANTIC_PROMPT_SECTIONS = {
  language: "## Language",
  domain: "## Domain focus",
  requirements: REQUIREMENTS_SECTION,
  stacks: "## Stack pack focus",
  classes: "## Semantic defect classes",
  forbidden: "## Forbidden findings",
  codeQuality: "## Code-quality focus",
  devops: "## DevOps topology focus",
  legal: "## Legal (152-ФЗ) focus",
  ui: "## UI/UX focus",
  security: "## Security focus",
  idioms: "## Idioms and typical defects",
  graph: "## Graph slice",
  context: SOURCE_CONTEXT_SECTION,
  deterministic: "## Deterministic findings in the zone",
  output: "## Output contract",
} as const

/** The only defect classes a semantic pass may report. */
export const SEMANTIC_DEFECT_CLASSES = [
  {
    id: "logic",
    description: "the code computes something other than what the surrounding contract requires",
  },
  {
    id: "race",
    description: "concurrent or interleaved execution makes the result depend on timing",
  },
  {
    id: "wrong-condition",
    description: "a guard, comparison or branch selects the wrong case, including off-by-one and inverted checks",
  },
  {
    id: "broken-invariant",
    description: "a documented or implied invariant is violated at a boundary, across retries or on an error path",
  },
] as const

interface SemanticPromptInput {
  language: string
  pack: SemanticPromptPack
  slice: SemanticSlice
  /** Specialist domain from the routing matrix. */
  domain?: AuditDomainId
  /** Requirements mapped to this zone; the finding contract cites one. */
  requirements?: readonly Requirement[]
  /** Prompt recipes of the detected StackPacks for this zone. */
  stacks?: readonly StackPromptSection[]
}

function code(value: string): string {
  return `\`${value.replace(/`/g, "'")}\``
}

function renderSymbol(symbol: SliceSymbol): string {
  return `- ${code(symbol.id)} (${code(symbol.path)})`
}

function renderEdge(edge: SliceEdge): string {
  return `- ${code(edge.from)} -> ${code(edge.to)} [${edge.confidence}]`
}

function renderList(title: string, items: readonly string[], empty = "none"): string[] {
  return [title, "", ...(items.length > 0 ? items.map((item) => `- ${item}`) : [`- ${empty}`]), ""]
}

function renderStackPrompt(stacks: readonly StackPromptSection[]): string[] {
  const lines = [SEMANTIC_PROMPT_SECTIONS.stacks, ""]
  if (stacks.length === 0) {
    lines.push("- no stack pack was detected in this zone", "")
    return lines
  }
  for (const stack of stacks) {
    lines.push(`### ${stack.title} (${code(stack.id)})`, "")
    lines.push("Framework focus:", "")
    for (const item of stack.focus) lines.push(`- ${item}`)
    lines.push("")
    lines.push("Framework idioms:", "")
    for (const item of stack.idioms) lines.push(`- ${item}`)
    lines.push("")
    lines.push("Context recipe:", "")
    for (const item of stack.contextRecipe) lines.push(`- ${item}`)
    lines.push("")
  }
  return lines
}

/**
 * Render the complete agent input. Every byte here is derived from graph
 * metadata, the language pack and the deterministic findings; no source line is
 * ever read or embedded.
 */
export function renderSemanticPrompt(input: SemanticPromptInput): string {
  const { slice } = input
  const lines: string[] = []
  lines.push(`# Semantic audit — subsystem ${code(slice.subsystem)}`, "")
  lines.push(
    "You are the semantic pass of a deterministic audit. The rule engine already ran over this zone and reported the findings below. Look only for defects a rule cannot prove: reasoning errors, concurrency, wrong conditions and violated invariants.",
    "",
    "You receive a knowledge-graph slice and a bounded, redacted source context. Do not claim to have read a file beyond the snippets shown; every claim must be derivable from the snippets, the call chains and the listed findings. If the context says it was truncated, do not assume the missing code is correct.",
    "",
  )

  lines.push(SEMANTIC_PROMPT_SECTIONS.language, "")
  lines.push(`language: ${code(input.language.trim().toLowerCase() || "unknown")} (${input.pack.title})`, "")

  if (input.domain) {
    lines.push(...renderDomainPrompt(DOMAIN_REGISTRY[input.domain]).split("\n"), "")
  } else {
    lines.push(SEMANTIC_PROMPT_SECTIONS.domain, "", "- no specialist domain was selected for this zone", "")
  }

  if (input.requirements) {
    lines.push(renderRequirementsForZone(input.requirements))
  } else {
    lines.push(SEMANTIC_PROMPT_SECTIONS.requirements, "", "- the requirements context was not supplied for this zone", "")
  }

  lines.push(...renderStackPrompt(input.stacks ?? []))

  lines.push(SEMANTIC_PROMPT_SECTIONS.classes, "")
  for (const defect of SEMANTIC_DEFECT_CLASSES) lines.push(`- ${code(defect.id)}: ${defect.description}`)
  lines.push("")

  lines.push(SEMANTIC_PROMPT_SECTIONS.forbidden, "")
  lines.push(
    "- Style, formatting, naming, spelling, documentation and import ordering are out of scope.",
    "- Type-checker, linter and quality-ratchet findings are out of scope; they are deterministic.",
    "- Do not repeat a deterministic finding listed below; it is already reported.",
    "- Do not report a defect you cannot attach evidence to.",
    "",
  )

  lines.push(...renderSemanticCodeQualitySection())
  lines.push(...renderSemanticDevopsSection())

  lines.push(...renderSemanticLegalSection())

  lines.push(...renderUiSemanticSection())

  lines.push(...renderSemanticSecuritySection())

  lines.push(...renderList(SEMANTIC_PROMPT_SECTIONS.idioms, input.pack.idioms))
  lines.push(
    `Idioms and typical defects for ${input.pack.title}; treat them as places to look, not as findings by themselves.`,
    "",
  )

  lines.push(SEMANTIC_PROMPT_SECTIONS.graph, "")
  lines.push(
    `Slice: ${slice.files.length} file(s), ${slice.stats.symbols} symbol(s), ${slice.stats.callEdges} call(s), ${slice.stats.importEdges} import(s)${slice.stats.truncated ? " (bounded; the rest is omitted)" : ""}.`,
    "",
  )
  lines.push(`### Symbols (${slice.symbols.length})`, "")
  if (slice.symbols.length === 0) lines.push("- none")
  else for (const symbol of slice.symbols) lines.push(renderSymbol(symbol))
  lines.push("")
  lines.push(`### Calls (${slice.callEdges.length})`, "")
  if (slice.callEdges.length === 0) lines.push("- none")
  else for (const edge of slice.callEdges) lines.push(renderEdge(edge))
  lines.push("")
  lines.push(`### Imports (${slice.importEdges.length})`, "")
  if (slice.importEdges.length === 0) lines.push("- none")
  else for (const edge of slice.importEdges) lines.push(renderEdge(edge))
  lines.push("")
  lines.push("Zone files:", "")
  lines.push(...(slice.files.length > 0 ? slice.files.map((file) => `- ${code(file)}`) : ["- none"]), "")

  lines.push(renderAuditContext(slice.context))

  lines.push(SEMANTIC_PROMPT_SECTIONS.deterministic, "")
  if (slice.findings.length === 0) {
    lines.push("- none", "")
  } else {
    for (const finding of slice.findings) {
      lines.push(
        `- ${code(`${finding.path}:${finding.line}`)} ${code(`${finding.language}/${finding.ruleId}`)} ${finding.message}`,
      )
    }
    lines.push("")
  }

  lines.push(SEMANTIC_PROMPT_SECTIONS.output, "")
  lines.push(
    "Return only JSON: either an array of findings or `{ \"findings\": [...] }`. Return an empty array when the zone is clean.",
    "",
    "Every finding must contain all of these fields:",
    "",
    "- `claim` — one sentence naming the defect and the invariant it breaks.",
    "- `file` — repository-relative path inside the zone (required).",
    "- `line` — 1-based integer line inside that file (required).",
    "- `evidence` — non-empty array of strings; each item quotes graph metadata, a provided source snippet or a deterministic finding that supports the claim.",
    "- `repro` — non-empty steps or command that would expose the defect.",
    "- `confidence` — must be `\"hypothesis\"`; a semantic claim is unverified until the adversarial verifier proves it.",
    "- `requirementId` — required when this zone lists requirements; cite the exact id the defect violates.",
    "- `symbol` — optional symbol id from the slice.",
    "",
    "A finding missing `evidence`, `file:line`, `repro` or (when requirements are listed) `requirementId` is discarded by the validator and never reaches the report.",
  )
  return lines.join("\n")
}
