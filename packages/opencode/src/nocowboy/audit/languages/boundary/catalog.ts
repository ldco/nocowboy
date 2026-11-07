/**
 * One catalogue for boundary detection and the project prefilter.
 *
 * The scanner must not maintain a second hand-written marker regex: a
 * framework registered here is reachable from `scanBoundaryProject` by
 * construction. `hasBoundaryMarker` is the only prefilter; adapters and the
 * unsupported-framework detector read the same extension sets and routes.
 */

import type { BoundaryKind } from "./types"

/** Extensions read by the TypeScript adapter (including unrouted JS family). */
export const TYPESCRIPT_EXTENSIONS: ReadonlySet<string> = new Set([
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "jsx",
  "mjs",
  "cjs",
])

/** Extensions read by the Python adapter. */
export const PYTHON_EXTENSIONS: ReadonlySet<string> = new Set(["py", "pyi"])

/** Language -> extensions owned by a boundary adapter. The language catalog reads this map. */
export const BOUNDARY_EXTENSIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  typescript: TYPESCRIPT_EXTENSIONS,
  python: PYTHON_EXTENSIONS,
}

/** HTTP methods a route registration may use. */
export const HTTP_METHODS: ReadonlySet<string> = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "all",
  "route",
])

/** Receivers that own a route registration call. */
export const EXPRESS_RECEIVERS: ReadonlySet<string> = new Set(["app", "router", "server", "fastify", "api"])

/** Marker substrings used by the supported TypeScript adapters. */
const SUPPORTED_TYPESCRIPT_MARKERS: readonly string[] = [
  "HttpApiEndpoint",
  "Tool.define",
  "defineTool",
  "ipcMain",
  "parentPort",
  "setRequestHandler",
  "CallToolRequestSchema",
  "createServer",
]

/** MCP tool methods; the adapter and the prefilter share this list. */
const MCP_TOOL_METHODS = ["tool", "registerTool"] as const

const MCP_SERVER_SUFFIX = "server"
const MCP_SERVER_SUFFIX_SOURCE = [...MCP_SERVER_SUFFIX]
  .map((char) => `[${char}${char.toUpperCase()}]`)
  .join("")

/** The single receiver rule used by the adapter and the project prefilter. */
export function isMcpToolReceiver(receiver: string): boolean {
  return receiver.toLowerCase().endsWith(MCP_SERVER_SUFFIX)
}

export function isMcpToolMethod(method: string): method is (typeof MCP_TOOL_METHODS)[number] {
  return (MCP_TOOL_METHODS as readonly string[]).includes(method)
}

/** Marker source for the same receiver rule: `*server.tool` / `*server.registerTool`. */
const MCP_TOOL_RECEIVER_MARKER = `(?:[A-Za-z_$][\\w$]*)?${MCP_SERVER_SUFFIX_SOURCE}\\.(?:${MCP_TOOL_METHODS.join("|")})\\(`

interface UnsupportedBoundaryPattern {
  framework: string
  language: string
  kind: BoundaryKind
  extensions: readonly string[]
  pattern: RegExp
  /** What the matched line proves, appended to evidence. */
  note: string
}

/**
 * Frameworks that declare boundaries but have no adapter. Their patterns feed
 * both `detectUnsupportedBoundaries` and `hasBoundaryMarker`, so a registered
 * framework cannot be filtered out before its coverage entry is produced.
 */
export const UNSUPPORTED_BOUNDARY_PATTERNS: readonly UnsupportedBoundaryPattern[] = [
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

export function extensionOf(path: string): string {
  const base = path.replace(/\\/g, "/").split("/").pop() ?? path
  const dot = base.lastIndexOf(".")
  return dot === -1 ? "" : base.slice(dot + 1).toLowerCase()
}

const TYPESCRIPT_SUPPORTED_HINT = new RegExp(
  [
    ...SUPPORTED_TYPESCRIPT_MARKERS.map((marker) => marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    MCP_TOOL_RECEIVER_MARKER,
    `(?:${[...EXPRESS_RECEIVERS]
      .map((receiver) => receiver.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|")})\\.(?:${[...HTTP_METHODS].join("|")})\\(`,
  ].join("|"),
)

const PATTERN_CACHE = new Map<string, readonly RegExp[]>()

function patternsForExtension(extension: string): readonly RegExp[] {
  const cached = PATTERN_CACHE.get(extension)
  if (cached) return cached
  const supported = TYPESCRIPT_EXTENSIONS.has(extension) ? [TYPESCRIPT_SUPPORTED_HINT] : []
  const unsupported = UNSUPPORTED_BOUNDARY_PATTERNS.filter((entry) =>
    entry.extensions.includes(extension),
  ).map((entry) => entry.pattern)
  const patterns = [...supported, ...unsupported]
  PATTERN_CACHE.set(extension, patterns)
  return patterns
}

/**
 * True when a file can contain a boundary. Python is always analyzed (the
 * adapter is cheap and route declarations are not uniform); every other
 * language must match a supported marker or an unsupported-framework pattern.
 */
export function hasBoundaryMarker(path: string, source: string): boolean {
  const extension = extensionOf(path)
  if (PYTHON_EXTENSIONS.has(extension)) return true
  return patternsForExtension(extension).some((pattern) => {
    pattern.lastIndex = 0
    return pattern.test(source)
  })
}
