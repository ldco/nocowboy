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

interface EnsureLinkedTaskInput {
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

type EnsureLinkedTaskResult =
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

/** Slugs of the tasks a `nutausik_task_list` response names. */
function parseTaskSlugs(text: string): string[] {
  const trimmed = text.trim()
  if (!trimmed || /^no tasks$/i.test(trimmed)) return []
  // The MCP list contract is one plain line per task: "<slug> <status> <title>".
  // JSON is accepted too, so a different transport (or a test seam) cannot make
  // this return "no tasks" silently.
  try {
    const value = JSON.parse(trimmed) as unknown
    if (Array.isArray(value)) {
      const slugs: string[] = []
      for (const row of value) {
        if (typeof row === "string") {
          if (row.trim()) slugs.push(row.trim())
          continue
        }
        if (row && typeof row === "object" && typeof (row as { slug?: unknown }).slug === "string") {
          const slug = (row as { slug: string }).slug.trim()
          if (slug) slugs.push(slug)
        }
      }
      return slugs
    }
  } catch {
    // Not JSON: the documented line contract below.
  }
  const slugs: string[] = []
  for (const line of trimmed.split("\n")) {
    const slug = line.trim().split(/\s+/)[0]
    if (slug) slugs.push(slug)
  }
  return slugs
}

export interface LinkedTaskCloseResult {
  ok: boolean
  /** Slugs this call moved to `done` (already-done tasks are not repeated). */
  closed: string[]
  warnings: string[]
  error?: string
}

/**
 * Close the tasks linked to a finished roadmap feature.
 *
 * Promotion is the moment the work stops existing: leaving its task `active`
 * turns the sidebar into a wall of stale "in progress" rows (32 of them in
 * NoCowboy's own board after its roadmap was archived). Best-effort like the
 * link: an outage is a warning and a drift report, never a failed promotion.
 */
export async function closeLinkedTask(input: {
  root: string
  featureId: string
  /** Why the task is closing, for the task's own record. */
  reason?: string
  send?: TaskLinkSender
}): Promise<LinkedTaskCloseResult> {
  const featureId = input.featureId.trim()
  if (!featureId) return { ok: false, closed: [], warnings: [], error: "feature id is required" }
  if (!existsSync(join(input.root, ".nutausik"))) return { ok: true, closed: [], warnings: [] }

  const send = input.send ?? callTool
  const ctx: MemoryContext = { projectDir: input.root, timeoutMs: 5000 }
  let listed: MemoryResult
  try {
    listed = await send("nutausik_task_list", { feature: featureId, status: "active" }, ctx)
  } catch (error) {
    return { ok: false, closed: [], warnings: [`NUTAUSIK task lookup failed for '${featureId}': ${String(error)}`] }
  }
  if (!listed.ok) {
    return {
      ok: false,
      closed: [],
      warnings: [`NUTAUSIK task lookup failed for '${featureId}' (${listed.error.code}): ${listed.error.message}`],
    }
  }

  const closed: string[] = []
  const warnings: string[] = []
  for (const slug of parseTaskSlugs(listed.text)) {
    try {
      const done = await send("nutausik_task_done", { slug, ac_verified: true, memory_status: "available" }, ctx)
      if (done.ok) closed.push(slug)
      else warnings.push(`could not close task '${slug}' for '${featureId}': ${done.error.message}`)
    } catch (error) {
      warnings.push(`could not close task '${slug}' for '${featureId}': ${String(error)}`)
    }
  }
  return { ok: true, closed, warnings }
}

/**
 * Return the linked task to `active` when a finished feature is re-opened by an
 * audit regression. Mirrors `closeLinkedTask`: the board follows the roadmap.
 */
export async function reopenLinkedTask(input: {
  root: string
  featureId: string
  reason?: string
  send?: TaskLinkSender
}): Promise<LinkedTaskCloseResult> {
  const featureId = input.featureId.trim()
  if (!featureId) return { ok: false, closed: [], warnings: [], error: "feature id is required" }
  if (!existsSync(join(input.root, ".nutausik"))) return { ok: true, closed: [], warnings: [] }

  const send = input.send ?? callTool
  const ctx: MemoryContext = { projectDir: input.root, timeoutMs: 5000 }
  let listed: MemoryResult
  try {
    listed = await send("nutausik_task_list", { feature: featureId, status: "done" }, ctx)
  } catch (error) {
    return { ok: false, closed: [], warnings: [`NUTAUSIK task lookup failed for '${featureId}': ${String(error)}`] }
  }
  if (!listed.ok) {
    return {
      ok: false,
      closed: [],
      warnings: [`NUTAUSIK task lookup failed for '${featureId}' (${listed.error.code}): ${listed.error.message}`],
    }
  }

  const reopened: string[] = []
  const warnings: string[] = []
  for (const slug of parseTaskSlugs(listed.text)) {
    try {
      const updated = await send("nutausik_task_update", { slug, status: "active" }, ctx)
      if (updated.ok) reopened.push(slug)
      else warnings.push(`could not re-open task '${slug}' for '${featureId}': ${updated.error.message}`)
    } catch (error) {
      warnings.push(`could not re-open task '${slug}' for '${featureId}': ${String(error)}`)
    }
  }
  return { ok: true, closed: reopened, warnings }
}

/** A task row as `nutausik_task_show` returns it. */
function parseTaskFeature(text: string): { slug: string; featureId?: string } | undefined {
  try {
    const value = JSON.parse(text) as Record<string, unknown>
    if (!value || typeof value !== "object") return undefined
    const slug = typeof value.slug === "string" ? value.slug.trim() : ""
    if (!slug) return undefined
    const feature = typeof value.feature_id === "string" ? value.feature_id.trim() : undefined
    return feature ? { slug, featureId: feature } : { slug }
  } catch {
    return undefined
  }
}

/**
 * Close the tasks of features that are already finished.
 *
 * The one-time repair for a board that drifted: every `active` task whose
 * feature is `done` (active or archived) is closed, without touching a task
 * whose feature is still being worked. Bounded by the number of active tasks —
 * one list, one show per task — never by the size of the archive.
 */
export async function closeTasksForFinishedFeatures(input: {
  root: string
  doneFeatures: ReadonlySet<string>
  send?: TaskLinkSender
}): Promise<{ ok: boolean; closed: string[]; kept: string[]; warnings: string[]; error?: string }> {
  if (!existsSync(join(input.root, ".nutausik"))) return { ok: true, closed: [], kept: [], warnings: [] }

  const send = input.send ?? callTool
  const ctx: MemoryContext = { projectDir: input.root, timeoutMs: 5000 }
  let listed: MemoryResult
  try {
    listed = await send("nutausik_task_list", { status: "active" }, ctx)
  } catch (error) {
    return { ok: false, closed: [], kept: [], warnings: [], error: `NUTAUSIK task lookup failed: ${String(error)}` }
  }
  if (!listed.ok) {
    return { ok: false, closed: [], kept: [], warnings: [], error: `NUTAUSIK task lookup failed (${listed.error.code}): ${listed.error.message}` }
  }

  const closed: string[] = []
  const kept: string[] = []
  const warnings: string[] = []
  for (const slug of parseTaskSlugs(listed.text)) {
    let shown: MemoryResult
    try {
      shown = await send("nutausik_task_show", { slug }, ctx)
    } catch (error) {
      warnings.push(`could not read task '${slug}': ${String(error)}`)
      continue
    }
    if (!shown.ok) {
      warnings.push(`could not read task '${slug}': ${shown.error.message}`)
      continue
    }
    const task = parseTaskFeature(shown.text)
    if (!task?.featureId || !input.doneFeatures.has(task.featureId)) {
      kept.push(slug)
      continue
    }
    try {
      const done = await send("nutausik_task_done", { slug, ac_verified: true, memory_status: "available" }, ctx)
      if (done.ok) closed.push(slug)
      else warnings.push(`could not close task '${slug}': ${done.error.message}`)
    } catch (error) {
      warnings.push(`could not close task '${slug}': ${String(error)}`)
    }
  }
  return { ok: true, closed, kept, warnings }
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
