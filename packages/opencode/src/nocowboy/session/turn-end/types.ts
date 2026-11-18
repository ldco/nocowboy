import type { Effect } from "effect"
import type { SessionID } from "@/session/schema"
import type { MessageV2 } from "@/session/message-v2"
import type { Provider } from "@/provider/provider"
import type { Agent } from "@/agent/agent"
import type { Session } from "@/session/session"
import type { Bus } from "@/bus"
import type { Config } from "@/config/config"
import type { Goal } from "@/nocowboy/session/goal"
import type { ProgressSnapshot } from "@/nocowboy/session/goal-liveness"
import type { MetricsSink } from "@/nocowboy/roadmap/metrics"

/** Mutable state the turn-end stage carries across turns of one run. */
export interface TurnEndState {
  /** Autopilot continuations already injected in this run. */
  autoContinues: number
  /** Last measured repository progress of a judged goal. */
  progress?: ProgressSnapshot
  progressCount: number
  recentFinals: string[]
  /** Stall key per session: the last actionable set and how long it held. */
  autoStages: Map<string, { key: string; count: number }>
}

export interface TurnEndDeps {
  sessionID: SessionID
  /** The assistant message this boundary belongs to. */
  message: MessageV2.Assistant
  model: Provider.Model
  provider: Provider.Interface
  agent: Agent.Info
  lastUser: MessageV2.User
  overrideAgent?: { variant?: string }
  directory: string
  worktree: string
  bus: Bus.Interface
  sessions: Session.Interface
  config: Config.Interface
  /** Lease released by every stopping path, so a stop frees the slot at once. */
  releaseRunLease: Effect.Effect<void>
  leaseRoot: string
  /** Durable per-item metrics sink for the goal, when the run records them. */
  metricsFor(goal: Goal | undefined): MetricsSink | undefined
  warn(message: string, fields: Record<string, unknown>): Effect.Effect<void>
}

/** What the turn cost: a tool-call step is mid-turn, `finished` is a real stop. */
export interface TurnEndTrigger {
  result: "continue" | "stop" | "compact"
  finished: boolean
  stopHookContinued: boolean
}

export type TurnEndOutcome =
  | { action: "continue" }
  | { action: "break"; reason: "roadmap-blocked" | "stopped" }
