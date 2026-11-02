/**
 * Leaf definition of a malformed tool-call failure.
 *
 * Kept dependency-free on purpose: the provider stream normalizer (which runs
 * inside `provider/transform.ts`) and the retry policy (`session/retry.ts`)
 * both need this shape, and importing the session message layer from the
 * provider transform space would create an import cycle.
 */
import { isRecord } from "@/util/record"

/** Machine-readable marker carried by `MalformedToolCallError.data.code`. */
export const MALFORMED_TOOL_CALL_CODE = "malformed_tool_call"

export type MalformedToolCallReason =
  | "invalid-arguments"
  | "unparsed-stream"
  | "empty-tool-calls"
  | "content-tool-call"

export type MalformedToolCall = {
  reason: MalformedToolCallReason
  /** Tool the model tried to call, when the stream still carried the name. */
  tool?: string
  /** Human-readable detail; also used for the explicit log line. */
  detail: string
  /** Truncated raw model output that failed to parse. */
  raw?: string
}

export const RAW_LIMIT = 2000

export function truncateRaw(value: string | undefined) {
  if (!value) return undefined
  return value.length > RAW_LIMIT ? `${value.slice(0, RAW_LIMIT)}…` : value
}

export class MalformedToolCallError extends Error {
  override readonly name = "MalformedToolCallError"
  readonly data: MalformedToolCall & { code: typeof MALFORMED_TOOL_CALL_CODE }

  constructor(input: MalformedToolCall) {
    super(`Malformed tool call (${input.reason}): ${input.detail}`)
    this.data = {
      code: MALFORMED_TOOL_CALL_CODE,
      ...input,
      raw: truncateRaw(input.raw),
    }
  }
}

/** Recognizes both a live error instance and its `NamedError.toObject()` shape. */
export function malformedToolCallData(value: unknown): MalformedToolCall | undefined {
  if (value instanceof MalformedToolCallError) return value.data
  if (!isRecord(value)) return undefined
  if (value.name !== "MalformedToolCallError" && value.name !== "MalformedToolCall") return undefined
  if (!isRecord(value.data)) return undefined
  if (value.data.code !== MALFORMED_TOOL_CALL_CODE) return undefined
  const reason = value.data.reason
  if (
    reason !== "invalid-arguments" &&
    reason !== "unparsed-stream" &&
    reason !== "empty-tool-calls" &&
    reason !== "content-tool-call"
  ) {
    return undefined
  }
  return {
    reason,
    tool: typeof value.data.tool === "string" ? value.data.tool : undefined,
    detail: typeof value.data.detail === "string" ? value.data.detail : "malformed tool call",
    raw: typeof value.data.raw === "string" ? value.data.raw : undefined,
  }
}
