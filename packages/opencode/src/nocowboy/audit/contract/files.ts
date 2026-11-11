/**
 * Repository walker for contract-drift adapters.
 *
 * The graph audit walker (`capability.ts`) excludes documentation, data and
 * test fixtures because the TypeScript graph cannot read them. Contract drift
 * needs the opposite of that: manifests (`package.json`, `pyproject.toml`,
 * `go.mod`, …), roadmap JSON and skill Markdown are contract sources, and a
 * missing file is itself a finding. This walker therefore collects every file
 * path (for existence checks) and reads the text files an adapter can parse.
 *
 * `.nocowboy/**` is excluded: a worktree is a full checkout, and scanning it
 * from the trunk would multiply the tree. `node_modules` and build output are
 * excluded for the same reason. Tests and fixture directories are outside the
 * production contract scope; a fixture root passed directly to the audit has no
 * such path segment, so the files under test are still scanned.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { isAuditArtifact } from "../artifacts"

const CONTRACT_IGNORED_DIRS: ReadonlySet<string> = new Set([
  ".git",
  ".nocowboy",
  ".turbo",
  ".next",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "target",
  // Tests and fixtures register throwaway tools, routes and manifests; they
  // are not production contracts. A fixture root passed directly to the audit
  // has no such segment, so its files are still scanned.
  "test",
  "tests",
  "spec",
  "specs",
  "__fixtures__",
  "fixture",
  "fixtures",
])

const SOURCE_EXTENSIONS: ReadonlySet<string> = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mts",
  "cts",
  "mjs",
  "cjs",
  "py",
  "go",
])

/** Manifest basenames parsed by the manifest adapter. */
const MANIFEST_BASENAMES: ReadonlySet<string> = new Set([
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "composer.json",
  "Gemfile",
])

/** Files read for a contract scan, beside source files and manifests. */
const EXTRA_TEXT_BASENAMES: ReadonlySet<string> = new Set(["roadmap.json", "roadmap-finished.json"])

const MAX_TEXT_BYTES = 4 * 1024 * 1024

export interface ContractFile {
  /** Repository-relative path with forward slashes. */
  path: string
  source: string
}

export interface ContractTree {
  root: string
  /** Every repository-relative file path, sorted. Directories are not listed. */
  paths: string[]
  /** Text sources each adapter may parse, sorted by path. */
  files: ContractFile[]
}

function toPosix(value: string): string {
  return value.replace(/\\/g, "/")
}

export function baseName(path: string): string {
  const normalized = toPosix(path)
  return normalized.slice(normalized.lastIndexOf("/") + 1)
}

export function dirName(path: string): string {
  const normalized = toPosix(path)
  const index = normalized.lastIndexOf("/")
  return index === -1 ? "" : normalized.slice(0, index)
}

export function extensionOf(path: string): string {
  const base = baseName(path)
  const dot = base.lastIndexOf(".")
  return dot === -1 || dot === base.length - 1 ? "" : base.slice(dot + 1).toLowerCase()
}

/** Whether the adapters can parse this file's text. */
function isContractTextFile(
  path: string,
  extraExtensions: ReadonlySet<string>,
  extraBasenames: ReadonlySet<string>,
): boolean {
  const base = baseName(path)
  if (extraBasenames.has(base.toLowerCase())) return true
  if (base.endsWith(".csproj")) return true
  if (MANIFEST_BASENAMES.has(base)) return true
  if (EXTRA_TEXT_BASENAMES.has(base)) return true
  const extension = extensionOf(path)
  return SOURCE_EXTENSIONS.has(extension) || extraExtensions.has(extension)
}

/**
 * Walk `root`, collecting every file path and reading the parseable ones.
 *
 * `extraExtensions` widens the read set for a domain adapter (SQL migrations,
 * GraphQL SDL, proto, Prisma schemas, Ruby/C# sources) without changing what
 * the contract-drift adapters see when the option is omitted.
 */
export function loadContractTree(
  root: string,
  options: { extraExtensions?: readonly string[]; extraBasenames?: readonly string[] } = {},
): ContractTree {
  const extraExtensions = new Set((options.extraExtensions ?? []).map((entry) => entry.toLowerCase()))
  const extraBasenames = new Set((options.extraBasenames ?? []).map((entry) => entry.toLowerCase()))
  const paths: string[] = []
  const files: ContractFile[] = []

  const walk = (dir: string): void => {
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const name of entries) {
      const full = join(dir, name)
      let stat
      try {
        stat = statSync(full)
      } catch {
        continue
      }
      if (stat.isDirectory()) {
        if (!CONTRACT_IGNORED_DIRS.has(name)) walk(full)
        continue
      }
      if (!stat.isFile()) continue
      const path = toPosix(relative(root, full))
      paths.push(path)
      if (!isContractTextFile(path, extraExtensions, extraBasenames) || stat.size > MAX_TEXT_BYTES) continue
      try {
        const source = readFileSync(full, "utf-8")
        if (isAuditArtifact(path, source)) continue
        files.push({ path, source })
      } catch {
        // An unreadable file is still a path; adapters see it as present but
        // unparseable, which is the honest state for existence checks.
      }
    }
  }

  walk(root)
  paths.sort()
  files.sort((a, b) => a.path.localeCompare(b.path))
  return { root, paths, files }
}

const SOURCE_EXTENSIONS_FOR_RESOLUTION = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"] as const

function moduleCandidates(normalized: string): string[] {
  const bases = [normalized]
  // NodeNext ESM imports spell the emitted extension (`./hello.js`) while the
  // source file is `./hello.ts`. The tree holds sources, so the stem is also a
  // candidate base.
  const stem = normalized.replace(/\.(?:js|jsx|mjs|cjs)$/, "")
  if (stem !== normalized) bases.push(stem)
  const candidates: string[] = []
  for (const base of bases) {
    candidates.push(base)
    for (const extension of SOURCE_EXTENSIONS_FOR_RESOLUTION) candidates.push(`${base}${extension}`)
    for (const extension of SOURCE_EXTENSIONS_FOR_RESOLUTION) candidates.push(`${base}/index${extension}`)
  }
  return [...new Set(candidates)]
}

/**
 * Resolve a relative module import to a file in the tree.
 *
 * Candidates mirror Node/Bun resolution for the module styles the harness
 * uses: the exact path, a TypeScript/JavaScript extension, and a directory
 * index. NodeNext ESM imports spell the emitted extension (`./hello.js`) while
 * the source is `./hello.ts`, so the stem without a JavaScript extension is a
 * candidate base too. A bare package specifier is not a local file and returns
 * no candidates.
 */
export function resolveModuleFile(
  tree: ContractTree,
  importerPath: string,
  specifier: string,
): string | undefined {
  if (!specifier.startsWith(".")) return undefined
  const base = join(dirName(importerPath), specifier).replace(/\\/g, "/")
  const normalized = normalizeSegments(base)
  return moduleCandidates(normalized).find((candidate) => tree.paths.includes(candidate))
}

/** The harness's TypeScript path aliases, mirrored from `tsconfig.json`. */
const IMPORT_ALIASES: readonly (readonly [string, string])[] = [
  ["@/", "packages/opencode/src/"],
  ["@tui/", "packages/opencode/src/cli/cmd/tui/"],
  ["@test/", "packages/opencode/test/"],
]

/** Resolve a relative or aliased import to a file in the tree. */
export function resolveImport(tree: ContractTree, importerPath: string, specifier: string): string | undefined {
  if (specifier.startsWith(".")) return resolveModuleFile(tree, importerPath, specifier)
  for (const [prefix, target] of IMPORT_ALIASES) {
    if (!specifier.startsWith(prefix)) continue
    return resolveModuleFile(tree, "index.ts", `./${target}${specifier.slice(prefix.length)}`)
  }
  return undefined
}

/** Join and collapse `.`/`..` segments without touching the filesystem. */
export function normalizeSegments(path: string): string {
  const parts: string[] = []
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue
    if (part === "..") {
      parts.pop()
      continue
    }
    parts.push(part)
  }
  return parts.join("/")
}
