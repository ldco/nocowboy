/**
 * RequirementsContext contract.
 *
 * A code audit without requirements can only say "this looks wrong". The
 * Codex-level bar is stronger: every agent finding cites the requirement it
 * violates, and every requirement the audit could not map to code is named
 * `unchecked` instead of disappearing.
 *
 * The contract is deliberately small and deterministic: requirements come from
 * files a repository already keeps (AGENTS.md, canonical docs, ADRs, roadmap
 * AC/verify, the detected ProjectProfile), each carries a stable id, and the
 * mapping to files/subsystems is a pure function of the text plus the project
 * profile. Nothing is inferred by a model.
 */

/** Where a requirement came from. Order is the extraction priority. */
export const REQUIREMENT_SOURCES = ["agents", "principles", "ac", "verify", "adr", "profile"] as const
export type RequirementSource = (typeof REQUIREMENT_SOURCES)[number]

/** One repository location that states the requirement. */
export interface RequirementRef {
  /** Repository-relative, posix. */
  path: string
  /** 1-based line in that file, when the source has line granularity. */
  line?: number
}

/** One extracted requirement with its stable identity and mapping. */
export interface Requirement {
  /** Stable id: `req.<source>.<slug>`; survives line shifts and file moves. */
  id: string
  source: RequirementSource
  /** Short human label. */
  title: string
  /** The requirement sentence(s), bounded and normalized to one line. */
  text: string
  /** Where the requirement is stated. */
  refs: RequirementRef[]
  /** Feature id for AC/verify requirements; absent otherwise. */
  feature?: string
  /** Project modules (package roots or top-level dirs) the requirement maps to. */
  subsystems: string[]
  /** Repository-relative files the requirement names or maps to. */
  files: string[]
  /**
   * True when the requirement states a rule with no code anchor. A global rule
   * applies to every module; it is never reported as an unchecked gap.
   */
  global?: boolean
}

/**
 * `mapped` — anchored to code the agent audits;
 * `scan` — anchored only to non-code files (docs/config) covered by deterministic
 *          scan rules, never by an agent;
 * `unchecked` — the anchor does not exist in the repository, so nothing can be
 *          checked and the run is incomplete.
 */
export type RequirementStatus = "mapped" | "scan" | "unchecked"

/** One row of requirement coverage. */
export interface RequirementCoverageEntry {
  id: string
  title: string
  source: RequirementSource
  subsystems: string[]
  files: string[]
  status: RequirementStatus
  /** Why an unchecked requirement could not be mapped. Empty when mapped. */
  reason: string
}

export interface RequirementsCoverage {
  total: number
  mapped: number
  scan: number
  unchecked: number
  entries: RequirementCoverageEntry[]
  /** Requirement ids per subsystem, sorted. */
  bySubsystem: Record<string, string[]>
}

/** The bundle the agent receives and the report renders. */
export interface RequirementsContext {
  requirements: Requirement[]
  coverage: RequirementsCoverage
  /** Stable SHA-256 of ids, text and mapping; no timestamps, no hash-of-itself. */
  hash: string
  /** Prompt-ready markdown, bounded per requirement and in total. */
  text: string
}

/** A project module the mapper can attach requirements to. */
export interface RequirementModule {
  /** Display name (package name or directory name). */
  name: string
  /** Repository-relative package/module root; empty string is the repository. */
  root: string
}

/** Mapping input derived from the ProjectProfile, never from a model. */
export interface RequirementMappingInput {
  modules: readonly RequirementModule[]
  /** Every path the audit scope knows; a requirement naming a missing file is unmapped. */
  paths: readonly string[]
  /** Code files an agent audit actually examines; files outside it are `scan`. */
  audited?: readonly string[]
}
