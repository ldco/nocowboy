/**
 * Unused direct dependencies.
 *
 * The check is deliberately conservative: it only reports a dependency whose
 * import name is known and absent from every source file. A package whose
 * import name differs from its distribution name and has no alias is skipped,
 * because a guessed "unused" verdict is worse than no finding.
 *
 * Import extraction reads source text, not an AST: the audit runs on any
 * language and must not depend on a parser per ecosystem.
 */

import type { AuditFinding } from "../finding"
import { DEPS_RULE_IDS, dependencyFinding } from "./findings"
import type { Dependency } from "./types"
import type { ImportReferences } from "./unused-imports"

export { collectImports, npmRoot } from "./unused-imports"
export type { ImportReferences }

/** Python distribution name -> import name, for packages where they differ. */
export const PIP_IMPORT_ALIASES: Readonly<Record<string, readonly string[]>> = {
  pyyaml: ["yaml"],
  pillow: ["PIL"],
  "beautifulsoup4": ["bs4"],
  "scikit-learn": ["sklearn"],
  "opencv-python": ["cv2"],
  "python-dateutil": ["dateutil"],
  "attrs": ["attr"],
  "protobuf": ["google"],
  "grpcio": ["grpc"],
  "psycopg2-binary": ["psycopg2"],
  "mysqlclient": ["MySQLdb"],
  "msgpack-python": ["msgpack"],
  "ruamel-yaml": ["ruamel"],
  "python-multipart": ["multipart"],
  "pydantic-core": ["pydantic_core"],
}

function pythonImportNames(name: string): string[] | undefined {
  const normalized = name.toLowerCase().replace(/_/g, "-")
  const aliases = PIP_IMPORT_ALIASES[normalized]
  if (aliases) return [...aliases].map((alias) => alias.toLowerCase())
  if (/[^a-z0-9-]/.test(normalized)) return undefined
  return [normalized.replace(/-/g, "_")]
}

function usedNpm(name: string, refs: ImportReferences): boolean {
  return refs.npm.has(name) || refs.npmMentions.has(name)
}

function usedPip(name: string, refs: ImportReferences): boolean {
  const names = pythonImportNames(name)
  if (!names) return true
  return names.some((entry) => refs.pip.has(entry))
}

function usedGo(name: string, refs: ImportReferences): boolean {
  for (const specifier of refs.go) if (specifier === name || specifier.startsWith(`${name}/`)) return true
  return false
}

function usedCargo(name: string, refs: ImportReferences): boolean {
  return refs.cargo.has(name.toLowerCase().replace(/_/g, "-"))
}

function usedGem(name: string, refs: ImportReferences): boolean {
  return refs.gem.has(name)
}

function isUsed(dependency: Dependency, refs: ImportReferences): boolean | undefined {
  if (dependency.ecosystem === "npm") return usedNpm(dependency.name, refs)
  if (dependency.ecosystem === "pip") return usedPip(dependency.name, refs)
  if (dependency.ecosystem === "go") return usedGo(dependency.name, refs)
  if (dependency.ecosystem === "cargo") return usedCargo(dependency.name, refs)
  if (dependency.ecosystem === "gem") return usedGem(dependency.name, refs)
  // Composer/NuGet/Maven/Gradle import names are namespaces, not package
  // coordinates. A text scan would produce false positives, so the check is
  // explicitly not applied to those ecosystems.
  return undefined
}

export function checkUnused(dependencies: readonly Dependency[], refs: ImportReferences): AuditFinding[] {
  const findings: AuditFinding[] = []
  const seen = new Set<string>()
  for (const dependency of dependencies) {
    if (dependency.kind !== "manifest" || !dependency.direct || dependency.scope !== "runtime") continue
    const used = isUsed(dependency, refs)
    if (used === undefined || used) continue
    const key = `${dependency.ecosystem}\u0000${dependency.name}`
    if (seen.has(key)) continue
    seen.add(key)
    findings.push(
      dependencyFinding({
        ruleId: DEPS_RULE_IDS.unused,
        severity: "warning",
        path: dependency.path,
        line: dependency.line,
        symbol: dependency.name,
        message: `unused direct dependency: ${dependency.ecosystem}/${dependency.name}@${dependency.version}`,
        evidence: [
          `package: ${dependency.ecosystem}/${dependency.name}@${dependency.version}`,
          `scope: ${dependency.scope}`,
          "no source file imports the package",
        ],
      }),
    )
  }
  return findings
}
