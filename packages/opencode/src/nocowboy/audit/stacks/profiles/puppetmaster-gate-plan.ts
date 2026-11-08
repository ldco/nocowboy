/**
 * PuppetMaster 4 gate planning.
 *
 * The profile runs the project's own scripts, so the plan is read from the
 * manifest that declares them — the one with the most PM4 gates, then the
 * shallowest. An undeclared script is `missing`; nothing is invented.
 *
 * Pure: reads the in-memory file set.
 */

import { lineAt, normalizePath, type SourceFile } from "../../contract/domain/source"

export const PM4_GATE_SCRIPTS = [
  "check",
  "lint",
  "validate:pm4",
  "validate:ui",
  "validate:deps",
  "test:security",
  "test:budgets",
] as const

export interface PuppetMasterGate {
  script: string
  command: readonly string[]
}

export interface PuppetMasterGatePlan {
  /** Manifest that owns the scripts, repository-relative. */
  source: string
  sourceText: string
  gates: readonly PuppetMasterGate[]
  missing: readonly string[]
}

interface ScriptManifest {
  path: string
  source: string
  scripts: Record<string, string>
}

function gateScore(manifest: ScriptManifest): number {
  return PM4_GATE_SCRIPTS.filter((script) => typeof manifest.scripts[script] === "string").length
}

/** The manifest that owns the PM4 gates: most gates, then shallowest. */
function readScriptManifest(files: readonly SourceFile[]): ScriptManifest | undefined {
  const manifests: ScriptManifest[] = []
  const candidates = files
    .filter((file) => normalizePath(file.path).endsWith("package.json"))
    .sort((left, right) => left.path.split("/").length - right.path.split("/").length || left.path.localeCompare(right.path))
  for (const file of candidates) {
    try {
      const parsed: unknown = JSON.parse(file.source)
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue
      const scripts = (parsed as { scripts?: unknown }).scripts
      if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) continue
      const merged: Record<string, string> = {}
      for (const [name, command] of Object.entries(scripts)) {
        if (typeof command === "string") merged[name] = command
      }
      manifests.push({ path: normalizePath(file.path), source: file.source, scripts: merged })
    } catch {
      // A malformed manifest has no trustworthy gate plan; the JSON detector
      // reports it. The profile neither invents a gate nor runs an unchecked one.
    }
  }
  return manifests.sort(
    (left, right) =>
      gateScore(right) - gateScore(left) ||
      left.path.split("/").length - right.path.split("/").length ||
      left.path.localeCompare(right.path),
  )[0]
}

/** Plan the declared gates; every undeclared script is reported `missing`. */
export function planPuppetMasterGates(files: readonly SourceFile[]): PuppetMasterGatePlan | undefined {
  const manifest = readScriptManifest(files)
  if (!manifest) return undefined
  const gates: PuppetMasterGate[] = []
  const missing: string[] = []
  for (const script of PM4_GATE_SCRIPTS) {
    if (typeof manifest.scripts[script] === "string") {
      gates.push({ script, command: ["pnpm", "run", script] })
    } else {
      missing.push(script)
    }
  }
  return { source: manifest.path, sourceText: manifest.source, gates, missing }
}

/** 1-based line of the script declaration in the manifest. */
export function scriptLine(source: string, script: string): number {
  const index = source.indexOf(`"${script}"`)
  return index === -1 ? 1 : lineAt(source, index)
}
