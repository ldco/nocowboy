import { describe, expect, test } from "bun:test"
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider"
import {
  ContentCallSplitter,
  familyOf,
  normalizeContentToolCalls,
  normalizeStream,
  normalizeStreamResult,
  systemHintForModel,
  v4FlagsFor,
} from "../../src/provider/chinese-toolcall"
import { ProviderTransform } from "../../src/provider/transform"

function model(id: string, providerID: string, npm = "@ai-sdk/openai-compatible", reasoning = false) {
  return {
    id,
    providerID,
    api: { id, npm, url: "https://example.test" },
    name: id,
    capabilities: {
      temperature: true,
      reasoning,
      attachment: false,
      toolcall: true,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 128000, output: 8192 },
    status: "active",
    options: {},
    headers: {},
  } as any
}

async function collect(parts: AsyncIterable<LanguageModelV3StreamPart>) {
  const out: LanguageModelV3StreamPart[] = []
  for await (const part of parts) out.push(part)
  return out
}

async function* source(parts: LanguageModelV3StreamPart[]) {
  for (const part of parts) yield part
}

describe("chinese tool-calling family", () => {
  test("detects DeepSeek, Kimi/Moonshot, Qwen and GLM", () => {
    expect(familyOf(model("deepseek-chat", "deepseek"))).toBe("deepseek")
    expect(familyOf(model("moonshotai/kimi-k2", "openrouter"))).toBe("kimi")
    expect(familyOf(model("kimi-k2-thinking", "moonshot"))).toBe("kimi")
    expect(familyOf(model("qwen3-coder", "alibaba"))).toBe("qwen")
    expect(familyOf(model("glm-4.6", "zai"))).toBe("glm")
    expect(familyOf(model("claude-sonnet-4", "anthropic"))).toBeUndefined()
    expect(familyOf(model("gpt-5", "openai"))).toBeUndefined()
  })

  test("adds a format rule for every Chinese family and none for Claude", () => {
    expect(systemHintForModel(model("kimi-k2", "moonshot"))).toContain("tool_calls")
    expect(systemHintForModel(model("qwen3-coder", "alibaba"))).toContain("native tool_calls")
    expect(systemHintForModel(model("glm-4.6", "zai"))).toContain("native tool_calls")
    expect(systemHintForModel(model("deepseek-chat", "deepseek"))).toContain("reasoning_content")
    expect(systemHintForModel(model("claude-sonnet-4", "anthropic"))).toBeUndefined()
  })

  test("DeepSeek v4 gets the thinking flag, earlier ids do not", () => {
    expect(v4FlagsFor(model("deepseek-v4", "deepseek"))).toEqual({ thinking: { type: "enabled" } })
    expect(v4FlagsFor(model("deepseek/deepseek-v4", "openrouter"))).toEqual({ thinking: { type: "enabled" } })
    expect(v4FlagsFor(model("deepseek-chat", "deepseek"))).toBeUndefined()
    expect(v4FlagsFor(model("deepseek-r1", "deepseek"))).toBeUndefined()
    expect(v4FlagsFor(model("kimi-k2", "moonshot"))).toBeUndefined()
  })
})

describe("content tool-call normalizer", () => {
  test("leaves ordinary prose untouched", () => {
    const result = normalizeContentToolCalls("I will read the file first.")
    expect(result.text).toBe("I will read the file first.")
    expect(result.calls).toEqual([])
    expect(result.malformed).toBeUndefined()
  })

  test("recovers a JSON call printed in content", () => {
    const result = normalizeContentToolCalls(
      'Let me read it.\n{"name": "read", "arguments": {"filePath": "a.ts"}}\n',
      ["read"],
    )
    expect(result.calls).toEqual([{ name: "read", arguments: '{"filePath":"a.ts"}' }])
    expect(result.text).toBe("Let me read it.\n\n")
  })

  test("recovers OpenAI-style tool_calls JSON and a fenced json block", () => {
    const openai = normalizeContentToolCalls(
      '{"tool_calls":[{"function":{"name":"bash","arguments":"{\\"command\\":\\"ls\\"}"}}]}',
      ["bash"],
    )
    expect(openai.calls).toEqual([{ name: "bash", arguments: '{"command":"ls"}' }])

    const fenced = normalizeContentToolCalls(
      'Running:\n```json\n{"tool":"read","parameters":{"filePath":"b.ts"}}\n```\n',
      ["read"],
    )
    expect(fenced.calls).toEqual([{ name: "read", arguments: '{"filePath":"b.ts"}' }])
    expect(fenced.text).toBe("Running:\n\n")
  })

  test("recovers XML tool calls emitted by Kimi/Qwen templates", () => {
    const tagged = normalizeContentToolCalls(
      '<tool_call><tool_name>read</tool_name><parameters>{"filePath":"c.ts"}</parameters></tool_call>',
      ["read"],
    )
    expect(tagged.calls).toEqual([{ name: "read", arguments: '{"filePath":"c.ts"}' }])

    const jsonBody = normalizeContentToolCalls(
      '<tool_call>{"name":"read","arguments":{"filePath":"d.ts"}}</tool_call>',
      ["read"],
    )
    expect(jsonBody.calls).toEqual([{ name: "read", arguments: '{"filePath":"d.ts"}' }])

    const multi = normalizeContentToolCalls(
      [
        "<tool_calls>",
        '<tool_call><tool_name>read</tool_name><parameters>{"filePath":"e.ts"}</parameters></tool_call>',
        '<tool_call><tool_name>bash</tool_name><parameters>{"command":"pwd"}</parameters></tool_call>',
        "</tool_calls>",
      ].join("\n"),
      ["read", "bash"],
    )
    expect(multi.calls).toEqual([
      { name: "read", arguments: '{"filePath":"e.ts"}' },
      { name: "bash", arguments: '{"command":"pwd"}' },
    ])

    const parameterTags = normalizeContentToolCalls(
      '<function name="read"><parameter name="filePath">f.ts</parameter></function>',
      ["read"],
    )
    expect(parameterTags.calls).toEqual([{ name: "read", arguments: '{"filePath":"f.ts"}' }])
  })

  test("matches a tool name case-insensitively and rejects an unknown tool", () => {
    const lower = normalizeContentToolCalls('{"name":"READ","arguments":{"filePath":"g.ts"}}', ["read"])
    expect(lower.calls).toEqual([{ name: "read", arguments: '{"filePath":"g.ts"}' }])

    const unknown = normalizeContentToolCalls('{"name":"nope","arguments":{}}', ["read"])
    expect(unknown.calls).toEqual([])
    expect(unknown.malformed?.detail).toContain("unknown tool")
  })

  test("reports broken call JSON as malformed instead of dropping it silently", () => {
    const truncated = normalizeContentToolCalls('{"name":"read","arguments":{"filePath":"h', ["read"])
    expect(truncated.calls).toEqual([])
    expect(truncated.malformed?.detail).toContain("unterminated JSON tool call")

    const broken = normalizeContentToolCalls('{"name":"read", "arguments": {oops}}', ["read"])
    expect(broken.calls).toEqual([])
    expect(broken.malformed?.detail).toContain("not valid JSON")
  })

  test("does not mistake a JSON example in prose for a tool call", () => {
    const result = normalizeContentToolCalls('The config looks like {"theme":"dark"} — done.', [])
    expect(result.calls).toEqual([])
    expect(result.malformed).toBeUndefined()
    expect(result.text).toContain('{"theme":"dark"}')
  })

  test("streams text before the marker and holds the candidate until it closes", () => {
    const splitter = new ContentCallSplitter(["read"])
    const first = splitter.push("Let me look. ")
    expect(first.text).toBe("Let me look. ")
    const second = splitter.push('{"name":"read","arguments":')
    expect(second.text).toBe("")
    expect(splitter.pending).toBeGreaterThan(0)
    const third = splitter.push('{"filePath":"i.ts"}}')
    expect(third.calls).toEqual([{ name: "read", arguments: '{"filePath":"i.ts"}' }])
    expect(third.text).toBe("")
    expect(splitter.pending).toBe(0)
  })
})

describe("content tool-call stream middleware", () => {
  test("Kimi: a call printed as JSON content becomes a strict tool-call event", async () => {
    const parts = await collect(
      normalizeStream(
        source([
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: "I will read it.\n" },
          { type: "text-delta", id: "t", delta: '{"name":"read","arguments":{"filePath":"a.ts"}}' },
          { type: "text-end", id: "t" },
          { type: "finish", finishReason: "tool-calls", usage: { inputTokens: 1, outputTokens: 1 } } as any,
        ]),
        { engine: "kimi", toolNames: ["read"] },
      ),
    )
    expect(parts[0].type).toBe("text-start")
    expect(parts.filter((part) => part.type === "tool-input-start")).toHaveLength(1)
    expect(parts.some((part) => part.type === "tool-call")).toBe(true)
    const call = parts.find((part) => part.type === "tool-call") as any
    expect(call.toolName).toBe("read")
    expect(JSON.parse(call.input)).toEqual({ filePath: "a.ts" })
    const text = parts
      .filter((part) => part.type === "text-delta")
      .map((part: any) => part.delta)
      .join("")
    expect(text).toBe("I will read it.\n")
  })


  test("mocked responses from each family normalize to one strict call", async () => {
    const cases: { family: "deepseek" | "kimi" | "qwen" | "glm"; content: string }[] = [
      { family: "deepseek", content: '{"name":"read","arguments":{"filePath":"deepseek.ts"}}' },
      { family: "kimi", content: 'I will read it.\n{"name":"read","arguments":{"filePath":"kimi.ts"}}' },
      {
        family: "qwen",
        content: '<tool_call><tool_name>read</tool_name><parameters>{"filePath":"qwen.ts"}</parameters></tool_call>',
      },
      {
        family: "glm",
        content: '```json\n{"tool_calls":[{"function":{"name":"read","arguments":{"filePath":"glm.ts"}}}]}\n```',
      },
    ]
    for (const item of cases) {
      const parts = await collect(
        normalizeStream(
          source([
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: item.content },
            { type: "text-end", id: "t" },
          ]),
          { engine: item.family, toolNames: ["read"] },
        ),
      )
      const calls = parts.filter((part) => part.type === "tool-call") as any[]
      expect(calls).toHaveLength(1)
      expect(calls[0].toolName).toBe("read")
      expect(JSON.parse(calls[0].input).filePath).toBe(`${item.family}.ts`)
    }
  })

  test("reasoning deltas are never converted into tool calls", async () => {
    const parts = await collect(
      normalizeStream(
        source([
          { type: "reasoning-start", id: "r" },
          { type: "reasoning-delta", id: "r", delta: 'I should call {"name":"read","arguments":{}}' },
          { type: "reasoning-end", id: "r" },
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: "No call here." },
          { type: "text-end", id: "t" },
        ]),
        { engine: "deepseek", toolNames: ["read"] },
      ),
    )
    expect(parts.filter((part) => part.type === "tool-call")).toEqual([])
    expect(parts.find((part) => part.type === "reasoning-delta")).toBeDefined()
  })

  test("does not synthesize a second call when the provider emitted a native one", async () => {
    const parts = await collect(
      normalizeStream(
        source([
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: 'Example: {"name":"read","arguments":{}}' },
          { type: "tool-call", toolCallId: "native", toolName: "read", input: '{"filePath":"a.ts"}' },
          { type: "text-end", id: "t" },
        ]),
        { engine: "qwen", toolNames: ["read"] },
      ),
    )
    expect(parts.filter((part) => part.type === "tool-call")).toHaveLength(1)
    expect((parts.find((part) => part.type === "tool-call") as any).toolCallId).toBe("native")
  })

  test("an unrecoverable content call becomes an explicit error part", async () => {
    const parts = await collect(
      normalizeStream(
        source([
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: '{"name":"read","arguments":{"filePath":"x' },
          { type: "text-end", id: "t" },
        ]),
        { engine: "glm", toolNames: ["read"] },
      ),
    )
    const error = parts.find((part) => part.type === "error") as any
    expect(error).toBeDefined()
    expect(error.error.name).toBe("MalformedToolCallError")
    expect(error.error.data.reason).toBe("content-tool-call")
    expect(parts.filter((part) => part.type === "tool-call")).toEqual([])
  })

  test("flushes a truncated stream with no text-end", async () => {
    const parts = await collect(
      normalizeStream(
        source([
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: '{"name":"read","arguments":{"filePath":"z.ts"}}' },
        ]),
        { engine: "kimi", toolNames: ["read"] },
      ),
    )
    expect(parts.filter((part) => part.type === "tool-call")).toHaveLength(1)
  })

  test("normalizeStreamResult preserves a ReadableStream provider result", async () => {
    const providerStream = new ReadableStream<LanguageModelV3StreamPart>({
      start(controller) {
        controller.enqueue({ type: "text-start", id: "t" })
        controller.enqueue({
          type: "text-delta",
          id: "t",
          delta: '{"name":"read","arguments":{"filePath":"r.ts"}}',
        })
        controller.enqueue({ type: "text-end", id: "t" })
        controller.close()
      },
    })
    const result = normalizeStreamResult({ stream: providerStream }, { engine: "kimi", toolNames: ["read"] })
    const parts: LanguageModelV3StreamPart[] = []
    const reader = result.stream.getReader()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) parts.push(value)
    }
    expect(parts.filter((part) => part.type === "tool-call")).toHaveLength(1)
  })
})

describe("provider transform integration", () => {
  test("DeepSeek v4 reasoning model gets the thinking flag", () => {
    const options = ProviderTransform.options({
      model: model("deepseek-v4", "deepseek", "@ai-sdk/openai-compatible", true),
      sessionID: "ses_test",
    })
    expect(options.thinking).toEqual({ type: "enabled" })
  })

  test("DeepSeek chat does not receive the v4 flag", () => {
    const options = ProviderTransform.options({
      model: model("deepseek-chat", "deepseek", "@ai-sdk/openai-compatible", true),
      sessionID: "ses_test",
    })
    expect(options.thinking).toBeUndefined()
  })

  test("Qwen on DashScope enables thinking, GLM on zai enables thinking", () => {
    const qwen = ProviderTransform.options({
      model: model("qwen3-coder", "alibaba-cn", "@ai-sdk/openai-compatible", true),
      sessionID: "ses_test",
    })
    expect(qwen.enable_thinking).toBe(true)

    const glm = ProviderTransform.options({
      model: model("glm-4.6", "zai", "@ai-sdk/openai-compatible", true),
      sessionID: "ses_test",
    })
    expect(glm.thinking).toEqual({ type: "enabled", clear_thinking: false })
  })

  test("non-Chinese models keep the system prompt unchanged", () => {
    expect(ProviderTransform.toolCallFamily(model("claude-sonnet-4", "anthropic", "@ai-sdk/anthropic"))).toBeUndefined()
    expect(ProviderTransform.toolCallSystemHint(model("claude-sonnet-4", "anthropic", "@ai-sdk/anthropic"))).toBeUndefined()
    expect(ProviderTransform.toolCallSystemHint(model("kimi-k2", "moonshot"))).toContain("tool_calls")
  })
})
