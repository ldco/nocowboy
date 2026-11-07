import { parse } from "jsonc-parser"
import type { AuditSource, ParsedSource } from "./types"

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function quoteToken(token: string): string {
  return /\s/.test(token) ? `"${token}"` : token
}

/** Parse a config or launch.json document. JSONC comments and trailing commas are accepted. */
export function parseAuditSource(input: AuditSource): ParsedSource {
  const errors: { error: number; offset: number; length: number }[] = []
  const value = parse(input.text, errors, { allowTrailingComma: true, disallowComments: false })
  const first = errors[0]
  if (first) {
    return { error: `invalid JSONC at offset ${first.offset} (error ${first.error})` }
  }
  if (!isRecord(value)) return { error: "config root is not an object" }

  if (input.shape === "launch") return { servers: value }

  const mcp = value.mcp
  if (mcp === undefined) return { servers: {} }
  if (!isRecord(mcp)) return { error: "`mcp` must be an object" }
  return { servers: mcp }
}

export interface Described {
  transport: "local" | "remote" | "invalid"
  enabled: boolean
  vendor: string | null
  command: string | null
  url: string | null
  invalidReason: string | null
  invalidKind: "invalid-entry" | "invalid-url"
}

const invalid = (reason: string, enabled: boolean, kind: Described["invalidKind"] = "invalid-entry"): Described => ({
  transport: "invalid",
  enabled,
  vendor: null,
  command: null,
  url: null,
  invalidReason: reason,
  invalidKind: kind,
})

function describeLaunch(raw: unknown): Described {
  if (!isRecord(raw)) return invalid("launch entry is not an object", true)
  if (typeof raw.command !== "string" || raw.command.length === 0) return invalid("launch entry has no command string", true)
  return { transport: "local", enabled: true, vendor: null, command: raw.command, url: null, invalidReason: null, invalidKind: "invalid-entry" }
}

function describeLocal(raw: Record<string, unknown>): Described {
  const enabled = raw.enabled !== false
  const vendor = typeof raw.vendor === "string" ? raw.vendor : null
  const command = raw.command
  if (!Array.isArray(command) || command.length === 0 || command.some((token) => typeof token !== "string")) {
    return { ...invalid("local server needs a non-empty `command` string array", enabled), vendor }
  }
  return {
    transport: "local",
    enabled,
    vendor,
    command: (command as string[]).map(quoteToken).join(" "),
    url: null,
    invalidReason: null,
    invalidKind: "invalid-entry",
  }
}

function describeRemote(raw: Record<string, unknown>): Described {
  const enabled = raw.enabled !== false
  const vendor = typeof raw.vendor === "string" ? raw.vendor : null
  if (typeof raw.url !== "string" || !URL.canParse(raw.url)) {
    return { ...invalid("remote server needs a parseable absolute `url`", enabled, "invalid-url"), vendor }
  }
  return { transport: "remote", enabled, vendor, command: null, url: raw.url, invalidReason: null, invalidKind: "invalid-entry" }
}

/** Shape one entry without judging it: only the fields the report needs. */
export function describeEntry(raw: unknown, shape: "config" | "launch"): Described {
  if (shape === "launch") return describeLaunch(raw)
  if (!isRecord(raw)) return invalid("entry is not an object", false)
  if (raw.type === "local") return describeLocal(raw)
  if (raw.type === "remote") return describeRemote(raw)
  return { ...invalid("entry has no `type` (local or remote)", raw.enabled !== false), vendor: typeof raw.vendor === "string" ? raw.vendor : null }
}
