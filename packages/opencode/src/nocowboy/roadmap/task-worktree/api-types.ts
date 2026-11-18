// The public shapes of the task-worktree module. They live here so the facade
// stays a thin entry point: callers import behaviour from the modules below and
// the types never travel through an implementation file.

import type { SandboxConfig } from "@/nocowboy/sandbox/policy"
import type { SandboxRecord } from "@/nocowboy/sandbox/store"
import type { LinkedTaskSummary, TaskLinkSender } from "../task-link"
import type { TaskWorktreeInfo } from "../task-worktree-paths"
import type { WorktreeRunOptions } from "../worktree-runner"
import type { FinishInput, FinishResult } from "../task-worktree-finish-types"

export interface WorktreeStep {
  cwd: "root" | "worktree"
  args: string[]
  description: string
}

export interface StartInput {
  root: string
  id: string
  base?: string
  /** Test seam; production uses the NUTAUSIK MCP client. */
  taskLink?: TaskLinkSender
  /** The resolved `sandbox` configuration block. */
  sandbox?: SandboxConfig
  /** Test seam: docker availability. Production probes `docker info` lazily. */
  dockerAvailable?: boolean
  /** Test seam: the environment the worker would inherit (defaults to process.env). */
  env?: Record<string, string | undefined>
}

export type StartResult =
  | {
      ok: true
      info: TaskWorktreeInfo
      created: boolean
      logPath: string
      /** The one NUTAUSIK task linked to this roadmap item, when linked. */
      task?: LinkedTaskSummary
      /** The sandbox profile applied for this worktree. */
      sandbox?: SandboxRecord
      warnings?: string[]
    }
  | { ok: false; error: string; logPath?: string; cancelled?: boolean; timedOut?: boolean }

export type { FinishInput, FinishResult }

export type AbortResult =
  | { ok: true; info: TaskWorktreeInfo; warnings: string[]; logPath: string; cancelled?: boolean }
  | { ok: false; error: string; logPath?: string; cancelled?: boolean; timedOut?: boolean }

export interface ReviewResult {
  ok: boolean
  changed: boolean
  warnings: string[]
  error?: string
  logPath?: string
}

export interface ApproveResult {
  ok: boolean
  changed: boolean
  error?: string
  logPath?: string
}

export type StartRunOptions = StartInput & WorktreeRunOptions
