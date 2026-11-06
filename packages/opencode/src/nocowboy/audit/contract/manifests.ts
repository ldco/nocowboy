/**
 * Manifest adapter.
 *
 * Every language ships a manifest whose local references are a contract: a
 * `file:` dependency, a Cargo `path`, a Go `replace`, a Maven module, a Gradle
 * include, a Composer path repository, a Bundler `path:` or a csproj project
 * reference. If the referenced directory or file is gone, the build manifest
 * and the tree have drifted apart. The adapter checks only local references —
 * registry versions and `workspace:` protocols are names, not paths.
 */

import { existsSync } from "node:fs"
import { join } from "node:path"
import type { ContractTree } from "./files"
import { baseName, dirName, normalizeSegments } from "./files"
import { lineAt } from "./text"

interface ManifestReferenceFact {
  manifest: string
  reference: string
  /** Repository-relative resolved path, or the absolute reference when absolute. */
  resolved: string
  exists: boolean
  line: number
  language: string
}

interface ManifestFacts {
  manifests: number
  references: ManifestReferenceFact[]
}

const LANGUAGE_BY_MANIFEST: Readonly<Record<string, string>> = {
  "package.json": "typescript",
  "composer.json": "php",
  "pyproject.toml": "python",
  "Cargo.toml": "rust",
  "go.mod": "go",
  "pom.xml": "java",
  "build.gradle": "java",
  "build.gradle.kts": "java",
  Gemfile: "ruby",
}

interface RawReference {
  reference: string
  line: number
}

function lineOf(source: string, needle: string): number {
  const at = source.indexOf(needle)
  return lineAt(source, at === -1 ? 0 : at)
}

function jsonReferences(source: string, parse: (value: unknown) => RawReference[]): RawReference[] {
  try {
    return parse(JSON.parse(source))
  } catch {
    return []
  }
}

function packageJsonReferences(source: string): RawReference[] {
  return jsonReferences(source, (value) => {
    if (!value || typeof value !== "object") return []
    const manifest = value as Record<string, unknown>
    const references: RawReference[] = []
    const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]
    for (const section of sections) {
      const deps = manifest[section]
      if (!deps || typeof deps !== "object" || Array.isArray(deps)) continue
      for (const [name, spec] of Object.entries(deps as Record<string, unknown>)) {
        if (typeof spec !== "string") continue
        const local = spec.startsWith("file:") ? spec.slice(5) : spec.startsWith("link:") ? spec.slice(5) : undefined
        if (local) references.push({ reference: local, line: lineOf(source, `"${name}"`) })
      }
    }
    const workspaces = manifest.workspaces
    const list = Array.isArray(workspaces)
      ? workspaces
      : workspaces && typeof workspaces === "object" && Array.isArray((workspaces as { packages?: unknown }).packages)
        ? ((workspaces as { packages: unknown[] }).packages ?? [])
        : []
    for (const entry of list) {
      if (typeof entry !== "string" || /[*?[\]]/.test(entry)) continue
      references.push({ reference: entry, line: lineOf(source, `"${entry}"`) })
    }
    return references
  })
}

function composerReferences(source: string): RawReference[] {
  return jsonReferences(source, (value) => {
    if (!value || typeof value !== "object") return []
    const repositories = (value as { repositories?: unknown }).repositories
    if (!Array.isArray(repositories)) return []
    const references: RawReference[] = []
    for (const entry of repositories) {
      if (!entry || typeof entry !== "object") continue
      const record = entry as Record<string, unknown>
      if (record.type !== "path" || typeof record.url !== "string") continue
      references.push({ reference: record.url, line: lineOf(source, record.url) })
    }
    return references
  })
}

function tomlReferences(source: string): RawReference[] {
  const references: RawReference[] = []
  for (const match of source.matchAll(/\bpath\s*=\s*(["'])([^"']+)\1/g)) {
    references.push({ reference: match[2] ?? "", line: lineAt(source, match.index ?? 0) })
  }
  return references
}

function goModReferences(source: string): RawReference[] {
  const references: RawReference[] = []
  for (const match of source.matchAll(/=>\s*(\.{1,2}\/[^\s]+)/g)) {
    references.push({ reference: match[1] ?? "", line: lineAt(source, match.index ?? 0) })
  }
  return references
}

function pomReferences(source: string): RawReference[] {
  const references: RawReference[] = []
  for (const tag of ["module", "systemPath"]) {
    const pattern = new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`, "g")
    for (const match of source.matchAll(pattern)) {
      references.push({ reference: match[1] ?? "", line: lineAt(source, match.index ?? 0) })
    }
  }
  return references
}

function gradleReferences(source: string): RawReference[] {
  const references: RawReference[] = []
  for (const match of source.matchAll(/\binclude\s*\(?\s*['"]:?([^'":$]+)['"]\s*\)?/g)) {
    references.push({ reference: match[1] ?? "", line: lineAt(source, match.index ?? 0) })
  }
  return references
}

function gemfileReferences(source: string): RawReference[] {
  const references: RawReference[] = []
  for (const match of source.matchAll(/\bpath:\s*(["'])([^"']+)\1/g)) {
    references.push({ reference: match[2] ?? "", line: lineAt(source, match.index ?? 0) })
  }
  return references
}

function csprojReferences(source: string): RawReference[] {
  const references: RawReference[] = []
  for (const match of source.matchAll(/<ProjectReference\s+Include="([^"]+)"/g)) {
    references.push({ reference: match[1] ?? "", line: lineAt(source, match.index ?? 0) })
  }
  for (const match of source.matchAll(/<HintPath>\s*([^<]+?)\s*<\/HintPath>/g)) {
    references.push({ reference: match[1] ?? "", line: lineAt(source, match.index ?? 0) })
  }
  return references
}

function referencesFor(path: string, source: string): RawReference[] {
  const base = baseName(path)
  if (base === "package.json") return packageJsonReferences(source)
  if (base === "composer.json") return composerReferences(source)
  if (base === "pyproject.toml" || base === "Cargo.toml") return tomlReferences(source)
  if (base === "go.mod") return goModReferences(source)
  if (base === "pom.xml") return pomReferences(source)
  if (base === "build.gradle" || base === "build.gradle.kts") return gradleReferences(source)
  if (base === "Gemfile") return gemfileReferences(source)
  if (base.endsWith(".csproj")) return csprojReferences(source)
  return []
}

function languageFor(path: string): string {
  const base = baseName(path)
  if (base.endsWith(".csproj")) return "csharp"
  return LANGUAGE_BY_MANIFEST[base] ?? "unknown"
}

function resolveReference(tree: ContractTree, manifest: string, reference: string): { resolved: string; exists: boolean } {
  const cleaned = reference.replace(/\\/g, "/").trim()
  if (cleaned.startsWith("/")) return { resolved: cleaned, exists: existsSync(cleaned) }
  const resolved = normalizeSegments(`${dirName(manifest)}/${cleaned}`)
  return { resolved, exists: tree.paths.includes(resolved) || existsSync(join(tree.root, resolved)) }
}

/** Every local manifest reference, with its existence verdict. */
export function analyzeManifests(tree: ContractTree): ManifestFacts {
  const references: ManifestReferenceFact[] = []
  let manifests = 0
  for (const file of tree.files) {
    const base = baseName(file.path)
    const isManifest = base.endsWith(".csproj") || base in LANGUAGE_BY_MANIFEST
    if (!isManifest) continue
    manifests++
    for (const raw of referencesFor(file.path, file.source)) {
      if (!raw.reference.trim() || raw.reference.startsWith("$")) continue
      const { resolved, exists } = resolveReference(tree, file.path, raw.reference)
      references.push({
        manifest: file.path,
        reference: raw.reference,
        resolved,
        exists,
        line: raw.line,
        language: languageFor(file.path),
      })
    }
  }
  return { manifests, references }
}
