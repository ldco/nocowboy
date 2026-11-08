/**
 * Static prompt inventory and composition map.
 *
 * Reads the real prompt files from disk (provider prompts, tool descriptions,
 * rules, AGENTS.md, soul) and the real in-code anchors from `SystemPrompt`, so
 * the inventory cannot drift from what the harness actually sends. Dynamic
 * context is reported as unavailable with a reason, never estimated.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs"
import { basename, join, relative } from "node:path"
import { SystemPrompt } from "@/session/system"
import { PromptTokenizer } from "./tokenizer"
import type { CategoryShare, Composition, Inventory, PromptSource, SourceCategory } from "./types"

export interface InventoryOptions {
  /** Repository root. */
  root: string
  /** Agent whose role anchor is part of the composition. */
  agent?: { name: string; description?: string }
  /** Compose only these prompt variants. Defaults to every provider prompt. */
  promptVariants?: string[]
}

const SAMPLE_AGENT = {
  name: "worker",
  description: "Primary engineering agent — implements, refactors, tests, debugs.",
}

/** Prompt files selected by `SystemPrompt.provider` for a model. */
export const PROVIDER_VARIANTS: ReadonlyArray<{ id: string; file: string }> = [
  { id: "anthropic", file: "anthropic" },
  { id: "default", file: "default" },
  { id: "beast", file: "beast" },
  { id: "codex", file: "codex" },
  { id: "gemini", file: "gemini" },
  { id: "gpt", file: "gpt" },
  { id: "gpt55", file: "nocowboy-gpt-5.5" },
  { id: "kimi", file: "kimi" },
  { id: "ling", file: "ling" },
  { id: "trinity", file: "trinity" },
  { id: "nocowboy-ru", file: "nocowboy-ru" },
]

const CATEGORY_ORDER: SourceCategory[] = [
  "provider",
  "agent",
  "identity",
  "instructions",
  "rules",
  "tools",
  "skills",
  "mcp",
  "memory",
  "retrieved",
  "conversation",
  "tool_output",
]

function readText(path: string): string | undefined {
  try {
    if (!existsSync(path)) return undefined
    return readFileSync(path, "utf-8")
  } catch {
    return undefined
  }
}

function source(
  id: string,
  category: SourceCategory,
  label: string,
  text: string | undefined,
  detail: string,
): PromptSource {
  if (text === undefined) {
    return { id, category, label, tokens: null, status: "unavailable", detail }
  }
  return { id, category, label, tokens: PromptTokenizer.count(text), status: "measured", detail }
}

function unavailable(id: string, category: SourceCategory, label: string, detail: string): PromptSource {
  return { id, category, label, tokens: null, status: "unavailable", detail }
}

function listFiles(dir: string, predicate: (name: string) => boolean): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && predicate(entry.name))
      .map((entry) => join(dir, entry.name))
      .sort()
  } catch {
    return []
  }
}

function listFilesRecursive(dir: string, predicate: (name: string) => boolean): string[] {
  const out: string[] = []
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) out.push(...listFilesRecursive(full, predicate))
      else if (entry.isFile() && predicate(entry.name)) out.push(full)
    }
  } catch {
    return out
  }
  return out.sort()
}

function shares(sources: PromptSource[]): CategoryShare[] {
  const totals = new Map<SourceCategory, number>()
  for (const item of sources) {
    if (item.status !== "measured" || item.tokens === null) continue
    totals.set(item.category, (totals.get(item.category) ?? 0) + item.tokens)
  }
  const measured = Array.from(totals.values()).reduce((sum, value) => sum + value, 0)
  return CATEGORY_ORDER.filter((category) => totals.has(category)).map((category) => {
    const tokens = totals.get(category) ?? 0
    return { category, tokens, share: measured === 0 ? 0 : tokens / measured }
  })
}

function buildComposition(input: {
  key: string
  promptFile: string
  providerText: string
  shared: PromptSource[]
  budgeted: PromptSource[]
}): Composition {
  const sources = [
    source("provider." + input.key, "provider", `session/prompt/${input.promptFile}`, input.providerText, "model-specific provider prompt"),
    ...input.shared,
    ...input.budgeted,
  ]
  const measured = sources.filter((item) => item.status === "measured" && item.tokens !== null)
  const measuredTokens = measured.reduce((sum, item) => sum + (item.tokens ?? 0), 0)
  const stableTokens = measured
    .filter((item) => item.category !== "conversation" && item.category !== "tool_output")
    .reduce((sum, item) => sum + (item.tokens ?? 0), 0)
  const budgetedTokens = sources
    .filter((item) => item.status === "budgeted" && item.tokens !== null)
    .reduce((sum, item) => sum + (item.tokens ?? 0), 0)
  return {
    key: input.key,
    promptFile: input.promptFile,
    sources,
    measuredTokens,
    stableTokens,
    budgetedTokens,
    shares: shares(sources),
  }
}

export namespace PromptInventory {
  /** Build the inventory for the repository at `options.root`. */
  export function build(options: InventoryOptions): Inventory {
    const root = options.root
    const agent = options.agent ?? SAMPLE_AGENT
    const promptDir = join(root, "packages/opencode/src/session/prompt")
    const toolDir = join(root, "packages/opencode/src/tool")
    const rulesDir = join(root, ".nocowboy/rules")
    const agentsFile = join(root, "AGENTS.md")
    const soulFile = join(root, "packages/opencode/src/nocowboy/soul.txt")

    const promptFiles = listFiles(promptDir, (name) => name.endsWith(".txt"))
    const prompts: PromptSource[] = promptFiles.map((path) =>
      source(
        `provider.${basename(path, ".txt")}`,
        "provider",
        relative(root, path),
        readText(path),
        "provider/mode prompt on disk",
      ),
    )
    // Agent-scoped system prompts (compaction, explore, scout, summary, title).
    const agentPromptDir = join(root, "packages/opencode/src/agent/prompt")
    const agentPromptFiles = listFiles(agentPromptDir, (name) => name.endsWith(".txt"))
    const agentTexts = agentPromptFiles.map((path) => readText(path))
    for (const [index, path] of agentPromptFiles.entries()) {
      prompts.push(
        source(`agent.${basename(path, ".txt")}`, "agent", relative(root, path), agentTexts[index], "agent system prompt"),
      )
    }

    const ruleFiles = listFiles(rulesDir, (name) => name.endsWith(".md"))
    const ruleTexts = ruleFiles.map((path) => readText(path))
    const ruleSources: PromptSource[] = ruleFiles.map((path, index) =>
      source(`rule.${basename(path, ".md")}`, "rules", relative(root, path), ruleTexts[index], "project rule injected every turn"),
    )

    // `plan-enter.txt` is dead: nothing imports it and no tool sends it, so
    // counting it would overstate the real request. `plan-exit.txt` is imported
    // by nocowboy/tool/plan.ts and stays. Generic detection is not worth a
    // source-graph pass here; the exclusion is explicit and reviewed.
    const toolFiles = listFilesRecursive(toolDir, (name) => name.endsWith(".txt") && name !== "plan-enter.txt")
    const toolTexts = toolFiles.map((path) => readText(path))
    const toolSources: PromptSource[] = toolFiles.map((path, index) =>
      source(`tool.${relative(toolDir, path)}`, "tools", relative(root, path), toolTexts[index], "tool description in the request"),
    )

    const soulText = readText(soulFile)
    const agentsText = readText(agentsFile)
    const identityText = SystemPrompt.identityAnchor()
    const criticalText = SystemPrompt.criticalRules()
    const agentText = SystemPrompt.agentAnchor(agent)
    const agentPromptFile = join(root, "packages/opencode/src/agent/prompt", `${agent.name}.txt`)
    const agentPromptText = readText(agentPromptFile)

    const shared: PromptSource[] = [
      source("identity.soul", "identity", "soul.txt", soulText, "NoCowboy soul (English)"),
      source("identity.anchor", "identity", "identityAnchor()", identityText, "in-code identity anchor"),
      source("identity.critical_rules", "identity", "criticalRules()", criticalText, "in-code critical rules block"),
      source("identity.agent_anchor", "identity", `agentAnchor(${agent.name})`, agentText, "role anchor for the active agent"),
      source("instructions.agents", "instructions", "AGENTS.md", agentsText, "project instruction file"),
      source("agent.active", "agent", `agent/prompt/${agent.name}.txt`, agentPromptText, "active agent system prompt"),
      ...ruleSources,
      ...toolSources,
    ]

    const sharedTexts = [
      soulText,
      identityText,
      criticalText,
      agentText,
      agentsText,
      agentPromptText,
      ...ruleTexts,
      ...toolTexts,
    ].filter((value): value is string => typeof value === "string" && value.length > 0)

    // Real configured ceilings, not guesses. `MAX_BYTES` is the truncation
    // limit in src/tool/truncate.ts; converting it with the same tokenizer
    // yields the worst-case token budget a single tool output can add.
    const toolOutput: PromptSource = {
      id: "dynamic.tool_output",
      category: "tool_output",
      label: "tool output budget (MAX_BYTES)",
      tokens: PromptTokenizer.count("x".repeat(50 * 1024)),
      status: "budgeted",
      detail: "upper bound from MAX_BYTES=50 KiB in src/tool/truncate.ts; actual outputs are data-dependent",
    }

    const budgeted: PromptSource[] = [toolOutput]

    const dynamicUnavailable: PromptSource[] = [
      unavailable("dynamic.skills", "skills", "skills index", "skill catalog is discovered at runtime from installed skills"),
      unavailable("dynamic.tool_schemas", "tools", "tool JSON schemas", "generated from Effect Schemas at request time; the measured tool share covers description text only"),
      unavailable("dynamic.mcp", "mcp", "MCP tool descriptions", "depends on which MCP servers are connected for the workspace"),
      unavailable("dynamic.memory", "memory", "NUTAUSIK memory block", "fetched at runtime; content varies per project state"),
      unavailable("dynamic.retrieved", "retrieved", "retrieved context", "semantic/repomap retrieval is query-dependent"),
      unavailable("dynamic.conversation", "conversation", "conversation history", "grows per session; bounded by compaction, not static"),
    ]

    const variants = options.promptVariants ?? PROVIDER_VARIANTS.map((variant) => variant.file)
    const compositions: Composition[] = []
    const texts: Record<string, string> = {}
    for (const variant of variants) {
      const file = `${variant}.txt`
      const path = join(promptDir, file)
      const text = readText(path)
      if (text === undefined) continue
      compositions.push(
        buildComposition({
          key: variant,
          promptFile: file,
          providerText: text,
          shared,
          budgeted,
        }),
      )
      texts[variant] = [text, ...sharedTexts].join("\n")
    }

    return {
      method: PromptTokenizer.method,
      prompts,
      compositions,
      texts,
      unavailable: [...dynamicUnavailable, ...budgeted],
    }
  }
}
