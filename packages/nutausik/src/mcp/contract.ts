// The memory tool surface is a contract, not an implicit agreement.
//
// The harness client (packages/opencode/src/nocowboy/nutausik-client.ts) calls
// these tools by name over MCP. Renaming a tool, changing a required argument or
// extending the memory-type enum must fail
// tests/unit/certification-contract.test.ts before it silently breaks a running
// agent, which is the point of declaring it once here.

/** Memory entry types accepted by nutausik_memory_add. */
export const MEMORY_TYPES = ["pattern", "gotcha", "convention", "context", "dead_end"] as const

export interface MemoryToolSpec {
  name: string
  required: readonly string[]
  properties: readonly string[]
}

/**
 * Every memory tool the server exposes, with the arguments it requires and the
 * properties it accepts. A tool missing from this list is not part of the
 * contract; a tool in this list must exist in TOOLS with exactly these fields.
 */
export const MEMORY_TOOL_CONTRACT: readonly MemoryToolSpec[] = [
  { name: "nutausik_memory_add", required: ["type", "title", "content"], properties: ["type", "title", "content", "tags", "task_slug"] },
  { name: "nutausik_memory_search", required: ["query"], properties: ["query", "limit"] },
  { name: "nutausik_memory_get", required: ["id"], properties: ["id"] },
  { name: "nutausik_memory_update", required: ["id"], properties: ["id", "title", "content", "tags"] },
  { name: "nutausik_memory_delete", required: ["id"], properties: ["id"] },
  { name: "nutausik_memory_list", required: [], properties: ["type", "task_slug"] },
  { name: "nutausik_memory_compact", required: [], properties: ["last"] },
  { name: "nutausik_memory_surface", required: [], properties: ["last"] },
  { name: "nutausik_memory_block", required: [], properties: ["last"] },
  { name: "nutausik_memory_decide", required: ["decision"], properties: ["decision", "rationale", "task_slug"] },
]

/** The tools that record a completion and the evidence backing it. */
export const CERTIFICATION_TOOL_CONTRACT: readonly MemoryToolSpec[] = [
  { name: "nutausik_task_done", required: ["slug"], properties: ["slug", "ac_verified", "memory_status"] },
  { name: "nutausik_ac_evidence_log", required: ["slug", "evidence"], properties: ["slug", "evidence"] },
  { name: "nutausik_ac_evidence_list", required: ["slug"], properties: ["slug"] },
]

/** One tool call the harness client makes; every argument must be declared. */
export interface HarnessClientCall {
  tool: string
  args: readonly string[]
}

export const HARNESS_CLIENT_CALLS: readonly HarnessClientCall[] = [
  { tool: "nutausik_memory_block", args: ["last"] },
  { tool: "nutausik_coherence_check", args: ["steps"] },
  { tool: "nutausik_handoff_load", args: [] },
  { tool: "nutausik_ac_evidence_list", args: ["slug"] },
]

