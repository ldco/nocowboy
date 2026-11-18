// Small helpers shared by the audit report builder.

import type { ArtifactMeasurement } from "../../quality-gate"
import type { AuditWorkflowResult } from "../../workflow"

export type SectionAttempt<T> = { ok: true; value: T } | { ok: false; error: string }

export async function attemptSection<T>(run: () => Promise<T> | T): Promise<SectionAttempt<T>> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function toPosix(value: string): string {
  return value.split("\\").join("/")
}

export function trimTrailingSlashes(value: string): string {
  let out = value
  while (out.length > 1 && out.endsWith("/")) out = out.slice(0, -1)
  return out
}

export function repoRelative(root: string, target: string): string {
  const base = trimTrailingSlashes(toPosix(root))
  const value = toPosix(target)
  if (value === base) return "."
  if (value.startsWith(`${base}/`)) return value.slice(base.length + 1)
  return value
}
