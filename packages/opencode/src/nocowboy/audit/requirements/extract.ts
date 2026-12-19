/**
 * Requirement extraction from the sources a repository already keeps.
 *
 * Extraction is textual and deterministic on purpose: a model that invents
 * requirements cannot be held accountable, and an audit that invents them is
 * worse than one that names a gap. The parsers are narrow and documented:
 *
 *   - AGENTS.md — imperative bullets under a heading;
 *   - docs/PRINCIPLES.md — `### Pn. Title — ENFORCED|ADVISORY` blocks;
 *   - docs/adr/*.md — the `## Decision` paragraph of each ADR;
 *   - docs/roadmap.json — AC checkboxes and verify directives of implemented
 *     (`done`/`merged`) features only: a planned AC is not a current promise;
 *   - the ProjectProfile — one requirement per detected stack and per module.
 *
 * Every id is stable: it is derived from the source, the heading/feature and
 * the position inside that anchor, never from a line number. Two runs over the
 * same tree produce the same ids.
 */

import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import type { Requirement, RequirementRef, RequirementSource } from "./types"

/** Bound so a verbose AGENTS.md cannot turn the prompt into a document dump. */
const MAX_AGENTS_REQUIREMENTS = 120
const MAX_PRINCIPLES_REQUIREMENTS = 40
const MAX_ADR_REQUIREMENTS = 40
const MAX_ROADMAP_REQUIREMENTS = 120
const MAX_TEXT = 400

export interface ProfileRequirementInput {
  /** Detected stack or profile id. */
  id: string
  title: string
  /** Package/module root the stack was detected in; empty is the repository root. */
  root: string
}

export interface ExtractRequirementsInput {
  root: string
  /** Detected stacks from the ProjectProfile; one requirement per stack. */
  stacks?: readonly ProfileRequirementInput[]
  /** Project modules; one context requirement per module when no stack covers it. */
  modules?: readonly { name: string; root: string }[]
  /** Injected reader; defaults to `fs`. Tests supply an in-memory tree. */
  read?: (path: string) => string | undefined
}

export interface ExtractRequirementsResult {
  requirements: Requirement[]
  /** Sources that were present and read. */
  sources: RequirementSource[]
}

function defaultRead(path: string): string | undefined {
  try {
    return readFileSync(path, "utf-8")
  } catch {
    return undefined
  }
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim()
}

/** A short, filesystem- and id-safe slug; Cyrillic falls back to a text hash. */
export function slugify(value: string): string {
  const ascii = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (ascii) return ascii.slice(0, 60)
  return createHash("sha256").update(value.trim().toLowerCase()).digest("hex").slice(0, 8)
}

function bounded(value: string, max = MAX_TEXT): string {
  const text = normalizeText(value)
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

/** A line that states a rule rather than describing something. */
const IMPERATIVE =
  /\b(?:must|never|always|required?|require|shall|should|do not|don't|forbidden|prohibited|ensures?)\b|(?:обязан|запрещ|никогда|всегда|нельзя|не\s+должен|должен|требует)/i

function isImperative(line: string): boolean {
  return IMPERATIVE.test(line)
}

interface Line {
  text: string
  number: number
}

/** Split lines, marking code fences so a snippet is never read as a requirement. */
function linesOutsideFences(source: string): Array<Line & { fenced: boolean }> {
  const out: Array<Line & { fenced: boolean }> = []
  let fenced = false
  source.split("\n").forEach((text, index) => {
    if (/^\s*(```|~~~)/.test(text)) {
      fenced = !fenced
      out.push({ text, number: index + 1, fenced: true })
      return
    }
    out.push({ text, number: index + 1, fenced })
  })
  return out
}

function extractAgents(path: string, source: string): Requirement[] {
  const requirements: Requirement[] = []
  const lines = linesOutsideFences(source)
  let heading = "root"
  let index = 0
  for (const line of lines) {
    if (line.fenced) continue
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line.text)
    if (headingMatch) {
      heading = normalizeText(headingMatch[2] ?? heading)
      index = 0
      continue
    }
    const bullet = /^\s*(?:[-*+]|\d+\.)\s+(.+)$/.exec(line.text)
    if (!bullet) continue
    const text = normalizeText(bullet[1] ?? "")
    if (text.length < 12 || !isImperative(text)) continue
    index += 1
    if (index > MAX_AGENTS_REQUIREMENTS) break
    const id = `req.agents.${slugify(heading)}.${index}`
    requirements.push({
      id,
      source: "agents",
      title: bounded(text, 100),
      text: bounded(text),
      refs: [{ path, line: line.number }],
      subsystems: [],
      files: [],
    })
  }
  return requirements
}

function extractPrinciples(path: string, source: string): Requirement[] {
  const requirements: Requirement[] = []
  const lines = linesOutsideFences(source)
  let current: { id: string; title: string; level: string; start: number } | undefined
  let body: string[] = []
  let gate: string | undefined
  const flush = (): void => {
    if (!current) return
    const text = gate ?? body.find((line) => line.trim() !== "" && !line.startsWith("**")) ?? current.title
    requirements.push({
      id: current.id,
      source: "principles",
      title: bounded(`${current.title} (${current.level})`, 100),
      text: bounded(text),
      refs: [{ path, line: current.start }],
      subsystems: [],
      files: [],
    })
    current = undefined
    body = []
    gate = undefined
  }
  for (const line of lines) {
    if (line.fenced) continue
    const match = /^###\s+(P\d+)\.\s*(.+?)(?:\s+—\s+(ENFORCED|ADVISORY))?\s*$/.exec(line.text)
    if (match) {
      flush()
      current = {
        id: `req.principles.${(match[1] ?? "").toLowerCase()}`,
        title: normalizeText(match[2] ?? ""),
        level: match[3] ?? "ADVISORY",
        start: line.number,
      }
      continue
    }
    if (!current) continue
    const gateMatch = /^\s*\*\*Гейт:\*\*\s*(.+)$/.exec(line.text)
    if (gateMatch) {
      gate = normalizeText(gateMatch[1] ?? "")
      continue
    }
    body.push(line.text)
  }
  flush()
  return requirements.slice(0, MAX_PRINCIPLES_REQUIREMENTS)
}

function extractAdr(path: string, source: string, file: string): Requirement | undefined {
  const number = /^(?:ADR-)?(\d+)/i.exec(file)?.[1]
  if (!number) return undefined
  const lines = linesOutsideFences(source)
  const titleLine = lines.find((line) => /^#\s+/.test(line.text) && !line.fenced)
  const title = titleLine ? normalizeText(titleLine.text.replace(/^#\s+/, "")) : file.replace(/\.md$/, "")
  let inDecision = false
  const decision: string[] = []
  for (const line of lines) {
    if (line.fenced) continue
    if (/^##\s+/.test(line.text)) {
      inDecision = /^##\s+Decision\b/i.test(line.text)
      continue
    }
    if (!inDecision) continue
    if (normalizeText(line.text) === "") continue
    decision.push(normalizeText(line.text))
    if (decision.length >= 3) break
  }
  const text = decision.length > 0 ? decision.join(" ") : title
  return {
    id: `req.adr.${number}`,
    source: "adr",
    title: bounded(title, 100),
    text: bounded(text),
    refs: [{ path }],
    subsystems: [],
    files: [],
  }
}

interface RoadmapFeature {
  id?: unknown
  status?: unknown
  notes?: unknown
  verify?: unknown
}

function implemented(status: unknown): boolean {
  return status === "done" || status === "merged"
}

function extractRoadmap(
  path: string,
  source: string,
): { requirements: Requirement[]; sources: RequirementSource[] } {
  let data: { features?: unknown }
  try {
    data = JSON.parse(source) as { features?: unknown }
  } catch {
    return { requirements: [], sources: [] }
  }
  if (!Array.isArray(data.features)) return { requirements: [], sources: [] }
  const requirements: Requirement[] = []
  const sources = new Set<RequirementSource>()
  for (const raw of data.features as RoadmapFeature[]) {
    if (!implemented(raw.status)) continue
    const feature = typeof raw.id === "string" ? raw.id.trim() : ""
    if (!feature) continue
    const notes = typeof raw.notes === "string" ? raw.notes : ""
    const acLines = acSection(notes)
    acLines.forEach((text, index) => {
      requirements.push({
        id: `req.ac.${slugify(feature)}.${index + 1}`,
        source: "ac",
        title: bounded(text, 100),
        text: bounded(text),
        refs: [{ path }],
        feature,
        subsystems: [],
        files: [],
      })
      sources.add("ac")
    })
    if (Array.isArray(raw.verify)) {
      raw.verify.forEach((directive, index) => {
        if (!directive || typeof directive !== "object") return
        const value = directive as { type?: unknown; command?: unknown; path?: unknown }
        const statement =
          typeof value.command === "string"
            ? value.command
            : typeof value.path === "string"
              ? `the file ${value.path} must exist`
              : undefined
        if (!statement) return
        requirements.push({
          id: `req.verify.${slugify(feature)}.${index + 1}`,
          source: "verify",
          title: bounded(statement, 100),
          text: bounded(statement),
          refs: [{ path }],
          feature,
          subsystems: [],
          files: typeof value.path === "string" ? [value.path] : [],
        })
        sources.add("verify")
      })
    }
    if (requirements.length >= MAX_ROADMAP_REQUIREMENTS) break
  }
  return { requirements: requirements.slice(0, MAX_ROADMAP_REQUIREMENTS), sources: [...sources] }
}

/** AC lines under a `## AC` / `## Acceptance` section, checkbox or bullet. */
function acSection(notes: string): string[] {
  const lines = notes.split("\n")
  let inAc = false
  const out: string[] = []
  for (const line of lines) {
    if (/^##\s+/.test(line)) {
      inAc = /^##\s+(?:AC|Acceptance(?:\s+criteria)?)\b/i.test(line)
      continue
    }
    if (!inAc) continue
    const match = /^\s*[-*]\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(line)
    if (!match) continue
    const text = normalizeText(match[1] ?? "")
    if (text) out.push(text)
  }
  return out
}

function moduleRequirement(root: string, name: string, moduleRoot: string): Requirement {
  const where = moduleRoot === "" ? "the repository root" : `module ${moduleRoot}`
  return {
    id: `req.profile.module.${slugify(name)}`,
    source: "profile",
    title: bounded(`Module ${name} keeps its contract`, 100),
    text: bounded(
      `Code in ${where} must keep its public contract, its tests and the repository principles; a change that breaks them is a defect.`,
    ),
    refs: [{ path: root === "" ? "" : root }],
    subsystems: [name],
    files: [],
  }
}

function stackRequirement(input: ProfileRequirementInput): Requirement {
  const where = input.root === "" ? "the repository root" : input.root
  return {
    id: `req.profile.${slugify(input.id)}`,
    source: "profile",
    title: bounded(`${input.title} idioms apply`, 100),
    text: bounded(
      `The detected stack ${input.title} (${where}) must follow its framework idioms and the StackPack security rules; a pattern that violates them is a defect.`,
    ),
    refs: [{ path: input.root === "" ? "." : input.root }],
    subsystems: [],
    files: [],
  }
}

/**
 * Extract every requirement from the repository's own sources. Missing sources
 * contribute nothing; a malformed one is skipped by its parser, never guessed.
 */
export function extractRequirements(input: ExtractRequirementsInput): ExtractRequirementsResult {
  const read = input.read ?? ((path: string) => defaultRead(join(input.root, path)))
  const requirements: Requirement[] = []
  const sources = new Set<RequirementSource>()

  const agents = read("AGENTS.md")
  if (agents !== undefined) {
    requirements.push(...extractAgents("AGENTS.md", agents))
    sources.add("agents")
  }

  const principles = read("docs/PRINCIPLES.md")
  if (principles !== undefined) {
    requirements.push(...extractPrinciples("docs/PRINCIPLES.md", principles))
    sources.add("principles")
  }

  const adrDir = join(input.root, "docs", "adr")
  if (existsSync(adrDir)) {
    const files = readdirSync(adrDir)
      .filter((file) => /^(?:ADR-\d+|\d{3}-).*\.md$/i.test(file))
      .sort()
    for (const file of files) {
      const source = read(`docs/adr/${file}`)
      if (source === undefined) continue
      const requirement = extractAdr(`docs/adr/${file}`, source, file)
      if (requirement) {
        requirements.push(requirement)
        sources.add("adr")
      }
    }
  }

  const roadmap = read("docs/roadmap.json")
  if (roadmap !== undefined) {
    const extracted = extractRoadmap("docs/roadmap.json", roadmap)
    requirements.push(...extracted.requirements)
    for (const source of extracted.sources) sources.add(source)
  }

  appendProfileRequirements(input, requirements, sources)
  return { requirements: dedupeById(requirements), sources: [...sources] }
}

function appendProfileRequirements(input: ExtractRequirementsInput, requirements: Requirement[], sources: Set<RequirementSource>): void {
  const covered = new Set<string>()
  for (const stack of input.stacks ?? []) {
    requirements.push(stackRequirement(stack)); sources.add("profile"); covered.add(stack.root)
  }
  for (const module of input.modules ?? []) {
    if (covered.has(module.root)) continue
    requirements.push(moduleRequirement(input.root, module.name, module.root)); sources.add("profile")
  }
}

function dedupeById(requirements: readonly Requirement[]): Requirement[] {
  const seen = new Set<string>()
  const out: Requirement[] = []
  for (const requirement of requirements) {
    if (seen.has(requirement.id)) continue
    seen.add(requirement.id)
    out.push(requirement)
  }
  return out.sort((left, right) => left.id.localeCompare(right.id))
}
