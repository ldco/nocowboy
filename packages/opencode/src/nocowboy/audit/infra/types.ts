/**
 * Shared shapes for the devops audit domain.
 *
 * DevOps is project-dependent: the domain must detect which tools a repository
 * actually uses, run the matching adapter, and report every detected tool it
 * cannot inspect as `unchecked`. Detection and analysis are therefore two
 * separate steps — a tool with no adapter is never rendered as clean.
 */

import type { AuditFinding } from "../finding"
import type { SourceFile } from "../contract/domain/types"

/** A file handed to detection and to an adapter. */
export type InfraFile = SourceFile

export type InfraCategory =
  | "containers"
  | "orchestration"
  | "edge"
  | "iac"
  | "ci"
  | "runtime"
  | "datastore"
  | "observability"
  | "secrets"
  | "cloud"

/** A tool found in the repository; `adapter` names the adapter that can read it. */
export interface DetectedInfraTool {
  /** Stable tool id, e.g. `docker`, `kubernetes`, `github-actions`. */
  id: string
  title: string
  category: InfraCategory
  /** Adapter id; absent when the audit has no adapter for this tool. */
  adapter?: string
  /** Repository-relative files that prove the tool is present. */
  files: string[]
}

/** The in-memory corpus a conformance run proves an adapter against. */
export interface InfraConformanceCorpus {
  /** Must produce at least one finding. */
  defect: readonly InfraFile[]
  /** Must produce no finding at all. */
  clean: readonly InfraFile[]
}

/** One devops adapter: detection predicate plus deterministic checks. */
export interface InfraAdapter {
  /** Stable adapter id, e.g. `docker`, `nginx`, `ci`. */
  id: string
  title: string
  category: InfraCategory
  /** Tool ids this adapter covers. */
  tools: readonly string[]
  /** Whether a file belongs to this adapter. */
  matches: (file: InfraFile) => boolean
  /** Deterministic checks over the whole file set (cross-file checks allowed). */
  analyze: (files: readonly InfraFile[]) => AuditFinding[]
  /** Good/bad corpus used by the registration gate. */
  conformance: InfraConformanceCorpus
}
