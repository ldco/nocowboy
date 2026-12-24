import * as path from "node:path"
import { scanDirectory } from "./repomap-scan"

export interface FileEntry {
  file: string
  lines: number
  size: number
  imports: string[]
  exports: string[]
}

export interface ModuleDescriptor {
  directory: string
  files: FileEntry[]
  responsibility: string
}

export function scanDir(root: string): FileEntry[] {
  return scanDirectory(root)
}

export function getFileList(root: string, query?: string): string[] {
  const entries = scanDir(root)
  const files = entries.map((e) => e.file)
  if (query && query.trim()) {
    return filterFiles(files, query)
  }
  return files
}

export function filterFiles(files: string[], query: string): string[] {
  const matched = files.filter((f) => f.includes(query))
  // Сортировка: сначала совпадения по началу пути, потом по глубине, потом алфавит
  matched.sort((a, b) => {
    const aStartsWith = a.startsWith(query)
    const bStartsWith = b.startsWith(query)
    if (aStartsWith !== bStartsWith) return aStartsWith ? -1 : 1
    const aDepth = a.split("/").length
    const bDepth = b.split("/").length
    if (aDepth !== bDepth) return aDepth - bDepth
    return a.localeCompare(b)
  })
  return matched
}

function groupByDirectory(entries: FileEntry[]): ModuleDescriptor[] {
  const groups = new Map<string, FileEntry[]>()
  for (const entry of entries) {
    const dir = path.dirname(entry.file)
    if (!groups.has(dir)) groups.set(dir, [])
    groups.get(dir)!.push(entry)
  }
  return [...groups.entries()]
    .sort((a, b) => b[1].reduce((s, f) => s + f.lines, 0) - a[1].reduce((s, f) => s + f.lines, 0))
    .map(([dir, files]) => ({
      directory: dir,
      files,
      responsibility: describeResponsibility(dir, files),
    }))
}

function describeResponsibility(dir: string, files: FileEntry[]): string {
  const baseName = path.basename(dir)
  const hints: Record<string, string> = {
    "api": "API routes/endpoints",
    "auth": "Authentication & authorization",
    "db": "Database access & schema",
    "config": "Configuration & settings",
    "util": "Shared utilities",
    "component": "UI components",
    "route": "Routing & navigation",
    "middleware": "Request middleware",
    "service": "Business logic services",
    "test": "Tests",
    "script": "Build / deployment scripts",
    "cli": "CLI commands",
    "server": "Server entry point",
    "agent": "AI agent logic",
    "tool": "Tool definitions",
    "mcp": "MCP server implementations",
    "provider": "LLM provider integrations",
    "session": "Session management",
    "indexing": "Codebase indexing",
  }
  return hints[baseName] || baseName
}

// Cache keyed by root directory — TTL-based, not mtime-based
// This prevents repomap regeneration on every git add/commit/status
// which was breaking DeepSeek prefix caching.
const cache = new Map<string, { map: string; timestamp: number }>()
const CACHE_MAX = 10
const CACHE_TTL_MS = 5 * 60 * 1000

export namespace RepoMap {
  export function generate(root: string, maxLines: number = 50): string {
    const now = Date.now()
    const cached = cache.get(root)
    if (cached && now - cached.timestamp < CACHE_TTL_MS) return cached.map

    const entries = scanDir(root)
    const modules = groupByDirectory(entries)
    const totalLines = entries.reduce((s, f) => s + f.lines, 0)
    const totalFiles = entries.length

    const lines: string[] = []
    lines.push("## Repository Map\n")
    lines.push("| Directory | Files | Lines | Responsibility |")
    lines.push("|-----------|-------|-------|---------------|")

    for (const mod of modules.slice(0, maxLines)) {
      const dirFiles = mod.files.length
      const dirLines = mod.files.reduce((s, f) => s + f.lines, 0)
      const dirName = mod.directory === "." ? "(root)" : mod.directory
      lines.push(`| ${dirName} | ${dirFiles} | ${dirLines} | ${mod.responsibility} |`)
    }

    if (modules.length > maxLines) {
      lines.push(`| ... | ... | ... | (${modules.length - maxLines} more directories) |`)
    }

    lines.push("")
    lines.push(`**Total:** ${totalFiles} files, ${totalLines.toLocaleString()} lines across ${modules.length} directories.`)

    const result = lines.join("\n")
    if (cache.size >= CACHE_MAX) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.set(root, { map: result, timestamp: now })
    return result
  }
}
