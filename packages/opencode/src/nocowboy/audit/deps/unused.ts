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
import type { Dependency, SourceFile } from "./types"

export interface ImportReferences {
  npm: Set<string>
  /**
   * Bare package-like strings that appear anywhere in source, not only in an
   * import position. A package invoked as a binary, resolved dynamically or
   * named in a registry string is referenced, not unused; treating a mention
   * as use prevents a false "unused" verdict.
   */
  npmMentions: Set<string>
  pip: Set<string>
  go: Set<string>
  cargo: Set<string>
  gem: Set<string>
}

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

function basename(path: string): string {
  return path.split("/").pop() ?? path
}

function extension(path: string): string {
  const base = basename(path)
  const dot = base.lastIndexOf(".")
  return dot < 0 ? "" : base.slice(dot + 1).toLowerCase()
}

/** Module root of an npm specifier: `@scope/name/sub` -> `@scope/name`. */
export function npmRoot(specifier: string): string | undefined {
  const value = specifier.trim()
  if (value === "" || value.startsWith(".") || value.startsWith("/") || value.startsWith("node:")) return undefined
  const parts = value.split("/")
  if (value.startsWith("@")) return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : undefined
  return parts[0]
}

function addPythonRoots(specifier: string, into: Set<string>): void {
  const roots = specifier.split(".")
  if (roots[0]) into.add(roots[0].toLowerCase())
}

export function collectImports(files: readonly SourceFile[]): ImportReferences {
  const refs: ImportReferences = {
    npm: new Set(),
    npmMentions: new Set(),
    pip: new Set(),
    go: new Set(),
    cargo: new Set(),
    gem: new Set(),
  }
  for (const file of files) {
    const ext = extension(file.path)
    const text = file.content
    const quoted = /["']([^"'\n]+)["']/g
    let mention = quoted.exec(text)
    while (mention) {
      const root = npmRoot(mention[1])
      if (root) refs.npmMentions.add(root)
      mention = quoted.exec(text)
    }
    if (ext === "ts" || ext === "tsx" || ext === "js" || ext === "jsx" || ext === "mjs" || ext === "cjs") {
      const pattern = /(?:from\s*|require\s*\(\s*|import\s*\(\s*)["']([^"']+)["']/g
      let match = pattern.exec(text)
      while (match) {
        const root = npmRoot(match[1])
        if (root) refs.npm.add(root)
        match = pattern.exec(text)
      }
      continue
    }
    if (ext === "py") {
      const lines = text.split(/\r?\n/)
      for (const line of lines) {
        const from = /^\s*from\s+([A-Za-z_][\w.]*)\s+import\b/.exec(line)
        if (from) addPythonRoots(from[1], refs.pip)
        const plain = /^\s*import\s+(.+)$/.exec(line)
        if (plain) {
          for (const part of plain[1].split(",")) {
            const name = part.trim().split(/\s+as\s+/)[0]
            if (/^[A-Za-z_][\w.]*$/.test(name)) addPythonRoots(name, refs.pip)
          }
        }
      }
      continue
    }
    if (ext === "go") {
      const lines = text.split(/\r?\n/)
      let inBlock = false
      for (const line of lines) {
        const trimmed = line.trim()
        if (/^import\s*\($/.test(trimmed)) {
          inBlock = true
          continue
        }
        if (inBlock && trimmed === ")") {
          inBlock = false
          continue
        }
        const single = /^import\s+(?:[._A-Za-z0-9]+\s+)?"([^"]+)"/.exec(trimmed)
        if (single) {
          refs.go.add(single[1])
          continue
        }
        if (inBlock) {
          const block = /^(?:[._A-Za-z0-9]+\s+)?"([^"]+)"/.exec(trimmed)
          if (block) refs.go.add(block[1])
        }
      }
      continue
    }
    if (ext === "rs") {
      const lines = text.split(/\r?\n/)
      for (const line of lines) {
        const use = /^\s*(?:pub\s+(?:\([^)]*\)\s*)?)?use\s+([A-Za-z_][\w]*)/.exec(line)
        if (use) refs.cargo.add(use[1].replace(/_/g, "-"))
        const external = /^\s*extern\s+crate\s+([A-Za-z_][\w]*)/.exec(line)
        if (external) refs.cargo.add(external[1].replace(/_/g, "-"))
      }
      continue
    }
    if (ext === "rb") {
      const pattern = /require\s*(?:\(?\s*)?["']([^"']+)["']/g
      let match = pattern.exec(text)
      while (match) {
        refs.gem.add(match[1].split("/")[0])
        match = pattern.exec(text)
      }
    }
  }
  return refs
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
