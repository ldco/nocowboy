//
// nocowboy_change — the trunk metadata contract of a roadmap stage.
//
// ADR-018. The drift gate (`WorkspaceLease.assertTrunkStable`) refuses a merge
// when the trunk changed outside "roadmap metadata". That predicate used to be
// the hardcoded `ROADMAP_WRITE_PATHS` only, which produced two false blocks:
//
//  - the harness's own runtime state (`.nocowboy/audit/*`, written by the
//    batch-review gate during the merge itself) counted as foreign drift in
//    projects that do not gitignore `.nocowboy/`;
//  - a project's own derived docs (`docs/README.md`, `public/llms.txt` in PM4)
//    are regenerated from `docs/roadmap.json`, but the harness only knew its
//    own generator, so every regeneration re-armed the gate.
//
// The admission stays narrow and explicit: built-in roadmap paths, harness
// runtime directories, and the paths the project itself declared in
// `nocowboy.json` → `roadmap.metadata_paths`. Everything else is still drift.
//
import path from "node:path"
import { isRoadmapWritePath } from "@/nocowboy/workspace/lease"

/** Project-declared extension of the trunk metadata contract. */
export interface RoadmapMetadataConfig {
  /** Repository-relative paths (or directories) the stage may change and commit. */
  paths: string[]
  /** Command that regenerates the derived docs from `docs/roadmap.json`. */
  generate?: string
}

/** Structural view of the `roadmap` block of `nocowboy.json`. */
export interface RoadmapMetadataSource {
  roadmap?:
    | {
        metadata_paths?: readonly string[] | null
        metadata_generate?: string | null
        /** Per-item pipeline activation; absent or true = enabled (ADR-026). */
        pipeline?: boolean | null
      }
    | null
}

/**
 * Directories the harness owns at runtime inside the project tree.
 *
 * They are excluded through `<git-common-dir>/info/exclude` (never through the
 * project's tracked `.gitignore`, and never as the whole `.nocowboy/` — that
 * directory also holds real project files such as `.nocowboy/rules/`).
 */
export const HARNESS_RUNTIME_DIRS = [".nocowboy/worktrees", ".nocowboy/audit", ".nocowboy/run"] as const

/** True for a harness-owned runtime path: never human work, never drift. */
export function isHarnessStatePath(file: string): boolean {
  const normalized = normalizePath(file)
  if (!normalized) return false
  return HARNESS_RUNTIME_DIRS.some((dir) => normalized === dir || normalized.startsWith(dir + "/"))
}

function normalizePath(file: string): string | undefined {
  const slashed = file.split("\\").join("/").replace(/^\.\//, "")
  const trimmed = slashed.replace(/\/+$/, "")
  if (!trimmed) return undefined
  if (path.isAbsolute(trimmed) || trimmed.startsWith("../") || trimmed === "..") return undefined
  return trimmed
}

/** Normalize a declared path; an absolute or escaping path is refused. */
export function normalizeMetadataPaths(paths: readonly string[] | null | undefined): string[] {
  const out: string[] = []
  for (const raw of paths ?? []) {
    if (typeof raw !== "string") continue
    const normalized = normalizePath(raw.trim())
    if (!normalized || out.includes(normalized)) continue
    out.push(normalized)
  }
  return out
}

/** Read the `roadmap` block off an already-resolved config object. */
export function roadmapMetadataFromConfig(config: RoadmapMetadataSource | undefined): RoadmapMetadataConfig | undefined {
  const block = config?.roadmap
  if (!block) return undefined
  const paths = normalizeMetadataPaths(block.metadata_paths)
  const generate = typeof block.metadata_generate === "string" ? block.metadata_generate.trim() : ""
  if (paths.length === 0 && !generate) return undefined
  return { paths, ...(generate ? { generate } : {}) }
}

/**
 * Whether the per-item pipeline is active. ADR-026: this is an explicit project
 * setting, default true — never derived from the roadmap's contents (the old
 * `PIPELINE_PREREQUISITES` gate made one binary behave two ways based on a
 * foreign roadmap).
 */
export function roadmapPipelineFromConfig(config: RoadmapMetadataSource | undefined): boolean {
  return config?.roadmap?.pipeline !== false
}

/** True when the project declared this path as its own generated metadata. */
export function isDeclaredMetadataPath(file: string, config: RoadmapMetadataConfig | undefined): boolean {
  if (!config || config.paths.length === 0) return false
  const normalized = normalizePath(file)
  if (!normalized) return false
  return config.paths.some((allowed) => normalized === allowed || normalized.startsWith(allowed + "/"))
}

/**
 * The single drift predicate: built-in roadmap metadata, harness runtime state,
 * or a project-declared metadata path.
 *
 * Admission is WIDER than commit: `docs/backlog` (inside
 * `WorkspaceLease.ROADMAP_WRITE_PATHS`) may change while the run is active
 * without stopping the merge, but the harness never commits it — that is
 * `isCommittableTrunkPath`'s narrower list.
 */
export function isAllowedTrunkPath(file: string, config?: RoadmapMetadataConfig): boolean {
  return isRoadmapWritePath(file) || isHarnessStatePath(file) || isDeclaredMetadataPath(file, config)
}

/**
 * Files a stage may COMMIT and auto-generate: the roadmap views and the feature
 * docs. The human backlog (`docs/backlog`) is deliberately absent — it is input,
 * and `finish` committing a human file there was a real data-loss bug.
 */
export const BUILTIN_COMMIT_PATHS = [
  "docs/roadmap.json",
  "docs/roadmap-finished.json",
  "docs/ROADMAP.md",
  "docs/CHANGELOG.md",
  "docs/BACKLOG.md",
  "docs/features",
  "docs/attestations",
] as const

/** Built-in committable metadata plus the project-declared paths. */
export function isCommittableTrunkPath(file: string, config?: RoadmapMetadataConfig): boolean {
  const normalized = normalizePath(file)
  if (!normalized) return false
  return (
    BUILTIN_COMMIT_PATHS.some((allowed) => normalized === allowed || normalized.startsWith(allowed + "/")) ||
    isDeclaredMetadataPath(file, config)
  )
}
