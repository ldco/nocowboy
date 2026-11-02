/**
 * Model-family bucketing shared by developer-mode metrics and the Chinese
 * tool-calling normalizer. Dependency-free on purpose: the provider transform
 * space imports it, so it must not pull in SQLite, fs or Global.
 */

export type ModelFamily =
  | "deepseek"
  | "kimi"
  | "qwen"
  | "glm"
  | "claude"
  | "gemini"
  | "gpt"
  | "llama"
  | "mistral"
  | "other"

/** Families this engine normalizes tool calls for. */
export const CHINESE_FAMILIES = ["deepseek", "kimi", "qwen", "glm"] as const
export type ChineseFamily = (typeof CHINESE_FAMILIES)[number]

/**
 * Model-family bucketing for the UI. Chinese families come first because the
 * feature exists to measure DeepSeek/Kimi/Qwen/GLM tool-calling reliability.
 */
export function modelFamily(input: { providerID: string; modelID: string }): ModelFamily {
  const value = `${input.providerID}/${input.modelID}`.toLowerCase()
  const families: [RegExp, ModelFamily][] = [
    [/deepseek/, "deepseek"],
    [/kimi|moonshot/, "kimi"],
    [/qwen/, "qwen"],
    [/glm|zhipu|chatglm/, "glm"],
    [/claude|anthropic/, "claude"],
    [/gemini|google/, "gemini"],
    [/gpt|openai|codex|(^|[^a-z])o[1-4]([^0-9]|$)/, "gpt"],
    [/llama|meta-llama/, "llama"],
    [/mistral|mixtral|codestral/, "mistral"],
  ]
  for (const [pattern, family] of families) {
    if (pattern.test(value)) return family
  }
  return "other"
}

