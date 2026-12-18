import { mergeDeep } from "remeda"
import type { Config } from "@/config/config"
import { isRecord } from "@/util/record"

type McpEntry = NonNullable<Config.Info["mcp"]>[string]
type McpMap = NonNullable<Config.Info["mcp"]>

/** Recursively remove null values and drop objects left empty after removal. */
export function stripNulls(obj: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(obj)) {
    if (value === null) continue
    if (isRecord(value)) {
      const stripped = stripNulls(value)
      if (Object.keys(stripped).length > 0) result[key] = stripped
    } else {
      result[key] = value
    }
  }
  return result
}

/**
 * Merge a patch into an existing config:
 * 1. Normalize permission scalars → objects when the patch has an object
 *    (e.g. existing `"bash": "ask"` + patch `"bash": { "npm *": "allow" }`
 *    → promotes existing to `"bash": { "*": "ask" }` so mergeDeep works)
 * 2. Deep-merge MCP servers by name; project URL retargets drop inherited headers
 * 3. Strip null delete sentinels (trusted config only)
 */
export function mergeConfig(existing: Config.Info, patch: Config.Info): Config.Info {
  return merge(existing, patch, true)
}

/** Merge an untrusted project layer without changing generic config merge semantics. */
export function mergeProject(existing: Config.Info, patch: Config.Info): Config.Info {
  return merge(existing, patch, false)
}

function normalizePermission(e: Record<string, unknown>, p: Record<string, unknown>) {
  const existingPerm = e.permission
  const patchPerm = p.permission
  if (!isRecord(existingPerm) || !isRecord(patchPerm)) return
  const cloned = { ...existingPerm }
  for (const [key, value] of Object.entries(patchPerm)) {
    const existing = cloned[key]
    if (typeof existing === "string" && isRecord(value)) {
      cloned[key] = { "*": existing }
    }
  }
  e.permission = cloned
}

function serverType(value: Record<string, unknown>) {
  return value.type === "local" || value.type === "remote" ? value.type : undefined
}

function changedSeed(
  base: Record<string, unknown>,
  kind: string | undefined,
  src: Record<string, unknown>,
  next: string | undefined,
) {
  if (next === undefined || next === kind) return base
  return {
    ...("enabled" in base ? { enabled: base.enabled } : {}),
    ...("timeout" in base ? { timeout: base.timeout } : {}),
  }
}

function retargetedRemote(
  base: Record<string, unknown>,
  src: Record<string, unknown>,
  kind: string | undefined,
  next: string | undefined,
) {
  if (kind !== "remote" || next === "local") return false
  const srcUrl = "url" in src && typeof src.url === "string" ? src.url : undefined
  const baseUrl = "url" in base && typeof base.url === "string" ? base.url : undefined
  return srcUrl !== undefined && baseUrl !== undefined && srcUrl !== baseUrl
}

function mergeMcpEntry(base: unknown, src: unknown): McpEntry {
  if (!isRecord(src) || !isRecord(base)) return src as McpEntry
  const kind = serverType(base)
  const next = serverType(src)
  const entry = mergeDeep(changedSeed(base, kind, src, next), src) as McpEntry
  if (!retargetedRemote(base, src, kind, next) || !isRecord(entry)) return entry

  const { headers: _headers, oauth: _oauth, ...rest } = entry as Record<string, unknown>
  if ("headers" in src) rest.headers = src.headers
  if ("oauth" in src) rest.oauth = src.oauth
  return rest as McpEntry
}

function mergeMcp(existingMcp: unknown, patchMcp: unknown): McpMap | undefined {
  const baseMcp = isRecord(existingMcp) ? (existingMcp as McpMap) : undefined
  const srcMcp = isRecord(patchMcp) ? (patchMcp as McpMap) : undefined
  if (!srcMcp) return baseMcp
  if (!baseMcp) return srcMcp

  const out: McpMap = { ...baseMcp }
  for (const [name, src] of Object.entries(srcMcp)) {
    out[name] = mergeMcpEntry(baseMcp[name], src)
  }
  return out
}

function merge(existing: Config.Info, patch: Config.Info, clean: boolean): Config.Info {
  const e = { ...existing } as Record<string, unknown>
  // Shallow-copy patch so MCP extraction (delete p.mcp) never mutates the caller's object.
  // Callers may probe with mergeConfig({}, patch) then reuse the same patch for a write.
  const p = { ...patch } as Record<string, unknown>
  if (clean) normalizePermission(e, p)

  const existingMcp = e.mcp
  const patchMcp = p.mcp
  const hasMcp = isRecord(existingMcp) || isRecord(patchMcp)
  delete e.mcp
  delete p.mcp

  const base = mergeDeep(e, p) as Record<string, unknown>
  const merged = (clean ? stripNulls(base) : base) as Config.Info
  if (!hasMcp) return merged
  const mcp = mergeMcp(existingMcp, patchMcp)
  if (mcp) merged.mcp = mcp
  return merged
}
