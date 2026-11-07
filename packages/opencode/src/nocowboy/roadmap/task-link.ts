// The roadmap item ↔ NUTAUSIK task bridge.
//
// Roadmap is the source of truth for whether the work exists; the NUTAUSIK task
// is the execution record. Starting a roadmap item must open exactly one task,
// and starting it again must return that same task — never a second board.
//
// NUTAUSIK owns the link logic (task-link service, MCP `nutausik_task_link`);
// this module only decides when to call it and degrades to a warning when the
// memory server is unavailable. A failed link must never fail a worktree start:
// the code work is still valid, and the drift detector will report the gap.

import { existsSync } from "node:fs"
import { join } from "node:path"
import { callTool, type MemoryContext } from "@/nocowboy/nutausik-client"
import type { MemoryResult } from "@/nocowboy/memory-adapter"

export interface LinkedTaskSummary {
  slug: string
  featureId: string
  created: boolean
  started: boolean
  status: string
  duplicates: string[]
}

/** Transport seam: the default is the real NUTAUSIK MCP client. */
export type TaskLinkSender = (
  name: string,
  args: Record<string, unknown>,
  ctx: MemoryContext,
) => Promise<MemoryResult>

export interface EnsureLinkedTaskInput {
  root: string
  featureId: string
  /** Start the linked task after linking (QG-0 applies). */
  start?: boolean
  title?: string
  goal?: string
  acceptanceCriteria?: string
  /** Tests inject an in-process NUTAUSIK handler here. */
  send?: TaskLinkSender
}

export type EnsureLinkedTaskResult =
  | { ok: true; skipped: true }
  | { ok: true; skipped: false; task: LinkedTaskSummary }
  | { ok: false; error: string; warning: string }

/** Parse the JSON object NUTAUSIK's task-link command returns. */
function parseLinkedTask(text: string): LinkedTaskSummary | undefined {
  try {
    const value = JSON.parse(text) as Partial<LinkedTaskSummary>
    if (typeof value.slug !== "string" || !value.slug) return undefined
    return {
      slug: value.slug,
      featureId: String(value.featureId ?? ""),
      created: value.created === true,
      started: value.started === true,
      status: String(value.status ?? "planning"),
      duplicates: Array.isArray(value.duplicates) ? value.duplicates.map(String) : [],
    }
  } catch {
    return undefined
  }
}

/**
 * Ensure the one task linked to `featureId` exists (and optionally start it).
 *
 * Skips silently for projects that do not use NUTAUSIK: the harness must not
 * create a database behind the user's back. Returns a warning, not a throw, on
 * transport failure so a worktree start is never undone by memory being down.
 */
export async function ensureLinkedTask(input: EnsureLinkedTaskInput): Promise<EnsureLinkedTaskResult> {
  const featureId = input.featureId.trim()
  if (!featureId) return { ok: false, error: "feature id is required", warning: "NUTAUSIK task link skipped: empty feature id" }
  if (!existsSync(join(input.root, ".nutausik"))) return { ok: true, skipped: true }

  const send = input.send ?? callTool
  let result: MemoryResult
  try {
    result = await send(
      "nutausik_task_link",
      {
        feature: featureId,
        ...(input.start ? { start: true } : {}),
        ...(input.title ? { title: input.title } : {}),
        ...(input.goal ? { goal: input.goal } : {}),
        ...(input.acceptanceCriteria ? { acceptance_criteria: input.acceptanceCriteria } : {}),
      },
      { projectDir: input.root, timeoutMs: 5000 },
    )
  } catch (error) {
    return {
      ok: false,
      error: String(error),
      warning: `NUTAUSIK task link failed for roadmap item '${featureId}': ${String(error)}`,
    }
  }

  if (!result.ok) {
    return {
      ok: false,
      error: result.error.message,
      warning: `NUTAUSIK task link failed for roadmap item '${featureId}' (${result.error.code}): ${result.error.message}`,
    }
  }

  const task = parseLinkedTask(result.text)
  if (!task) {
    return {
      ok: false,
      error: "malformed task-link response",
      warning: `NUTAUSIK task link returned no usable task for roadmap item '${featureId}'`,
    }
  }
  return { ok: true, skipped: false, task }
}
