/**
 * Frameworks that declare trust boundaries but have no adapter yet.
 *
 * The rule must not pass silently on a framework it cannot read. These markers
 * are cheap and unambiguous; a hit becomes an `unsupported-framework` coverage
 * entry (never a finding, because the rule cannot prove the input is unchecked).
 * Adding a real adapter removes the framework from this catalog and adds it to
 * `adapters.ts` instead.
 */

import type { BoundaryFile, BoundaryKind, UnsupportedBoundary } from "./types"

interface UnsupportedPattern {
  framework: string
  language: string
  kind: BoundaryKind
  extensions: readonly string[]
  pattern: RegExp
  /** What the matched line proves, appended to evidence. */
  note: string
}

const PATTERNS: readonly UnsupportedPattern[] = [
  {
    framework: "spring",
    language: "java",
    kind: "http",
    extensions: ["java"],
    pattern: /@(?:PostMapping|PutMapping|PatchMapping|RequestMapping)\b|@RequestBody\b/g,
    note: "Spring handler/body binding",
  },
  {
    framework: "spring",
    language: "kotlin",
    kind: "http",
    extensions: ["kt", "kts"],
    pattern: /@(?:PostMapping|PutMapping|PatchMapping|RequestMapping)\b|@RequestBody\b/g,
    note: "Spring handler/body binding",
  },
  {
    framework: "aspnet",
    language: "csharp",
    kind: "http",
    extensions: ["cs"],
    pattern: /\[(?:HttpPost|HttpPut|HttpPatch|HttpDelete|FromBody)\b/g,
    note: "ASP.NET model binding",
  },
  {
    framework: "laravel",
    language: "php",
    kind: "http",
    extensions: ["php"],
    pattern: /Route::(?:post|put|patch)\b|\$request->(?:all|input)\(/g,
    note: "Laravel route/request access",
  },
  {
    framework: "rails",
    language: "ruby",
    kind: "http",
    extensions: ["rb"],
    pattern: /params\.(?:require|permit)\(|^\s*(?:post|put|patch)\s+["'][^"']+["']/gm,
    note: "Rails route/strong parameters",
  },
  {
    framework: "axum",
    language: "rust",
    kind: "http",
    extensions: ["rs"],
    pattern: /#\[(?:post|put|patch)\(|Json<[^>]+>/g,
    note: "Axum extractor",
  },
  {
    framework: "nestjs",
    language: "typescript",
    kind: "http",
    extensions: ["ts", "tsx"],
    pattern: /@(?:Controller|Post|Put|Patch|Delete)\(|@Body\(/g,
    note: "NestJS route/body binding",
  },
  {
    framework: "koa",
    language: "javascript",
    kind: "http",
    extensions: ["js", "mjs", "cjs"],
    pattern: /new\s+Koa\(|ctx\.request\.body/g,
    note: "Koa request body",
  },
  {
    framework: "net-http",
    language: "go",
    kind: "http",
    extensions: ["go"],
    pattern: /(?:http|mux)\.HandleFunc\(/g,
    note: "net/http handler",
  },
]

function extensionOf(path: string): string {
  const base = path.replace(/\\/g, "/").split("/").pop() ?? path
  const dot = base.lastIndexOf(".")
  return dot === -1 ? "" : base.slice(dot + 1).toLowerCase()
}

function lineAt(source: string, offset: number): number {
  let line = 1
  for (let index = 0; index < offset && index < source.length; index += 1) {
    if (source[index] === "\n") line += 1
  }
  return line
}

function lineText(source: string, line: number): string {
  return (source.split(/\r?\n/)[line - 1] ?? "").trim().slice(0, 200)
}

/** Detect boundary markers in a language that has no adapter. */
export function detectUnsupportedBoundaries(file: BoundaryFile): UnsupportedBoundary[] {
  const extension = extensionOf(file.path)
  const out: UnsupportedBoundary[] = []
  const seen = new Set<string>()
  for (const entry of PATTERNS) {
    if (!entry.extensions.includes(extension)) continue
    entry.pattern.lastIndex = 0
    for (const match of file.source.matchAll(entry.pattern)) {
      const line = lineAt(file.source, match.index ?? 0)
      const key = `${entry.framework}\u0000${line}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        path: file.path,
        line,
        language: entry.language,
        kind: entry.kind,
        framework: entry.framework,
        reason: "unsupported-framework",
        evidence: `${file.path}:${line} ${lineText(file.source, line)} (${entry.note})`,
      })
    }
  }
  return out.sort((left, right) => left.line - right.line || left.framework.localeCompare(right.framework))
}
