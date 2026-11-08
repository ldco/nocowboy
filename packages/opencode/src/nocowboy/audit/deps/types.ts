/**
 * Dependency-audit domain types.
 *
 * A lockfile/manifest parse produces a flat list of dependencies plus an
 * explicit list of inputs that could not be inspected. The second list is part
 * of the contract: an unsupported or unparsable lockfile is reported as
 * `unchecked`, never silently skipped and never allowed to crash the audit.
 *
 * Pure: no filesystem, no network.
 */

export const DEPENDENCY_ECOSYSTEMS = [
  "npm",
  "pip",
  "go",
  "cargo",
  "composer",
  "gem",
  "nuget",
  "maven",
  "gradle",
] as const
export type DependencyEcosystem = (typeof DEPENDENCY_ECOSYSTEMS)[number]

export function isDependencyEcosystem(value: string): value is DependencyEcosystem {
  return (DEPENDENCY_ECOSYSTEMS as readonly string[]).includes(value)
}

export const DEPENDENCY_SCOPES = ["runtime", "dev", "optional", "unknown"] as const
export type DependencyScope = (typeof DEPENDENCY_SCOPES)[number]

/** A file supplied to a parser. Paths are repository-relative, forward slashes. */
export interface SourceFile {
  path: string
  content: string
}

/** One resolved or declared dependency. */
export interface Dependency {
  ecosystem: DependencyEcosystem
  name: string
  /** Resolved version for a lockfile entry, declared range for a manifest entry. */
  version: string
  scope: DependencyScope
  /** Repository-relative path of the file that declared this dependency. */
  path: string
  /** 1-based line of the declaration; 1 when the format has no cheap line map. */
  line: number
  /** `lockfile` entries carry a resolved version; `manifest` entries may carry a range. */
  kind: "lockfile" | "manifest"
  /** True when the project declares the dependency itself. */
  direct: boolean
  /** Declared SPDX-ish license expression, when the format carries one. */
  license?: string
  /** Lockfile integrity/checksum, when the format carries one. */
  integrity?: string
  /** Resolved source URL/repository, when the format carries one. */
  source?: string
}

/** A peer range declared by a package's manifest. */
export interface PeerRequirement {
  /** The peer package name that must satisfy `range`. */
  name: string
  range: string
  /** The package declaring the peer dependency. */
  peerOf: string
  path: string
  line: number
}

/** An input the audit could not inspect, and why. */
export interface UncheckedDependencyInput {
  path: string
  format: string
  reason: string
  /** Detail needed to act on the hole (parser message, unsupported field). */
  detail?: string
}

export interface ParsedDependencies {
  dependencies: Dependency[]
  peers: PeerRequirement[]
  unchecked: UncheckedDependencyInput[]
}

export function emptyParsed(): ParsedDependencies {
  return { dependencies: [], peers: [], unchecked: [] }
}

/** Merge several parse results, preserving input order. */
export function mergeParsed(parts: readonly ParsedDependencies[]): ParsedDependencies {
  const dependencies: Dependency[] = []
  const peers: PeerRequirement[] = []
  const unchecked: UncheckedDependencyInput[] = []
  for (const part of parts) {
    dependencies.push(...part.dependencies)
    peers.push(...part.peers)
    unchecked.push(...part.unchecked)
  }
  return { dependencies, peers, unchecked }
}

/** A base-image reference parsed from a Dockerfile. */
export interface DockerImageReference {
  image: string
  tag?: string
  digest?: string
  path: string
  line: number
}

/** A CI `uses:` reference parsed from a workflow file. */
export interface CiActionReference {
  uses: string
  path: string
  line: number
}

export interface SupplyChainInputs {
  images: DockerImageReference[]
  actions: CiActionReference[]
}

/** Repository inputs discovered for a dependency audit. */
export interface AuditInputs {
  /** Files claimed by a lockfile/manifest parser. */
  dependencies: SourceFile[]
  /** Dockerfiles and workflow files. */
  supplyChain: SourceFile[]
  /** Source files scanned for imports when unused-dependency checking is on. */
  sources: SourceFile[]
  /** Supported filenames that were discovered but not parsed (binary lockfiles). */
  unchecked: UncheckedDependencyInput[]
}
