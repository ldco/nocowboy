/**
 * npm / Bun lockfile and manifest parsers.
 *
 * Supported input:
 *   - `package.json` (manifest: dependencies, devDependencies, optionalDependencies,
 *     peerDependencies and peerDependenciesMeta);
 *   - `package-lock.json` and `npm-shrinkwrap.json` (lockfile v1 and v2/v3);
 *   - `bun.lock` (the text JSONC lockfile);
 *   - `bun.lockb` when its content is the text/JSON form (the binary format is
 *     reported as unchecked, never parsed as text).
 *
 * No npm library is used: the shapes are read directly. A malformed file is
 * reported as unchecked with the parser message.
 */

import { lineOf, parseJsonc } from "./common"
import type {
  Dependency,
  DependencyScope,
  ParsedDependencies,
  PeerRequirement,
  SourceFile,
  UncheckedDependencyInput,
} from "../types"

type JsonObject = Record<string, unknown>

function object(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : undefined
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}

function unchecked(file: SourceFile, format: string, reason: string, detail?: string): ParsedDependencies {
  const entry: UncheckedDependencyInput = {
    path: file.path,
    format,
    reason,
    ...(detail ? { detail } : {}),
  }
  return { dependencies: [], peers: [], unchecked: [entry] }
}

function npmScope(value: unknown): DependencyScope {
  if (value === true) return "dev"
  if (typeof value === "string") {
    if (value === "dev") return "dev"
    if (value === "optional" || value === "peerOptional") return "optional"
    if (value === "peer") return "runtime"
    return value === "prod" || value === "production" ? "runtime" : "unknown"
  }
  return "runtime"
}

function dependency(input: {
  name: string
  version: string
  scope: DependencyScope
  path: string
  content: string
  line?: number
  kind: Dependency["kind"]
  direct: boolean
  source?: string
  integrity?: string
}): Dependency {
  return {
    ecosystem: "npm",
    name: input.name,
    version: input.version,
    scope: input.scope,
    path: input.path,
    line: input.line ?? lineOf(input.content, input.name),
    kind: input.kind,
    direct: input.direct,
    ...(input.source ? { source: input.source } : {}),
    ...(input.integrity ? { integrity: input.integrity } : {}),
  }
}

/** `node_modules/@scope/name/node_modules/other` -> `@scope/name` / `other`. */
function nameFromInstallPath(installPath: string): string | undefined {
  if (installPath === "") return undefined
  const marker = "node_modules/"
  const index = installPath.lastIndexOf(marker)
  const name = (index < 0 ? installPath : installPath.slice(index + marker.length)).trim()
  return name === "" ? undefined : name
}

function directInstallPath(installPath: string): boolean {
  const segments = installPath.split("node_modules/")
  return segments.length === 2
}

function parseNpmLock(file: SourceFile): ParsedDependencies {
  let data: unknown
  try {
    data = JSON.parse(file.content)
  } catch (error) {
    return unchecked(file, "npm-lock", "unparsable", error instanceof Error ? error.message : String(error))
  }
  const root = object(data)
  if (!root) return unchecked(file, "npm-lock", "unparsable", "top-level value is not an object")
  const dependencies: Dependency[] = []
  const packages = object(root.packages)
  if (packages) {
    for (const [installPath, raw] of Object.entries(packages)) {
      if (installPath === "") continue
      const entry = object(raw)
      if (!entry) continue
      const name = string(entry.name) ?? nameFromInstallPath(installPath)
      const version = string(entry.version)
      if (!name || !version) continue
      const peer = entry.peer === true
      dependencies.push(
        dependency({
          name,
          version,
          scope: peer ? "runtime" : npmScope(entry.dev),
          path: file.path,
          content: file.content,
          kind: "lockfile",
          direct: directInstallPath(installPath),
          ...(string(entry.resolved) ? { source: string(entry.resolved) } : {}),
          ...(string(entry.integrity) ? { integrity: string(entry.integrity) } : {}),
        }),
      )
    }
    return { dependencies, peers: [], unchecked: [] }
  }
  // v1: a recursive `dependencies` object. Nested dependencies are transitive.
  const walk = (node: JsonObject, direct: boolean): void => {
    for (const [name, raw] of Object.entries(node)) {
      const entry = object(raw)
      if (!entry) continue
      const version = string(entry.version)
      if (!version) continue
      dependencies.push(
        dependency({
          name,
          version,
          scope: npmScope(entry.dev),
          path: file.path,
          content: file.content,
          kind: "lockfile",
          direct,
          ...(string(entry.resolved) ? { source: string(entry.resolved) } : {}),
          ...(string(entry.integrity) ? { integrity: string(entry.integrity) } : {}),
        }),
      )
      const nested = object(entry.dependencies)
      if (nested) walk(nested, false)
    }
  }
  const v1 = object(root.dependencies)
  if (!v1) return unchecked(file, "npm-lock", "unparsable", 'no "packages" or "dependencies" object')
  walk(v1, true)
  return { dependencies, peers: [], unchecked: [] }
}

function parsePackageJson(file: SourceFile): ParsedDependencies {
  let data: unknown
  try {
    data = JSON.parse(file.content)
  } catch (error) {
    return unchecked(file, "npm-manifest", "unparsable", error instanceof Error ? error.message : String(error))
  }
  const root = object(data)
  if (!root) return unchecked(file, "npm-manifest", "unparsable", "top-level value is not an object")
  const dependencies: Dependency[] = []
  const peers: PeerRequirement[] = []
  const project = string(root.name) ?? file.path
  const add = (key: string, scope: DependencyScope): void => {
    const block = object(root[key])
    if (!block) return
    for (const [name, range] of Object.entries(block)) {
      if (typeof range !== "string" || range.trim() === "") continue
      dependencies.push(
        dependency({
          name,
          version: range.trim(),
          scope,
          path: file.path,
          content: file.content,
          kind: "manifest",
          direct: true,
        }),
      )
    }
  }
  add("dependencies", "runtime")
  add("devDependencies", "dev")
  add("optionalDependencies", "optional")
  const peerDependencies = object(root.peerDependencies)
  if (peerDependencies) {
    for (const [name, range] of Object.entries(peerDependencies)) {
      if (typeof range !== "string" || range.trim() === "") continue
      peers.push({
        name,
        range: range.trim(),
        peerOf: project,
        path: file.path,
        line: lineOf(file.content, name),
      })
      dependencies.push(
        dependency({
          name,
          version: range.trim(),
          // A peer requirement is a constraint, not an import the package
          // itself owns; `unused` must not report it.
          scope: "unknown",
          path: file.path,
          content: file.content,
          kind: "manifest",
          direct: true,
        }),
      )
    }
  }
  return { dependencies, peers, unchecked: [] }
}

/**
 * Bun text lockfile. Two shapes are in the wild:
 *   `"pkg": ["pkg@1.2.3", "registry", { deps }, "sha512-…"]`
 * and the object form `"pkg": { "resolution": {...}, "integrity": "…" }`.
 * Both are read; an unrecognized value is skipped (the file is still usable).
 */
function parseBunLock(file: SourceFile, format: string): ParsedDependencies {
  let data: unknown
  try {
    data = parseJsonc(file.content)
  } catch (error) {
    return unchecked(file, format, "unparsable", error instanceof Error ? error.message : String(error))
  }
  const root = object(data)
  const packages = object(root?.packages)
  if (!root || !packages) return unchecked(file, format, "unsupported-lockfile", 'no "packages" object')
  const dependencies: Dependency[] = []
  const workspaceNames = new Set<string>(Object.keys(object(root.workspaces) ?? {}))
  for (const [key, raw] of Object.entries(packages)) {
    if (workspaceNames.has(key)) continue
    let name = key
    let version: string | undefined
    let integrity: string | undefined
    let source: string | undefined
    if (Array.isArray(raw)) {
      const identity = string(raw[0])
      if (identity) {
        const at = identity.lastIndexOf("@")
        if (at > 0) {
          name = identity.slice(0, at)
          version = identity.slice(at + 1)
        } else {
          version = identity
        }
      }
      for (const item of raw.slice(1)) {
        if (typeof item === "string" && /^sha(?:1|256|384|512)-/.test(item)) integrity = item
      }
      const registry = raw.find((item) => typeof item === "string" && /^https?:\/\//.test(item))
      if (typeof registry === "string") source = registry
    } else {
      const entry = object(raw)
      if (!entry) continue
      version = string(entry.version)
      integrity = string(entry.integrity)
      source = string(entry.resolved) ?? string(entry.registry)
      const resolution = object(entry.resolution)
      const resolved = string(resolution?.tag) ?? string(resolution?.version)
      if (resolved) version = resolved
    }
    if (!name || !version) continue
    dependencies.push(
      dependency({
        name,
        version,
        scope: "runtime",
        path: file.path,
        content: file.content,
        kind: "lockfile",
        direct: false,
        ...(source ? { source } : {}),
        ...(integrity ? { integrity } : {}),
      }),
    )
  }
  return { dependencies, peers: [], unchecked: [] }
}

export function parseNpmManifest(file: SourceFile): ParsedDependencies {
  return parsePackageJson(file)
}

export function parseNpmLockfile(file: SourceFile): ParsedDependencies {
  return parseNpmLock(file)
}

export function parseBunLockfile(file: SourceFile): ParsedDependencies {
  if (file.path.endsWith(".lockb")) {
    const head = file.content.slice(0, 64)
    if (!head.trimStart().startsWith("{") && !head.trimStart().startsWith("//")) {
      return unchecked(file, "bun-lockb", "binary-lockfile", "bun.lockb is binary; export bun.lock text to audit it")
    }
    return parseBunLock(file, "bun-lockb")
  }
  return parseBunLock(file, "bun-lock")
}
