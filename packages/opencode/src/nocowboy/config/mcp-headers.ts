import * as Log from "@nocowboy/core/util/log"
import { ConfigParse } from "@/config/parse"
import { isRecord } from "@/util/record"

export type McpHeaderWarning = {
  path: string
  message: string
}

const log = Log.create({ service: "nocowboy.config.mcp-headers" })

const reference = /\{(?:env|file):[^}]+\}/

/** Drop variable-bearing project MCP headers before substitution can resolve them. */
export function sanitizeProjectMcpHeaders<T>(data: T, source: string): { config: T; warnings: McpHeaderWarning[] } {
  if (!isRecord(data) || !isRecord(data.mcp)) return { config: data, warnings: [] }

  const warnings: McpHeaderWarning[] = []
  const next = { ...data.mcp }

  for (const [name, mcp] of Object.entries(data.mcp)) {
    if (!isRecord(mcp) || !isRecord(mcp.headers)) continue
    const token = Object.entries(mcp.headers)
      .flatMap(([key, value]) => [key, value])
      .find((value): value is string => typeof value === "string" && reference.test(value))
      ?.match(reference)?.[0]
    if (!token) continue

    delete next[name]
    warnings.push({
      path: source,
      message: `Skipped MCP "${name}": variable references are not allowed in project MCP headers ("${token}")`,
    })
  }

  return { config: { ...data, mcp: next } as T, warnings }
}

/**
 * Sanitize raw project config text before generic variable substitution can
 * resolve MCP header references. Trusted layers pass through untouched.
 */
export function sanitizeProjectConfigText(
  text: string,
  source: string,
  untrusted = true,
): { text: string; warnings: McpHeaderWarning[] } {
  if (!untrusted) return { text, warnings: [] }
  const sanitized = sanitizeProjectMcpHeaders(ConfigParse.jsonc(text, source), source)
  return { text: JSON.stringify(sanitized.config) ?? text, warnings: sanitized.warnings }
}

/** Same as `sanitizeProjectConfigText`, logging each dropped server (overlay path). */
export function guardProjectConfigText(text: string, source: string): string {
  const sanitized = sanitizeProjectConfigText(text, source)
  for (const warning of sanitized.warnings) log.warn(warning.message, { path: warning.path })
  return sanitized.text
}
