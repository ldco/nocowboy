/**
 * Language detection.
 *
 * Detection is two independent signals: file extensions and project manifests.
 * Both feed the same result, so a multilingual repository (a Go service with a
 * Python migration script and a TypeScript dashboard) selects every pack that
 * applies. Manifests catch a language whose sources are generated or not yet
 * present; extensions catch a language without a manifest.
 *
 * A detected language that has no pack is an explicit `unsupported-language`
 * coverage entry, never a silent "clean". The coverage entry names the file or
 * manifest that proved the language, so the report can show the hole.
 */

import { readdirSync, statSync } from "node:fs"
import { basename, join, relative } from "node:path"
import {
  capabilityForPath,
  IGNORED_DIRS,
  listAuditSourceFiles,
  NON_CODE_EXTENSIONS,
} from "../capability"
import { PACK_CATALOG, PACK_LANGUAGES } from "./catalog"

export interface LanguageDetectionInput {
  /** Repository-relative file paths. */
  files?: readonly string[]
  /** Repository-relative manifest paths (or bare names, e.g. `package.json`). */
  manifests?: readonly string[]
}

export interface DetectedLanguage {
  language: string
  /** Extensions that proved the language, sorted and unique. */
  extensions: string[]
  /** Manifests that proved the language, sorted and unique. */
  manifests: string[]
}

interface UnsupportedLanguageEntry {
  language: string
  /** Stable reason literal so the report can group coverage entries. */
  reason: "unsupported-language"
  source: "extension" | "manifest"
  /** File or manifest that proved the language. */
  path: string
}

export interface LanguageDetectionResult {
  /** Detected languages that have a pack, sorted by language id. */
  languages: DetectedLanguage[]
  /** Detected languages without a pack. One entry per proving path. */
  unsupported: UnsupportedLanguageEntry[]
  /** Number of source files considered (manifests excluded). */
  files: number
}

/** Extension -> pack language, built from the pack detection specs. */
const PACK_EXTENSION_LANGUAGE: ReadonlyMap<string, string> = new Map(
  PACK_CATALOG.flatMap((pack) => pack.detection.extensions.map((extension) => [extension, pack.language] as const)),
)

/** Manifests that identify a language by exact base name. */
const MANIFEST_LANGUAGES: Readonly<Record<string, string>> = {
  "package.json": "typescript",
  "tsconfig.json": "typescript",
  "jsconfig.json": "typescript",
  "pyproject.toml": "python",
  "requirements.txt": "python",
  "setup.py": "python",
  "setup.cfg": "python",
  Pipfile: "python",
  "Pipfile.lock": "python",
  "go.mod": "go",
  "go.sum": "go",
  "go.work": "go",
  "Cargo.toml": "rust",
  "pom.xml": "java",
  "build.gradle": "java",
  "build.gradle.kts": "kotlin",
  "composer.json": "php",
  Gemfile: "ruby",
  "Package.swift": "swift",
}

/** Manifests matched by suffix, e.g. every `*.csproj` is C#. */
const MANIFEST_SUFFIXES: Readonly<Record<string, string>> = {
  ".csproj": "csharp",
}

function toPosix(value: string): string {
  return value.replace(/\\/g, "/")
}

function extensionOf(path: string): string {
  const base = toPosix(path).slice(toPosix(path).lastIndexOf("/") + 1)
  const dot = base.lastIndexOf(".")
  if (dot === -1 || dot === base.length - 1) return ""
  return base.slice(dot + 1).toLowerCase()
}

/** Language a manifest path proves, or `undefined`. */
export function manifestLanguage(path: string): string | undefined {
  const base = basename(toPosix(path))
  const exact = MANIFEST_LANGUAGES[base]
  if (exact) return exact
  const lower = base.toLowerCase()
  for (const [suffix, language] of Object.entries(MANIFEST_SUFFIXES)) {
    if (lower.endsWith(suffix)) return language
  }
  return undefined
}

/**
 * Language an extension proves. The JS/TS family shares one pack, so
 * `javascript` folds into `typescript`; every other capability label stays
 * as-is and becomes an unsupported entry when no pack exists for it.
 */
export function fileLanguage(path: string): { language: string; extension: string } | undefined {
  const extension = extensionOf(path)
  if (!extension || NON_CODE_EXTENSIONS.has(extension)) return undefined
  // Pack extensions win (they include importer spellings such as `mts`,
  // `cjs` and `pyi`), then the audit matrix names an unsupported language.
  // An extension neither source knows is data, not a language.
  const packed = PACK_EXTENSION_LANGUAGE.get(extension)
  if (packed) return { language: packed, extension }
  const capability = capabilityForPath(path)
  if (!capability) return undefined
  const raw = capability.language.toLowerCase()
  return { language: raw === "javascript" ? "typescript" : raw, extension }
}

interface Acc {
  extensions: Set<string>
  manifests: Set<string>
}

/**
 * Detect every language the input proves and split it into covered and
 * unsupported. `known` defaults to the pack catalog; tests inject a smaller
 * set to exercise the unsupported path without inventing a language.
 */
export function detectLanguages(
  input: LanguageDetectionInput,
  known: readonly string[] = PACK_LANGUAGES,
): LanguageDetectionResult {
  const knownSet = new Set(known.map((language) => language.toLowerCase()))
  const detected = new Map<string, Acc>()
  const unsupported: UnsupportedLanguageEntry[] = []

  for (const path of input.files ?? []) {
    const file = fileLanguage(path)
    if (!file) continue
    const entry = detected.get(file.language) ?? { extensions: new Set<string>(), manifests: new Set<string>() }
    entry.extensions.add(file.extension)
    detected.set(file.language, entry)
    if (!knownSet.has(file.language)) {
      unsupported.push({
        language: file.language,
        reason: "unsupported-language",
        source: "extension",
        path: toPosix(path),
      })
    }
  }

  for (const path of input.manifests ?? []) {
    const language = manifestLanguage(path)
    if (!language) continue
    const entry = detected.get(language) ?? { extensions: new Set<string>(), manifests: new Set<string>() }
    entry.manifests.add(toPosix(path))
    detected.set(language, entry)
    if (!knownSet.has(language)) {
      unsupported.push({
        language,
        reason: "unsupported-language",
        source: "manifest",
        path: toPosix(path),
      })
    }
  }

  const languages: DetectedLanguage[] = [...detected.entries()]
    .filter(([language]) => knownSet.has(language))
    .map(([language, entry]) => ({
      language,
      extensions: [...entry.extensions].sort(),
      manifests: [...entry.manifests].sort(),
    }))
    .sort((left, right) => left.language.localeCompare(right.language))

  unsupported.sort(
    (left, right) =>
      left.language.localeCompare(right.language) ||
      left.source.localeCompare(right.source) ||
      left.path.localeCompare(right.path),
  )

  return { languages, unsupported, files: input.files?.length ?? 0 }
}

function isManifest(path: string): boolean {
  return manifestLanguage(path) !== undefined
}

/** Every manifest under `root`, repo-relative and posix. Skips ignored dirs. */
export function listManifests(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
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
        if (!IGNORED_DIRS.has(name)) walk(full)
      } else if (stat.isFile() && isManifest(name)) {
        out.push(toPosix(relative(root, full)))
      }
    }
  }
  walk(root)
  return out.sort()
}

/**
 * Detect languages from a real project directory. The source-file walk already
 * excludes `.nocowboy/` worktrees, fixtures and build output, so a worktree
 * checkout cannot recursively multiply the scan.
 */
export function detectProjectLanguages(
  root: string,
  known: readonly string[] = PACK_LANGUAGES,
): LanguageDetectionResult {
  return detectLanguages({ files: listAuditSourceFiles(root), manifests: listManifests(root) }, known)
}
