/**
 * Source readers for the context engine.
 *
 * Two implementations share one contract: an in-memory map for tests and a
 * filesystem reader for production. Both are total — an unreadable, binary or
 * oversized file is `undefined`, never an exception. That is what keeps a single
 * broken file from failing an audit run.
 *
 * The candidate filter is the boundary that keeps dependencies, build output
 * and harness worktrees out of the prompt, and the binary check keeps an image
 * or an archive from being decoded as text.
 */

import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { IGNORED_DIRS } from "../capability"
import type { ContextSourceReader } from "./types"

/** Text extensions the context engine may quote. */
export const CONTEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  "bash", "c", "cc", "cjs", "cpp", "cs", "cts", "css", "dart", "ejs", "el", "erl", "ex", "exs",
  "go", "graphql", "gql", "h", "hpp", "hs", "htm", "html", "java", "js", "jsx", "json", "jsonc",
  "kt", "kts", "less", "lua", "mjs", "mts", "php", "py", "pyi", "rb", "rs", "rst", "sass", "scss",
  "sh", "sql", "svelte", "swift", "toml", "ts", "tsx", "vue", "yaml", "yml", "zig", "zsh",
])

/** Documentation extensions, still text, selected by a narrower rule. */
export const DOC_EXTENSIONS: ReadonlySet<string> = new Set(["md", "mdx", "markdown", "rst", "adoc", "txt"])

/** Basenames that are configuration even without a useful extension. */
export const CONFIG_BASENAMES: ReadonlySet<string> = new Set([
  "dockerfile",
  "gemfile",
  "makefile",
  "procfile",
  "vagrantfile",
  ".env.example",
  "tsconfig.json",
  "jsconfig.json",
])

const CONFIG_PREFIXES = ["next.config.", "vite.config.", "svelte.config.", "nuxt.config.", "astro.config.", "remix.config.", "tsconfig."]
const CONFIG_EXTENSIONS = new Set(["json", "toml", "yaml", "yml", "gradle", "kts", "xml", "mod", "lock"])

/** Files larger than this are never quoted: a prompt is not a file browser. */
export const MAX_CONTEXT_FILE_BYTES = 512 * 1024

function toPosix(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "")
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1)
}

function extensionOf(path: string): string {
  const base = basename(path)
  const dot = base.lastIndexOf(".")
  return dot === -1 ? "" : base.slice(dot + 1).toLowerCase()
}

/** True when a path is text the engine is allowed to quote. */
export function isContextCandidate(path: string): boolean {
  const normalized = toPosix(path).trim()
  if (!normalized) return false
  const segments = normalized.split("/")
  const base = segments.pop() ?? ""
  if (!base) return false
  if (segments.some((segment) => IGNORED_DIRS.has(segment))) return false
  if (CONFIG_BASENAMES.has(base.toLowerCase())) return true
  if (CONFIG_PREFIXES.some((prefix) => base.toLowerCase().startsWith(prefix))) return true
  const extension = extensionOf(base)
  return CONTEXT_EXTENSIONS.has(extension) || DOC_EXTENSIONS.has(extension) || CONFIG_EXTENSIONS.has(extension)
}

/** Configuration file, used by the deterministic `config` category. */
export function isContextConfigPath(path: string): boolean {
  const base = basename(toPosix(path)).toLowerCase()
  if (CONFIG_BASENAMES.has(base)) return true
  if (CONFIG_PREFIXES.some((prefix) => base.startsWith(prefix))) return true
  if (base === "package.json" || base === "pyproject.toml" || base === "go.mod" || base === "cargo.toml") return true
  if (base === "pom.xml" || base === "composer.json" || base === "build.gradle" || base === "build.gradle.kts") return true
  return base.endsWith(".csproj")
}

function isBinary(content: Buffer): boolean {
  return content.subarray(0, 8000).includes(0)
}

function decode(content: Buffer): string | undefined {
  if (content.byteLength > MAX_CONTEXT_FILE_BYTES || isBinary(content)) return undefined
  return content.toString("utf-8")
}

/** In-memory reader. Keys are normalized to posix; order is sorted. */
export function createMapSourceReader(files: Readonly<Record<string, string>> | ReadonlyMap<string, string>): ContextSourceReader {
  const table = new Map<string, string>()
  const entries = files instanceof Map ? [...files.entries()] : Object.entries(files)
  for (const [path, content] of entries) table.set(toPosix(path), content)
  const paths = [...table.keys()].sort()
  return {
    list: () => paths,
    read: (path) => {
      const content = table.get(toPosix(path))
      if (content === undefined) return undefined
      if (content.includes("\u0000") || Buffer.byteLength(content, "utf-8") > MAX_CONTEXT_FILE_BYTES) return undefined
      return content
    },
  }
}

/**
 * Filesystem reader. `files` is the index the engine selected from; when it is
 * omitted this walks the tree once, excluding ignored directories. Reads are
 * lazy, so a budget that stops after three files never touches the fourth.
 */
export function createFileSourceReader(root: string, files?: readonly string[]): ContextSourceReader {
  const list = files
    ? [...new Set(files.map(toPosix).filter(isContextCandidate))].sort()
    : listContextFiles(root)
  return {
    list: () => list,
    read: (path) => {
      if (!isContextCandidate(path)) return undefined
      try {
        return decode(readFileSync(join(root, toPosix(path))))
      } catch {
        return undefined
      }
    },
  }
}

/** Every text candidate under `root`, repo-relative, posix, sorted. */
export function listContextFiles(root: string): string[] {
  const out: string[] = []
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
        if (!IGNORED_DIRS.has(name)) walk(full)
      } else if (stat.isFile()) {
        const relativePath = toPosix(relative(root, full))
        if (isContextCandidate(relativePath)) out.push(relativePath)
      }
    }
  }
  walk(root)
  return out.sort()
}
