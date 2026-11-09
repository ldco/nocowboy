/**
 * RequirementsContext: extract, map, and render the requirements a code audit
 * is about to check.
 *
 * The bundle is deterministic. Its hash covers ids, text and mapping, so a
 * semantic cache can prove it is replaying an answer produced against the same
 * requirements; a changed requirement invalidates the cached zone.
 *
 * Rendering is per zone, not global: the agent sees the requirements mapped to
 * its own subsystem and nothing else. A cell with no mapped requirement is
 * reported `unchecked` by the caller instead of being audited against an empty
 * contract.
 */

import { createHash } from "node:crypto"
import { extractRequirements, type ProfileRequirementInput } from "./extract"
import { mapRequirements, moduleFor, requirementAppliesTo } from "./map"
import type { Requirement, RequirementMappingInput, RequirementsContext } from "./types"

export const REQUIREMENTS_SECTION = "## Requirements"

const MAX_RENDER_CHARS = 6000
const MAX_TEXT_PER_REQUIREMENT = 360

export interface BuildRequirementsContextOptions {
  root: string
  /** Project modules from the ProjectProfile. */
  modules: RequirementMappingInput["modules"]
  /** Detected stacks from the ProjectProfile. */
  stacks?: readonly ProfileRequirementInput[]
  /** Every path the audit scope knows; requirement anchors resolve against it. */
  paths: readonly string[]
  /** Code files the agent audit examines; anchored docs/config become `scan`. */
  audited?: readonly string[]
  /** Restrict coverage to this subset (diff audits); omitted means the whole scope. */
  scope?: readonly string[]
  /** Keep dangling requirements as unchecked (full audit); drop them in a diff. */
  includeDangling?: boolean
  /** Injected reader for tests. */
  read?: (path: string) => string | undefined
}

/** Build the bundle for one audit scope. */
export function buildRequirementsContext(options: BuildRequirementsContextOptions): RequirementsContext {
  const extracted = extractRequirements({
    root: options.root,
    ...(options.stacks ? { stacks: options.stacks } : {}),
    modules: options.modules,
    ...(options.read ? { read: options.read } : {}),
  })
  const mapped = mapRequirements(
    extracted.requirements,
    {
      modules: options.modules,
      paths: options.paths,
      ...(options.audited ? { audited: options.audited } : {}),
    },
    {
      ...(options.scope ? { scope: options.scope } : {}),
      ...(options.includeDangling !== undefined ? { includeDangling: options.includeDangling } : {}),
    },
  )
  return {
    requirements: mapped.requirements,
    coverage: mapped.coverage,
    hash: requirementsHash(mapped.requirements),
    text: renderRequirementsContext(mapped.requirements),
  }
}

/** Stable SHA-256 over ids, text and mapping. No timestamps, no hash-of-itself. */
export function requirementsHash(requirements: readonly Requirement[]): string {
  const payload = requirements.map((requirement) => [
    requirement.id,
    requirement.text,
    requirement.files,
    requirement.subsystems,
  ])
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex")
}

/** Requirements applicable to one audited zone. */
export function requirementsForZone(
  context: RequirementsContext,
  zone: readonly string[],
  modules: RequirementMappingInput["modules"],
): Requirement[] {
  return context.requirements.filter((requirement) => requirementAppliesTo(requirement, zone, modules))
}

/** Prompt block for one zone; empty when nothing maps (the caller leaves it unchecked). */
export function renderRequirementsForZone(requirements: readonly Requirement[]): string {
  if (requirements.length === 0) return ""
  const lines: string[] = [REQUIREMENTS_SECTION, ""]
  lines.push(
    "These are the requirements mapped to this zone. Every finding must cite one with `requirementId`; a defect that violates none is out of scope for this zone.",
    "",
  )
  let used = 0
  let rendered = 0
  for (const requirement of requirements) {
    const text = requirement.text.length <= MAX_TEXT_PER_REQUIREMENT
      ? requirement.text
      : `${requirement.text.slice(0, MAX_TEXT_PER_REQUIREMENT - 1).trimEnd()}…`
    const anchor = requirement.files.length > 0
      ? `files: ${requirement.files.slice(0, 8).join(", ")}${requirement.files.length > 8 ? ` (+${requirement.files.length - 8})` : ""}`
      : requirement.subsystems.length > 0
        ? `subsystems: ${requirement.subsystems.slice(0, 8).join(", ")}${requirement.subsystems.length > 8 ? ` (+${requirement.subsystems.length - 8})` : ""}`
        : "scope: project-wide"
    const entry = `- \`${requirement.id}\` [${requirement.source}] ${text}\n  ${anchor}`
    if (used + entry.length > MAX_RENDER_CHARS) {
      lines.push(`- … ${requirements.length - rendered} more requirement(s) omitted by the prompt budget`)
      break
    }
    lines.push(entry)
    used += entry.length
    rendered += 1
  }
  lines.push("")
  return lines.join("\n")
}

/** Whole-context text, used by the CLI and the report when no zone is selected. */
export function renderRequirementsContext(requirements: readonly Requirement[]): string {
  return renderRequirementsForZone(requirements)
}

/** The subsystem a file belongs to, for per-sub-system requirement indexes. */
export function subsystemOf(path: string, modules: RequirementMappingInput["modules"]): string | undefined {
  return moduleFor(path, modules)
}
