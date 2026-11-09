/**
 * Audit sandbox profile.
 *
 * An audit run has a different threat model than a worker run. The worker owns
 * the worktree it edits; the auditor owns nothing it reads. Reusing the worker
 * policy (nocowboy/sandbox/policy.ts) keeps one implementation of env scrub,
 * egress allowlist, Docker isolation and the human waiver, while this module
 * adds the audit-specific shape:
 *
 *   - source mount: read-only in Docker, copy-on-write (the isolated worktree)
 *     in git mode, absent only under a human waiver;
 *   - temp: the repro writes to a tmpfs in Docker and to the system temp
 *     directory in git mode, never into the source tree;
 *   - bounds: command and repro timeouts plus an output cap;
 *   - permission: the read-only audit profile from permissions.ts.
 *
 * risk: high without a sandbox is refused by the shared policy; off is
 * refused unless a human waiver names owner, reason and a future expiry. The
 * resolver is pure over an injected env/docker answer, so a test never touches
 * the host.
 */

import { tmpdir } from "node:os"
import {
  DOCKER_WORKDIR,
  decideProfile,
  dockerRunArgs,
  type NetworkPolicy,
  type SandboxConfig,
  type SandboxMode,
  type SandboxWaiver,
} from "@/nocowboy/sandbox/policy"
import { DEFAULT_MAX_OUTPUT_CHARS, DEFAULT_REPRO_TIMEOUT_MS } from "../verify/repro"
import { MAX_REPRO_TIMEOUT_MS } from "../verify/verifier"
import { summarizeAuditPermission, type AuditPermissionSummary } from "./permissions"

/** Hard ceiling for one audited command output. */
export const MAX_AUDIT_OUTPUT_CHARS = 1_000_000
/** A per-command deadline may not exceed the repro ceiling. */
export const MAX_AUDIT_COMMAND_TIMEOUT_MS = MAX_REPRO_TIMEOUT_MS

/** audit.sandbox settings; the shared sandbox fields plus audit bounds. */
export interface AuditSandboxSettings extends SandboxConfig {
  /** Hard deadline for one audited command (default 120000ms). */
  command_timeout_ms?: number
  /** Hard deadline for a repro command (default 120000ms). */
  repro_timeout_ms?: number
  /** Output cap per stream (default 64000 chars). */
  max_output_chars?: number
  /** Override the temp directory (tests); defaults to os.tmpdir(). */
  temp_dir?: string
}

export interface AuditSandboxLimits {
  commandTimeoutMs: number
  reproTimeoutMs: number
  maxOutputChars: number
}

export interface AuditTempSpace {
  /** Docker: a tmpfs; git: the host temp dir. */
  mode: "tmpfs" | "system-temp"
  path: string
}

export interface AuditSandboxProfile {
  mode: SandboxMode
  network: NetworkPolicy
  /** Names removed from the audit environment. */
  env_scrubbed: string[]
  /**
   * read-only — Docker bind mount is ro;
   * copy-on-write — an isolated worktree checkout;
   * none — only under a validated human waiver.
   */
  source: "read-only" | "copy-on-write" | "none"
  temp: AuditTempSpace
  limits: AuditSandboxLimits
  permission: AuditPermissionSummary
  docker?: { image: string; workdir: string; source_read_only: true }
  waiver?: SandboxWaiver
  warnings: string[]
}

export type AuditSandboxDecision = { ok: true; profile: AuditSandboxProfile } | { ok: false; error: string }

export interface ResolveAuditSandboxInput {
  settings?: AuditSandboxSettings
  /** risk: high fails closed without Docker (or a human waiver). */
  risk?: "high"
  /** Injected by tests; production probes docker info. */
  dockerAvailable: boolean
  /** Environment the audit would inherit (defaults to process.env). */
  env?: Record<string, string | undefined>
  now?: Date
  /** Override the system temp directory (tests). */
  tempDir?: string
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0
}

/** Validate the audit-only bounds; an invalid value is refused, not clamped. */
export function auditSandboxLimits(settings: AuditSandboxSettings | undefined): AuditSandboxLimits {
  const commandTimeoutMs = settings?.command_timeout_ms ?? DEFAULT_REPRO_TIMEOUT_MS
  const reproTimeoutMs = settings?.repro_timeout_ms ?? DEFAULT_REPRO_TIMEOUT_MS
  const maxOutputChars = settings?.max_output_chars ?? DEFAULT_MAX_OUTPUT_CHARS
  if (!positiveInteger(commandTimeoutMs) || commandTimeoutMs > MAX_AUDIT_COMMAND_TIMEOUT_MS) {
    throw new Error(
      "audit.sandbox.command_timeout_ms must be 1.." + MAX_AUDIT_COMMAND_TIMEOUT_MS + "ms, got " + commandTimeoutMs,
    )
  }
  if (!positiveInteger(reproTimeoutMs) || reproTimeoutMs > MAX_REPRO_TIMEOUT_MS) {
    throw new Error("audit.sandbox.repro_timeout_ms must be 1.." + MAX_REPRO_TIMEOUT_MS + "ms, got " + reproTimeoutMs)
  }
  if (!positiveInteger(maxOutputChars) || maxOutputChars > MAX_AUDIT_OUTPUT_CHARS) {
    throw new Error("audit.sandbox.max_output_chars must be 1.." + MAX_AUDIT_OUTPUT_CHARS + ", got " + maxOutputChars)
  }
  return { commandTimeoutMs, reproTimeoutMs, maxOutputChars }
}

function sourceFor(mode: SandboxMode): AuditSandboxProfile["source"] {
  if (mode === "docker") return "read-only"
  if (mode === "git") return "copy-on-write"
  return "none"
}

/** Resolve the profile. Fail-closed rules are the shared policy, not a copy. */
export function resolveAuditSandbox(input: ResolveAuditSandboxInput): AuditSandboxDecision {
  let limits: AuditSandboxLimits
  try {
    limits = auditSandboxLimits(input.settings)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }

  const decision = decideProfile({
    ...(input.settings ? { config: input.settings } : {}),
    ...(input.risk ? { risk: input.risk } : {}),
    dockerAvailable: input.dockerAvailable,
    ...(input.env ? { env: input.env } : {}),
    ...(input.now ? { now: input.now } : {}),
  })
  if (!decision.ok) return decision

  const profile = decision.profile
  const tempPath = input.tempDir ?? input.settings?.temp_dir ?? tmpdir()
  const temp: AuditTempSpace =
    profile.mode === "docker" ? { mode: "tmpfs", path: "/tmp" } : { mode: "system-temp", path: tempPath }

  return {
    ok: true,
    profile: {
      mode: profile.mode,
      network: profile.network,
      env_scrubbed: profile.env_scrubbed,
      source: sourceFor(profile.mode),
      temp,
      limits,
      permission: summarizeAuditPermission(),
      ...(profile.docker
        ? {
            docker: {
              image: profile.docker.image,
              workdir: profile.docker.workdir,
              source_read_only: true as const,
            },
          }
        : {}),
      ...(profile.waiver ? { waiver: profile.waiver } : {}),
      warnings: decision.warnings,
    },
  }
}

/** Read audit.sandbox out of a resolved config. Pure. */
export function auditSandboxSettingsFromConfig(config: {
  audit?: { sandbox?: AuditSandboxSettings } | undefined
}): AuditSandboxSettings | undefined {
  const sandbox = config.audit?.sandbox
  if (!sandbox) return undefined
  return { ...sandbox }
}

/**
 * Docker argv for an audited command: exactly one bind mount (the audited
 * tree), read-only, and a writable tmpfs for repro output. No network, no host
 * namespaces, no docker socket.
 */
export function auditDockerRunArgs(input: { directory: string; image: string; command: string }): string[] {
  const args = dockerRunArgs(input)
  const index = args.findIndex((arg) => arg.startsWith("type=bind,source="))
  if (index >= 0) args[index] = args[index] + ",readonly"
  return args
}

/** Container path the audited tree is mounted at. */
export const AUDIT_DOCKER_WORKDIR = DOCKER_WORKDIR
