/**
 * Tool-calling normalization for Chinese model families.
 *
 * The engine inherits an OpenCode lineage tuned for Claude/GPT-class models.
 * DeepSeek, Kimi/Moonshot, Qwen and GLM differ in the wire shape of a tool
 * call: reasoning and answer content may be folded together, and a call is
 * frequently printed inside `content` as JSON or XML instead of the strict
 * `tool_calls` field. The AI SDK returns that text as ordinary text, so the
 * turn ends with no tool parts — a silent failure.
 *
 * This module is the family layer:
 *   - `familyOf` identifies the family from provider + model ids (shared with
 *     developer-mode metrics through `nocowboy/model-family.ts`)
 *   - `systemHintFor` adds the family-specific system-prompt rule
 *   - `v4FlagsFor` carries the DeepSeek v4 thinking flags
 *   - `normalizeStream` recovers a tool call printed in `content` into strict
 *     `tool-input-*` / `tool-call` stream parts, and turns an unrecoverable
 *     call into an explicit `MalformedToolCallError` (never a silent drop).
 *
 * Reasoning is deliberately out of scope: `reasoning-delta` parts are passed
 * through untouched. A tool call printed inside `reasoning_content` must never
 * execute (DeepSeek models do this), so only answer `text-delta` parts are
 * scanned.
 */
import type { LanguageModelV3StreamPart, LanguageModelV3StreamResult } from "@ai-sdk/provider"
import {
  CHINESE_FAMILIES,
  modelFamily,
  type ChineseFamily,
} from "@/nocowboy/model-family"
export type { ChineseFamily } from "@/nocowboy/model-family"
import {
  MalformedToolCallError,
  truncateRaw,
} from "@/session/malformed-toolcall"

export type ModelShape = {
  providerID: string
  id?: string
  api?: { id?: string }
}

export function familyOf(model: ModelShape): ChineseFamily | undefined {
  const family = modelFamily({
    providerID: model.providerID,
    modelID: `${model.api?.id ?? ""}/${model.id ?? ""}`,
  })
  return (CHINESE_FAMILIES as readonly string[]).includes(family)
    ? (family as ChineseFamily)
    : undefined
}

/**
 * One rule per family, appended to the system prompt. Kept short: it is a
 * reminder, not a replacement for the tool definitions.
 */
const SYSTEM_HINTS: Record<ChineseFamily, string> = {
  deepseek:
    "Your reasoning_content is private thinking and is not carried into the next turn. Never place a tool call or its JSON inside reasoning_content — emit every tool call through the native tool_calls channel.",
  kimi: 'Emit every tool call through the native tool_calls channel. If you must print a call as text, use the exact JSON form {"name": "<tool>", "arguments": {...}} — do not wrap it in prose.',
  qwen: "Emit tool calls only through the native tool_calls channel. Do not print JSON or XML tool calls in the answer text, and do not mix reasoning with the call. If a call is rejected as malformed, fix the arguments and call the tool again.",
  glm: "Emit tool calls only through the native tool_calls channel. Do not print JSON or XML tool calls in the answer text. If a call is rejected as malformed, fix the arguments and call the tool again.",
}

export function systemHintFor(
  family: ChineseFamily | undefined,
): string | undefined {
  return family ? SYSTEM_HINTS[family] : undefined
}

export function systemHintForModel(model: ModelShape): string | undefined {
  return systemHintFor(familyOf(model))
}

/**
 * DeepSeek v4 accepts an explicit thinking switch; earlier ids return
 * `reasoning_content` by default and must not receive an unknown field.
 */
export function v4FlagsFor(
  model: ModelShape,
): Record<string, unknown> | undefined {
  if (familyOf(model) !== "deepseek") return undefined
  const id = `${model.api?.id ?? ""}/${model.id ?? ""}`.toLowerCase()
  if (!/(?:^|[^a-z0-9])v?4(?:[^0-9]|$)|\/deepseek[-_.]?4/.test(id))
    return undefined
  return { thinking: { type: "enabled" } }
}

export type ContentToolCall = { name: string; arguments: string }

export type ContentParseResult = {
  /** Text that is safe to show; the recovered call has been removed. */
  text: string
  calls: ContentToolCall[]
  malformed?: { detail: string; raw?: string }
}

type Parsed =
  | { kind: "call"; calls: ContentToolCall[] }
  | { kind: "malformed"; error: string }
  | { kind: "none" }

const OPEN_TAG = /^<(tool_calls?|function_call|function|invoke)(\s[^>]*)?>/
const PARTIAL_TAG =
  /^<(?:tool_calls?|function_call|function|invoke)(?:\s[^>]*)?$/

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function resolveName(
  name: unknown,
  toolNames?: readonly string[],
): string | undefined {
  if (typeof name !== "string" || !name.trim()) return undefined
  const cleaned = name
    .trim()
    .replace(/^functions\./, "")
    .replace(/^tool\./, "")
  if (!toolNames || toolNames.length === 0) return cleaned
  if (toolNames.includes(cleaned)) return cleaned
  return toolNames.find((tool) => tool.toLowerCase() === cleaned.toLowerCase())
}

function argumentsToString(value: unknown): string | undefined {
  if (value === undefined || value === null) return "{}"
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!trimmed) return "{}"
    try {
      return JSON.stringify(JSON.parse(trimmed))
    } catch {
      return undefined
    }
  }
  if (typeof value === "object") return JSON.stringify(value)
  return undefined
}

function callsFromValue(
  value: unknown,
): { name: unknown; args: unknown }[] | undefined {
  if (Array.isArray(value)) {
    const calls = value.flatMap((item) => callsFromValue(item) ?? [])
    return calls.length > 0 ? calls : undefined
  }
  if (!isObject(value)) return undefined
  if (Array.isArray(value.tool_calls)) return callsFromValue(value.tool_calls)
  if (isObject(value.function) && "name" in value.function) {
    return [
      {
        name: value.function.name,
        args: value.function.arguments ?? value.function.parameters,
      },
    ]
  }
  if (
    typeof value.name === "string" &&
    ("arguments" in value || "parameters" in value || "input" in value)
  ) {
    return [
      {
        name: value.name,
        args: value.arguments ?? value.parameters ?? value.input,
      },
    ]
  }
  if (
    typeof value.tool === "string" &&
    ("arguments" in value || "parameters" in value || "input" in value)
  ) {
    return [
      {
        name: value.tool,
        args: value.arguments ?? value.parameters ?? value.input,
      },
    ]
  }
  return undefined
}

function parseJSONValue(raw: string, toolNames?: readonly string[]): Parsed {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return looksLikeJSONCall(raw)
      ? { kind: "malformed", error: "tool call is not valid JSON" }
      : { kind: "none" }
  }
  const entries = callsFromValue(value)
  if (!entries) return { kind: "none" }
  const calls: ContentToolCall[] = []
  for (const entry of entries) {
    const name = resolveName(entry.name, toolNames)
    if (!name) {
      return {
        kind: "malformed",
        error: `tool call names an unknown tool: ${String(entry.name)}`,
      }
    }
    const args = argumentsToString(entry.args)
    if (args === undefined) {
      return {
        kind: "malformed",
        error: `tool call "${name}" has arguments that are not a JSON object`,
      }
    }
    calls.push({ name, arguments: args })
  }
  return calls.length > 0 ? { kind: "call", calls } : { kind: "none" }
}

function looksLikeJSONCall(raw: string) {
  return /"(?:name|tool|tool_calls|arguments|parameters|function)"\s*:/.test(
    raw,
  )
}

function matchBrace(source: string, start: number) {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < source.length; i++) {
    const char = source[i]
    if (inString) {
      if (escaped) escaped = false
      else if (char === "\\") escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === "{") depth++
    else if (char === "}") {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function xmlName(openTag: string, inner: string) {
  const tagged = /<tool_name>\s*([\s\S]*?)\s*<\/tool_name>/.exec(inner)
  if (tagged) return tagged[1]
  const attr = /\bname\s*=\s*["']([^"']+)["']/.exec(openTag)
  if (attr) return attr[1]
  const inline = /^<[a-z_]+=([^>\s]+)/i.exec(openTag)
  return inline?.[1]
}

function xmlParameters(
  inner: string,
): { value: unknown; found: boolean } | { error: string } {
  const block = /<(parameters|arguments)>\s*([\s\S]*?)\s*<\/\1>/.exec(inner)
  if (block) {
    const body = block[2].trim()
    if (!body) return { value: {}, found: true }
    try {
      return { value: JSON.parse(body), found: true }
    } catch {
      return body.startsWith("{") || body.startsWith("[")
        ? { error: "tool call XML parameters are not valid JSON" }
        : { value: body, found: true }
    }
  }
  const params: Record<string, unknown> = {}
  const re =
    /<parameter\s+name\s*=\s*["']([^"']+)["']\s*>([\s\S]*?)<\/parameter>/g
  let match: RegExpExecArray | null
  let found = false
  while ((match = re.exec(inner))) {
    found = true
    const raw = match[2].trim()
    try {
      params[match[1]] = JSON.parse(raw)
    } catch {
      params[match[1]] = raw
    }
  }
  return { value: params, found }
}

function parseXMLValue(raw: string, toolNames?: readonly string[]): Parsed {
  const open = OPEN_TAG.exec(raw)
  if (!open) return { kind: "none" }
  const tag = open[1]
  const openTag = open[0]
  const close = `</${tag}>`
  const closeIndex = raw.lastIndexOf(close)
  if (closeIndex < openTag.length) return { kind: "none" }
  const inner = raw.slice(openTag.length, closeIndex)

  if (tag === "tool_calls") {
    const blocks =
      inner.match(/<tool_call\b[^>]*>[\s\S]*?<\/tool_call>/g) ?? []
    if (blocks.length === 0)
      return parseToolCallXML("<tool_call>", inner, toolNames)
    const calls: ContentToolCall[] = []
    for (const block of blocks) {
      const parsed = parseXMLValue(block, toolNames)
      if (parsed.kind === "malformed") return parsed
      if (parsed.kind === "call") calls.push(...parsed.calls)
      else
        return {
          kind: "malformed",
          error: "tool_calls block contains an unparseable tool_call",
        }
    }
    return { kind: "call", calls }
  }
  return parseToolCallXML(openTag, inner, toolNames)
}

function parseToolCallXML(
  openTag: string,
  inner: string,
  toolNames?: readonly string[],
): Parsed {
  const trimmed = inner.trim()
  if (trimmed.startsWith("{")) return parseJSONValue(trimmed, toolNames)
  const name = xmlName(openTag, inner)
  if (!name)
    return { kind: "malformed", error: "tool call XML does not name a tool" }
  const resolved = resolveName(name, toolNames)
  if (!resolved)
    return {
      kind: "malformed",
      error: `tool call names an unknown tool: ${name}`,
    }
  const params = xmlParameters(inner)
  if ("error" in params) return { kind: "malformed", error: params.error }
  const args = argumentsToString(params.found ? params.value : {})
  if (args === undefined)
    return {
      kind: "malformed",
      error: `tool call "${resolved}" has invalid arguments`,
    }
  return { kind: "call", calls: [{ name: resolved, arguments: args }] }
}

/**
 * Incremental splitter: text is emitted as soon as it cannot be part of a
 * tool-call marker, so prose still streams. A marker prefix (`{`, `<tool_call`,
 * a fenced block) is held until it closes or the block ends.
 */
export class ContentCallSplitter {
  private buffer = ""
  private readonly toolNames?: readonly string[]

  constructor(toolNames?: readonly string[]) {
    this.toolNames = toolNames
  }

  get pending() {
    return this.buffer.length
  }

  push(delta: string): ContentParseResult {
    this.buffer += delta
    return this.scan(false)
  }

  flush(): ContentParseResult {
    return this.scan(true)
  }

  private scan(final: boolean): ContentParseResult {
    let text = ""
    let calls: ContentToolCall[] = []
    let malformed: ContentParseResult["malformed"]
    const fail = (detail: string, raw: string) => {
      malformed ??= { detail, raw: truncateRaw(raw) }
    }
    let cursor = 0
    const buffer = this.buffer

    while (cursor < buffer.length) {
      const next = findMarkerStart(buffer, cursor)
      if (next === -1) {
        text += buffer.slice(cursor)
        cursor = buffer.length
        break
      }
      text += buffer.slice(cursor, next)
      const char = buffer[next]

      if (char === "{") {
        const end = matchBrace(buffer, next)
        if (end === -1) {
          if (!final) {
            cursor = next
            break
          }
          const raw = buffer.slice(next)
          fail("unterminated JSON tool call", raw)
          text += looksLikeJSONCall(raw) ? "" : raw
          cursor = buffer.length
          break
        }
        const raw = buffer.slice(next, end + 1)
        const parsed = parseJSONValue(raw, this.toolNames)
        if (parsed.kind === "call") calls = calls.concat(parsed.calls)
        else if (parsed.kind === "malformed") fail(parsed.error, raw)
        else text += raw
        cursor = end + 1
        continue
      }

      if (char === "<") {
        const rest = buffer.slice(next)
        const declaration = OPEN_TAG.exec(rest)
        if (!declaration) {
          if (!final && PARTIAL_TAG.test(rest)) {
            cursor = next
            break
          }
          text += "<"
          cursor = next + 1
          continue
        }
        const close = `</${declaration[1]}>`
        const closeIndex = buffer.indexOf(close, next + declaration[0].length)
        if (closeIndex === -1) {
          if (!final) {
            cursor = next
            break
          }
          const raw = buffer.slice(next)
          fail(`unterminated ${declaration[1]} XML tool call`, raw)
          cursor = buffer.length
          break
        }
        const end = closeIndex + close.length
        const raw = buffer.slice(next, end)
        const parsed = parseXMLValue(raw, this.toolNames)
        if (parsed.kind === "call") calls = calls.concat(parsed.calls)
        else if (parsed.kind === "malformed") fail(parsed.error, raw)
        else text += raw
        cursor = end
        continue
      }

      // Fenced ``` block (a call is frequently printed in a json fence).
      const lineEnd = buffer.indexOf("\n", next + 3)
      if (lineEnd === -1) {
        if (!final) {
          cursor = next
          break
        }
        fail("unterminated fenced block", buffer.slice(next))
        cursor = buffer.length
        break
      }
      const closeFence = buffer.indexOf("```", lineEnd + 1)
      if (closeFence === -1) {
        if (!final) {
          cursor = next
          break
        }
        fail("unterminated fenced block", buffer.slice(next))
        cursor = buffer.length
        break
      }
      const raw = buffer.slice(next, closeFence + 3)
      const inner = buffer.slice(lineEnd + 1, closeFence).trim()
      const json = inner.startsWith("{")
        ? parseJSONValue(inner, this.toolNames)
        : { kind: "none" as const }
      const parsed =
        json.kind !== "none"
          ? json
          : inner.startsWith("<")
            ? parseXMLValue(inner, this.toolNames)
            : ({ kind: "none" } as const)
      if (parsed.kind === "call") calls = calls.concat(parsed.calls)
      else if (parsed.kind === "malformed") fail(parsed.error, raw)
      else text += raw
      cursor = closeFence + 3
    }

    this.buffer = buffer.slice(cursor)
    return { text, calls, malformed }
  }
}

function findMarkerStart(source: string, from: number) {
  let best = -1
  for (const marker of ["{", "<", "```"]) {
    const index = source.indexOf(marker, from)
    if (index !== -1 && (best === -1 || index < best)) best = index
  }
  return best
}

/** Pure helper used by the eval suite and by callers that already have full text. */
export function normalizeContentToolCalls(
  text: string,
  toolNames?: readonly string[],
): ContentParseResult {
  const splitter = new ContentCallSplitter(toolNames)
  const head = splitter.push(text)
  const tail = splitter.flush()
  return {
    text: head.text + tail.text,
    calls: head.calls.concat(tail.calls),
    malformed: head.malformed ?? tail.malformed,
  }
}

export type StreamNormalizerOptions = {
  engine?: string
  toolNames?: readonly string[]
  /** Disable the content fallback (used for families that always emit native calls). */
  contentFallback?: boolean
}

type TextState = {
  splitter: ContentCallSplitter
  nativeAtStart: number
  /** Recovered calls are held until the block ends: a native call later in the
   * same block must win, otherwise the model's explanation would be executed. */
  pending: ContentToolCall[]
  malformed?: ContentParseResult["malformed"]
}

/**
 * Wraps the provider stream. Text blocks are scanned; a recovered call is
 * emitted as strict `tool-input-start` / `tool-input-delta` / `tool-input-end`
 * + `tool-call` parts. Reasoning parts are never inspected.
 */
export async function* normalizeStream(
  source: AsyncIterable<LanguageModelV3StreamPart>,
  options: StreamNormalizerOptions = {},
): AsyncGenerator<LanguageModelV3StreamPart> {
  const fallback = options.contentFallback !== false
  const states = new Map<string, TextState>()
  let nativeCalls = 0
  let callSeq = 0

  const emitCall = (call: ContentToolCall): LanguageModelV3StreamPart[] => {
    const id = `content-call-${++callSeq}`
    return [
      { type: "tool-input-start", id, toolName: call.name },
      { type: "tool-input-delta", id, delta: call.arguments },
      { type: "tool-input-end", id },
      {
        type: "tool-call",
        toolCallId: id,
        toolName: call.name,
        input: call.arguments,
      },
    ]
  }

  const emitResult = (
    result: ContentParseResult,
    id: string,
  ): LanguageModelV3StreamPart[] => {
    const parts: LanguageModelV3StreamPart[] = []
    if (result.text) parts.push({ type: "text-delta", id, delta: result.text })
    if (result.malformed) {
      // Never execute a partially parsed call: fail the step with the reason so
      // the session layer can re-prompt (see session/toolcall-recovery.ts).
      parts.push({
        type: "error",
        error: new MalformedToolCallError({
          reason: "content-tool-call",
          detail: options.engine ? `[${options.engine}] ${result.malformed.detail}` : result.malformed.detail,
          raw: result.malformed.raw,
        }),
      })
      return parts
    }
    for (const call of result.calls) parts.push(...emitCall(call))
    return parts
  }

  for await (const part of source) {
    if (!fallback) {
      yield part
      continue
    }
    if (part.type === "tool-call") {
      nativeCalls++
      yield part
      continue
    }
    if (part.type === "text-start") {
      states.set(part.id, {
        splitter: new ContentCallSplitter(options.toolNames),
        nativeAtStart: nativeCalls,
        pending: [],
      })
      yield part
      continue
    }
    if (part.type === "text-delta") {
      const state = states.get(part.id) ?? {
        splitter: new ContentCallSplitter(options.toolNames),
        nativeAtStart: nativeCalls,
        pending: [],
      }
      states.set(part.id, state)
      const result = state.splitter.push(part.delta)
      if (result.text) yield { type: "text-delta", id: part.id, delta: result.text }
      state.pending.push(...result.calls)
      if (result.malformed) state.malformed ??= result.malformed
      continue
    }
    if (part.type === "text-end") {
      const state = states.get(part.id)
      states.delete(part.id)
      if (state) {
        const result = state.splitter.flush()
        if (result.text) yield { type: "text-delta", id: part.id, delta: result.text }
        state.pending.push(...result.calls)
        if (result.malformed) state.malformed ??= result.malformed
        // The provider already produced a native call for this block; the text
        // is explanatory prose, not a fallback call.
        if (nativeCalls === state.nativeAtStart) {
          for (const out of emitResult(
            { text: "", calls: state.pending, malformed: state.malformed },
            part.id,
          )) {
            yield out
          }
        }
      }
      yield part
      continue
    }
    // reasoning-start / reasoning-delta / reasoning-end and everything else
    // pass through untouched: a call inside reasoning must never execute.
    yield part
  }

  // A stream may end without text-end (truncated provider response).
  for (const [id, state] of states) {
    const result = state.splitter.flush()
    if (result.text) yield { type: "text-delta", id, delta: result.text }
    state.pending.push(...result.calls)
    if (result.malformed) state.malformed ??= result.malformed
    for (const out of emitResult({ text: "", calls: state.pending, malformed: state.malformed }, id)) yield out
  }
}

async function* readParts(stream: ReadableStream<LanguageModelV3StreamPart>) {
  const reader = stream.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
      if (value) yield value
    }
  } finally {
    reader.releaseLock()
  }
}

/**
 * Middleware helper: normalize a provider stream before the AI SDK parses it.
 * Returns a stream with the same pull-based backpressure as the source.
 */
export function normalizeStreamResult(
  result: LanguageModelV3StreamResult,
  options: StreamNormalizerOptions,
): LanguageModelV3StreamResult {
  const iterator = normalizeStream(readParts(result.stream), options)[Symbol.asyncIterator]()
  const stream = new ReadableStream<LanguageModelV3StreamPart>({
    async pull(controller) {
      const next = await iterator.next()
      if (next.done) controller.close()
      else controller.enqueue(next.value)
    },
    async cancel(reason) {
      await iterator.return?.(reason)
    },
  })
  return { ...result, stream }
}
