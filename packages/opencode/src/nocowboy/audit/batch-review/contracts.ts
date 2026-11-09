/**
 * Shared-contract extraction for the batch interaction surface.
 *
 * Two items that touch disjoint files can still break each other through a
 * contract neither reviewer saw: one renames a type, the other still imports
 * it; one adds a route, the other duplicates it with different behaviour; one
 * migrates a table, the other queries the old shape; one drops an i18n key, the
 * other references it; one narrows a permission, the other opens a bypass.
 *
 * The extractor reads the item's *diff*, never the whole file: an unchanged
 * import of a shared type is not a change to the batch's contract. Only lines
 * the item added (`+`) or removed (`-`) can create a conflict, so the surface
 * stays precise and the skip path keeps costing zero tokens.
 *
 * Everything here is deterministic: regexes over lines, stable keys, stable
 * ordering. No model, no clock, no filesystem.
 */

export const CONTRACT_KINDS = ["type", "route", "schema", "i18n", "permission", "config", "event"] as const
export type ContractKind = (typeof CONTRACT_KINDS)[number]

export const CONTRACT_KIND_LABELS: Record<ContractKind, string> = {
  type: "shared type",
  route: "API route",
  schema: "DB schema/migration",
  i18n: "i18n key",
  permission: "permission/auth boundary",
  config: "config/env key",
  event: "event name",
}

/** One contract a changed line declares, references or removes. */
export interface ContractEntry {
  kind: ContractKind
  /** Stable normalized key: `type:User`, `route:POST /api/users`, `schema:users`. */
  key: string
  /** Repository-relative path (posix). */
  path: string
  /** 1-based line in the file the entry was read from. */
  line: number
  /** The matched declaration text, trimmed to one line. */
  text: string
  /** True when the declaration only exists in the item's pre-image (`-` line). */
  removed?: boolean
}

export interface ContractOverlap {
  kind: ContractKind
  key: string
  /** Items that changed this contract, in input order. */
  items: Array<{ id: string; path: string; line: number; text: string; removed: boolean }>
}

/** Declarations that name a contract, per kind. Order is not significant. */
const KIND_PATTERNS: Record<ContractKind, RegExp[]> = {
  type: [
    /\bexport\s+(?:interface|type|enum|class)\s+([A-Za-z_$][\w$]*)/,
    /\b(?:interface|enum)\s+([A-Z][\w$]*)\s*(?:<[^>]*>)?\s*(?:extends\b|\{)/,
    /\btype\s+([A-Z][\w$]*)\s*(?:<[^>]*>)?\s*=/,
  ],
  route: [
    /\b(?:app|router|route|server|api|hono|fastify|express)\s*\.\s*(get|post|put|patch|delete|all|options|head)\s*\(\s*["'`]([^"'`\s]+)/i,
    /\b(?:app|router|route|server|api|hono|fastify|express)\s*\.\s*route\s*\(\s*["'`]([^"'`\s]+)/i,
    /\burl\s*[:=]\s*["'`](\/[^"'`\s]*)["'`]/,
  ],
  schema: [
    /\bCREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([A-Za-z_][\w.]*)/i,
    /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?["'`]?([A-Za-z_][\w.]*)/i,
    /\b(?:pgTable|sqliteTable|mysqlTable)\s*\(\s*["'`]([^"'`]+)["'`]/,
    /^\s*model\s+([A-Za-z_]\w*)\s*\{/,
  ],
  i18n: [
    /(?:^|[^\w$.])(?:\$?t|\$?tc|i18n\.t|i18n\.translate)\s*\(\s*["'`]([^"'`]+)["'`]/,
    /(?:^|[^\w$.])(?:i18n\.)?(?:key|messageId)\s*:\s*["'`]([^"'`]+)["'`]/,
  ],
  permission: [
    /\b(?:permission|permissions|scope|scopes|role|roles|ability|abilities)\s*[:=]\s*["'`]([A-Za-z0-9_.:-]+)["'`]/,
    /\b(?:requirePermission|hasPermission|can|authorize|checkPermission|assertPermission)\s*\(\s*["'`]([A-Za-z0-9_.:-]+)["'`]/,
  ],
  config: [
    /\b(?:process|Bun)\.env\.([A-Z][A-Z0-9_]*)/,
    /\bimport\.meta\.env\.([A-Z][A-Z0-9_]*)/,
    /\b(?:env|config|settings)\s*(?:\.|\[)\s*["'`]([A-Za-z_][\w.]*)["'`]/,
  ],
  event: [
    /\b(?:define|emit|publish|subscribe|on|once|dispatch)\s*\(\s*["'`]([a-z][\w.:-]*)["'`]/,
  ],
}

/** JSON locale keys are data, not code: they are read from the file text. */
const JSON_I18N_PATH = /(?:^|\/)(?:i18n|locale|locales|lang|langs|messages|translations)\//i
const JSON_PATH = /\.json$/i

function normalizeKey(kind: ContractKind, raw: string, match: RegExpExecArray): string {
  const value = raw.trim()
  if (kind === "route") {
    // `app.get("/users"` → `route:GET /users`; bare `url:` stays method-agnostic.
    const method = match[1] && /^[a-z]+$/i.test(match[1]) ? match[1].toUpperCase() : undefined
    const staticMethod = method && !/^(?:GET|POST|PUT|PATCH|DELETE|ALL|OPTIONS|HEAD)$/.test(method) ? undefined : method
    return `route:${staticMethod ? `${staticMethod} ` : ""}${value}`
  }
  return `${kind}:${value}`
}

function entriesForLine(path: string, line: number, text: string, removed: boolean): ContractEntry[] {
  const out: ContractEntry[] = []
  for (const kind of CONTRACT_KINDS) {
    for (const pattern of KIND_PATTERNS[kind]) {
      const match = pattern.exec(text)
      if (!match) continue
      const raw = kind === "route" && /^\//.test(match[1] ?? "") ? match[1] : (match[match.length - 1] ?? "")
      if (!raw || !raw.trim()) continue
      out.push({ kind, key: normalizeKey(kind, raw, match), path, line, text: text.trim(), ...(removed ? { removed: true } : {}) })
      break
    }
  }
  return out
}

function flattenJsonKeys(value: unknown, prefix: string, out: string[]): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const dotted = prefix ? `${prefix}.${key}` : key
    if (child !== null && typeof child === "object" && !Array.isArray(child)) {
      flattenJsonKeys(child, dotted, out)
      continue
    }
    out.push(dotted)
  }
}

function jsonI18nEntries(path: string, content: string, removed: boolean): ContractEntry[] {
  if (!JSON_PATH.test(path) || !JSON_I18N_PATH.test(path)) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return []
  }
  const keys: string[] = []
  flattenJsonKeys(parsed, "", keys)
  return keys.map((key) => ({ kind: "i18n" as const, key: `i18n:${key}`, path, line: 1, text: key, ...(removed ? { removed: true } : {}) }))
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

/**
 * Read the contracts an item's unified diff adds or removes.
 *
 * `content` is used only for a locale JSON file: a key that moved inside the
 * object is a change to that key, and the flat key list is the only reliable
 * way to see it without a structural JSON diff. Every other contract is read
 * from `+`/`-` lines so unchanged declarations cannot inflate the surface.
 */
export function extractContracts(input: { path: string; diff?: string; content?: string }): ContractEntry[] {
  const path = input.path.trim().replace(/\\/g, "/").replace(/^\.\//, "")
  if (!path) return []
  const out: ContractEntry[] = []
  const diff = input.diff ?? ""
  let oldLine = 0
  let inHunk = false
  for (const line of diff.split(/\r?\n/)) {
    const hunk = HUNK.exec(line)
    if (hunk) {
      oldLine = Number(hunk[1])
      inHunk = true
      continue
    }
    if (!inHunk) continue
    if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git") || line.startsWith("index ")) continue
    if (line.startsWith("-")) {
      out.push(...entriesForLine(path, oldLine, line.slice(1), true))
      oldLine += 1
      continue
    }
    if (line.startsWith("+")) {
      out.push(...entriesForLine(path, oldLine, line.slice(1), false))
      continue
    }
    oldLine += 1
  }
  if (out.length === 0 && input.content) out.push(...jsonI18nEntries(path, input.content, false))
  return dedupeContracts(out)
}

const DIFF_HEADER = /^diff --git a\/(.+?) b\/(.+)$/

/**
 * Split a multi-file unified diff into per-file diffs. Git only prints the
 * `diff --git` header when a file changes, so the header is the boundary; the
 * `b/` path is the post-image the contract extractor cites.
 */
export function splitUnifiedDiff(diff: string): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = []
  let current: { path: string; lines: string[] } | undefined
  for (const line of diff.split(/\r?\n/)) {
    const header = DIFF_HEADER.exec(line)
    if (header) {
      if (current) out.push({ path: current.path, text: current.lines.join("\n") })
      const path = (header[2] ?? header[1] ?? "").trim()
      current = path ? { path, lines: [line] } : undefined
      continue
    }
    if (current) current.lines.push(line)
  }
  if (current) out.push({ path: current.path, text: current.lines.join("\n") })
  return out
}

/** Contracts from a multi-file diff, each entry attributed to its own file. */
export function extractContractsFromDiff(diff: string): ContractEntry[] {
  return dedupeContracts(splitUnifiedDiff(diff).flatMap((file) => extractContracts({ path: file.path, diff: file.text })))
}

function identity(entry: ContractEntry): string {
  return `${entry.kind}\u0000${entry.key}\u0000${entry.path}\u0000${entry.line}`
}

export function dedupeContracts(entries: readonly ContractEntry[]): ContractEntry[] {
  const seen = new Set<string>()
  const out: ContractEntry[] = []
  for (const entry of entries) {
    const key = identity(entry)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(entry)
  }
  return out
}

/**
 * Contracts changed by more than one item. One item changing a contract on its
 * own is not an interaction; the same key touched by two items is.
 */
export function contractOverlaps(
  items: readonly { id: string; contracts: readonly ContractEntry[] }[],
): ContractOverlap[] {
  const byKey = new Map<string, ContractOverlap>()
  for (const item of items) {
    const perItem = new Set<string>()
    for (const entry of item.contracts) {
      const key = `${entry.kind}\u0000${entry.key}`
      const overlap = byKey.get(key) ?? { kind: entry.kind, key: entry.key, items: [] }
      // One item can mention the same key on several lines; the overlap is
      // about *items*, so the item is listed once with its first evidence.
      if (perItem.has(key)) continue
      perItem.add(key)
      overlap.items.push({ id: item.id, path: entry.path, line: entry.line, text: entry.text, removed: entry.removed === true })
      byKey.set(key, overlap)
    }
  }
  return [...byKey.values()]
    .filter((overlap) => overlap.items.length > 1)
    .sort((left, right) => (left.kind === right.kind ? left.key.localeCompare(right.key) : left.kind.localeCompare(right.kind)))
}
