// Durable record of the sandbox profile applied to one task worktree.
//
// The profile is decided once, at `worktree start`, and lives under the
// git-excluded staging directory beside the review/verify proof. `finish`
// reads it to refuse a high-risk merge without docker and to put the applied
// profile into the merge-proof artifact; the shell tool reads it to scrub the
// worker environment and to wrap commands in the container.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { SandboxProfile } from "./policy"

/** Git-excluded staging directory for per-item worker state. */
export const SANDBOX_STAGING_DIR = path.join(".nocowboy", "worktrees", ".sessions")

export const SANDBOX_RECORD_VERSION = 1

export interface SandboxRecord {
  version: typeof SANDBOX_RECORD_VERSION
  feature: string
  /** Why this profile was chosen: the roadmap risk marker, when `high`. */
  risk?: "high"
  profile: SandboxProfile
  at: string
  /** `start` applied execution isolation; `finish` records a fallback. */
  applied_by: "start" | "finish"
}

type WriteResult = { ok: true; path: string } | { ok: false; error: string }
type ReadResult = { ok: true; record: SandboxRecord } | { ok: false; error: string }

function safeFeatureID(id: string): boolean {
  if (!id || id !== id.trim()) return false
  if (id === "." || id === ".." || id.includes("..")) return false
  return !id.includes("/") && !id.includes("\\")
}

export function sandboxProfilePath(root: string, id: string): string {
  return path.join(root, SANDBOX_STAGING_DIR, `${id}.sandbox.json`)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string")
}

function isWaiver(value: unknown): boolean {
  if (!value || typeof value !== "object") return false
  const waiver = value as Record<string, unknown>
  return ["owner", "reason", "expires"].every((key) => typeof waiver[key] === "string" && (waiver[key] as string).length > 0)
}

/** Structural validation for a record read back from disk. */
export function isSandboxRecord(value: unknown): value is SandboxRecord {
  if (!value || typeof value !== "object") return false
  const record = value as Record<string, unknown>
  if (record.version !== SANDBOX_RECORD_VERSION) return false
  if (typeof record.feature !== "string" || !safeFeatureID(record.feature)) return false
  if (record.risk !== undefined && record.risk !== "high") return false
  if (record.applied_by !== "start" && record.applied_by !== "finish") return false
  if (typeof record.at !== "string" || record.at.length === 0) return false
  const profile = record.profile as Record<string, unknown> | undefined
  if (!profile || typeof profile !== "object") return false
  if (profile.mode !== "git" && profile.mode !== "docker" && profile.mode !== "off") return false
  const network = profile.network as Record<string, unknown> | undefined
  if (!network || network.mode !== "allowlist" || !isStringArray(network.allow)) return false
  if (!isStringArray(profile.env_scrubbed)) return false
  if (profile.mode === "docker") {
    const docker = profile.docker as Record<string, unknown> | undefined
    if (!docker || typeof docker.image !== "string" || docker.image.length === 0) return false
    if (typeof docker.workdir !== "string" || docker.workdir.length === 0) return false
  }
  if (profile.mode === "off" && !isWaiver(profile.waiver)) return false
  if (profile.waiver !== undefined && !isWaiver(profile.waiver)) return false
  return true
}

export function writeSandboxRecord(root: string, record: SandboxRecord): WriteResult {
  if (!safeFeatureID(record.feature)) {
    return { ok: false, error: `invalid feature id for a sandbox profile: ${JSON.stringify(record.feature)}` }
  }
  if (!isSandboxRecord(record)) return { ok: false, error: "refusing to record a malformed sandbox profile" }
  const file = sandboxProfilePath(root, record.feature)
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n", "utf-8")
    renameSync(tmp, file)
    return { ok: true, path: file }
  } catch (error) {
    return { ok: false, error: `could not write ${path.basename(file)}: ${error instanceof Error ? error.message : String(error)}` }
  }
}

export function readSandboxRecord(root: string, id: string): ReadResult {
  if (!safeFeatureID(id)) return { ok: false, error: `invalid feature id: ${JSON.stringify(id)}` }
  const file = sandboxProfilePath(root, id)
  if (!existsSync(file)) {
    return { ok: false, error: `no sandbox profile recorded for "${id}"` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, "utf-8"))
  } catch (error) {
    return { ok: false, error: `${SANDBOX_STAGING_DIR}/${id}.sandbox.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!isSandboxRecord(parsed)) {
    return { ok: false, error: `the sandbox profile for "${id}" is malformed` }
  }
  if (parsed.feature !== id) {
    return { ok: false, error: `the sandbox profile records ${JSON.stringify(parsed.feature)}, not ${JSON.stringify(id)}` }
  }
  return { ok: true, record: parsed }
}

export function clearSandboxRecord(root: string, id: string): { ok: true } | { ok: false; error: string } {
  if (!safeFeatureID(id)) return { ok: false, error: `invalid feature id: ${JSON.stringify(id)}` }
  try {
    rmSync(sandboxProfilePath(root, id), { force: true })
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      error: `could not remove ${path.basename(sandboxProfilePath(root, id))}: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/**
 * The managed worktree that contains `directory`.
 *
 * The walk goes UP to the nearest `<root>/.nocowboy/worktrees/<id>` ancestor,
 * so a session whose cwd is a subdirectory (`<worktree>/packages/opencode`)
 * still resolves the recorded profile instead of silently escaping the scrub
 * and the egress guard. Any path outside the managed root returns undefined.
 */
export function worktreeForDirectory(directory: string): { root: string; id: string } | undefined {
  let current = path.resolve(directory)
  for (;;) {
    const worktrees = path.dirname(current)
    if (worktrees === current) return undefined
    const staging = path.dirname(worktrees)
    if (path.basename(worktrees) === "worktrees" && path.basename(staging) === ".nocowboy") {
      return { root: path.dirname(staging), id: path.basename(current) }
    }
    current = worktrees
  }
}

/** Derive the repository root from a path inside a managed worktree. */
export function worktreeRoot(directory: string): string | undefined {
  return worktreeForDirectory(directory)?.root
}

/** Read the profile for the worktree a session is running in, when one exists. */
export function sandboxForWorktree(directory: string): SandboxRecord | undefined {
  const found = worktreeForDirectory(directory)
  if (!found) return undefined
  const read = readSandboxRecord(found.root, found.id)
  return read.ok ? read.record : undefined
}

/** True when a recorded profile demands execution inside the container. */
export function isDockerProfile(record: SandboxRecord | undefined): record is SandboxRecord & {
  profile: SandboxProfile & { mode: "docker"; docker: { image: string; workdir: string } }
} {
  return record?.profile.mode === "docker" && !!record.profile.docker
}
