/**
 * Live dogfood for Chinese tool-calling — NEVER runs in CI.
 *
 * Opt in explicitly:
 *   NOCOWBOY_CHINESE_DOGFOOD=1 \
 *   NOCOWBOY_DOGFOOD_BASE_URL=https://api.moonshot.cn/v1 \
 *   NOCOWBOY_DOGFOOD_API_KEY=... \
 *   NOCOWBOY_DOGFOOD_MODEL=kimi-k2 \
 *   NOCOWBOY_DOGFOOD_FAMILY=kimi \
 *   bun test test/provider/chinese-toolcalling-live.test.ts
 *
 * With the flag unset the file is skipped before any provider or key is
 * touched, so a normal `bun test` is deterministic and offline.
 */
import { describe, expect, test } from "bun:test"
import { generateText, jsonSchema, tool, wrapLanguageModel } from "ai"
import type { LanguageModelV3Middleware } from "@ai-sdk/provider"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { familyOf, normalizeStreamResult, type ChineseFamily } from "../../src/provider/chinese-toolcall"

const enabled = process.env["NOCOWBOY_CHINESE_DOGFOOD"] === "1"
const baseURL = process.env["NOCOWBOY_DOGFOOD_BASE_URL"]
const apiKey = process.env["NOCOWBOY_DOGFOOD_API_KEY"]
const modelID = process.env["NOCOWBOY_DOGFOOD_MODEL"] ?? ""

type Observed = { tool: string; input: Record<string, unknown> }

describe.skipIf(!enabled)("live Chinese tool-calling dogfood", () => {
  test(
    "read → write → bash → multitool",
    async () => {
      expect(baseURL).toBeString()
      expect(apiKey).toBeString()
      expect(modelID).not.toBe("")

      const observed: Observed[] = []
      const record = (tool: string, input: Record<string, unknown>) => {
        observed.push({ tool, input })
        return `${tool} ok`
      }

      const provider = createOpenAICompatible({
        name: "dogfood",
        baseURL: baseURL!,
        apiKey: apiKey!,
      })

      const family: ChineseFamily | undefined =
        (process.env["NOCOWBOY_DOGFOOD_FAMILY"] as ChineseFamily | undefined) ??
        familyOf({ providerID: "dogfood", api: { id: modelID }, id: modelID })
      const middleware: LanguageModelV3Middleware[] = [
        {
          specificationVersion: "v3",
          ...(family
            ? {
                async wrapStream(args: Parameters<NonNullable<LanguageModelV3Middleware["wrapStream"]>>[0]) {
                  return normalizeStreamResult(await args.doStream(), {
                    engine: family,
                    toolNames: ["read", "write", "bash", "multi"],
                  })
                },
              }
            : {}),
        },
      ]

      const model = wrapLanguageModel({ model: provider.chatModel(modelID), middleware })
      const tools = {
        read: tool({
          description: "Read a file",
          inputSchema: jsonSchema<{ filePath: string }>({
            type: "object",
            properties: { filePath: { type: "string" } },
            required: ["filePath"],
          }),
          execute: async (input) => record("read", input),
        }),
        write: tool({
          description: "Write a file",
          inputSchema: jsonSchema<{ filePath: string; content: string }>({
            type: "object",
            properties: { filePath: { type: "string" }, content: { type: "string" } },
            required: ["filePath", "content"],
          }),
          execute: async (input) => record("write", input),
        }),
        bash: tool({
          description: "Run a shell command",
          inputSchema: jsonSchema<{ command: string }>({
            type: "object",
            properties: { command: { type: "string" } },
            required: ["command"],
          }),
          execute: async (input) => record("bash", input),
        }),
        multi: tool({
          description: "Run several actions at once",
          inputSchema: jsonSchema<{ actions: string[] }>({
            type: "object",
            properties: { actions: { type: "array", items: { type: "string" } } },
            required: ["actions"],
          }),
          execute: async (input) => record("multi", input),
        }),
      }

      const prompts = [
        "Call read for a.ts.",
        "Call write for b.ts with content 'hello'.",
        "Call bash to print the working directory.",
        "Call multi with two actions.",
      ]
      for (const prompt of prompts) {
        await generateText({
          model,
          tools,
          toolChoice: "required",
          prompt,
        })
      }

      const called = new Set(observed.map((item) => item.tool))
      expect(called.has("read")).toBe(true)
      expect(called.has("write")).toBe(true)
      expect(called.has("bash")).toBe(true)
      expect(called.has("multi")).toBe(true)
      console.log(`[dogfood] ${modelID} (${family ?? "unknown"}): ${observed.length} calls`, observed)
    },
    120_000,
  )
})
