import { readRoadmapMerged } from "../archive"
import { decideProfile, isHighRisk, needsDocker, validateWaiver } from "@/nocowboy/sandbox/policy"
import { probeDocker } from "@/nocowboy/sandbox/docker"
import { readSandboxRecord } from "@/nocowboy/sandbox/store"
import type { SandboxConfig } from "@/nocowboy/sandbox/policy"
import type { SandboxRecord } from "@/nocowboy/sandbox/store"

/** The `risk` marker on a roadmap feature, when it is `high`. */
export function featureSandboxRisk(root: string, id: string): "high" | undefined {
  const roadmap = readRoadmapMerged(root)
  const feature = roadmap.data?.features?.find((entry) => entry.id === id)
  return isHighRisk(feature?.risk) ? "high" : undefined
}

/**
 * Decide the sandbox profile for an item. Docker availability is probed only
 * when the resolved mode needs it; tests inject it instead of spawning docker.
 */
export function resolveSandbox(input: {
  root: string
  id: string
  sandbox?: SandboxConfig
  dockerAvailable?: boolean
  env?: Record<string, string | undefined>
  appliedBy: "start" | "finish"
}): { ok: true; record: SandboxRecord; warnings: string[] } | { ok: false; error: string } {
  const risk = featureSandboxRisk(input.root, input.id)
  const needs = needsDocker(input.sandbox, risk)
  const dockerAvailable = input.dockerAvailable ?? (needs ? probeDocker().ok : false)
  const decision = decideProfile({
    config: input.sandbox,
    risk,
    dockerAvailable,
    ...(input.env ? { env: input.env } : {}),
  })
  if (!decision.ok) return decision
  return {
    ok: true,
    record: {
      version: 1,
      feature: input.id,
      ...(risk ? { risk } : {}),
      profile: decision.profile,
      at: new Date().toISOString(),
      applied_by: input.appliedBy,
    },
    warnings: decision.warnings,
  }
}

/**
 * The merge gate for the sandbox. A high-risk item merges only with a recorded
 * docker profile (or a live human waiver); an ordinary item that started before
 * the profile existed gets an honest `applied_by: "finish"` fallback.
 */
export function resolveSandboxForFinish(input: {
  root: string
  id: string
  sandbox?: SandboxConfig
  env?: Record<string, string | undefined>
}): { ok: true; record: SandboxRecord; warnings: string[] } | { ok: false; error: string } {
  const id = input.id
  const risk = featureSandboxRisk(input.root, id)
  const stored = readSandboxRecord(input.root, id)
  if (stored.ok) {
    const warnings: string[] = []
    if (stored.record.profile.mode === "off") {
      const waiver = validateWaiver(stored.record.profile.waiver)
      if (!waiver.ok) {
        return { ok: false, error: `"${id}" runs with sandbox mode "off", but its human waiver is no longer valid: ${waiver.error}` }
      }
      warnings.push(
        `"${id}" merges under a human sandbox waiver (owner: ${stored.record.profile.waiver?.owner}, expires: ${stored.record.profile.waiver?.expires}); completion-audit will report it.`,
      )
    }
    if (risk === "high" && stored.record.profile.mode !== "docker") {
      return {
        ok: false,
        error: [
          `"${id}" is risk: high, but its recorded sandbox is "${stored.record.profile.mode}".`,
          "Docker execution isolation is required for a high-risk item; it does not merge unsandboxed.",
          'Re-run worktree(action="start") with sandbox.mode="docker", or obtain an explicit human waiver with sandbox.mode="off".',
        ].join("\n"),
      }
    }
    return { ok: true, record: stored.record, warnings }
  }

  if (risk === "high") {
    return {
      ok: false,
      error: [
        `"${id}" is risk: high, but no sandbox profile was applied (${stored.error}).`,
        "Docker execution isolation is required for a high-risk item; it does not merge unsandboxed.",
        'Re-run worktree(action="start") with sandbox.mode="docker", or obtain an explicit human waiver with sandbox.mode="off".',
      ].join("\n"),
    }
  }

  // Ordinary item started before the sandbox profile existed. Record the truth:
  // execution isolation was NOT applied at start, so the merge proof says so.
  const fallback = decideProfile({ config: input.sandbox, risk, dockerAvailable: false, ...(input.env ? { env: input.env } : {}) })
  if (!fallback.ok) return fallback
  return {
    ok: true,
    record: {
      version: 1,
      feature: id,
      profile: fallback.profile,
      at: new Date().toISOString(),
      applied_by: "finish",
    },
    warnings: [
      ...fallback.warnings,
      "sandbox profile was not recorded at start; it is recorded at merge instead (the worker already ran without execution isolation).",
    ],
  }
}

