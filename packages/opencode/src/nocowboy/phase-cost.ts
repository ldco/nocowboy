/**
 * Phase-cost measurement — the harness half of "where does a run spend its
 * tokens and time".
 *
 * A `/roadmap` autopilot run is composed of four kinds of work, each with its
 * own cost profile:
 *
 *   - `conductor` — turns of the auto-dispatcher that dispatch, gate and merge;
 *   - `worker` — the implementation subagent (its own session);
 *   - `reviewer` — the independent verification subagent (its own session);
 *   - `audit` — the whole-roadmap verifier (wall-clock, not tokens).
 *
 * This module is the pure core: types, the token summation over a session's
 * messages, and the per-run collector. It has no I/O and no Effect, so it can be
 * unit-tested deterministically. The wiring (task tool, storage) calls into it.
 *
 * Tokens live on each assistant message's `step-finish` part
 * (`session/message-v2.ts` `StepFinishPart.tokens`), split into input, output,
 * `reasoning` and cache read/write. `reasoning` is the direct measure of the
 * "the model reflects too much" complaint, so it is a first-class field.
 */

import type { MessageV2 } from "@/session/message-v2"

export type Phase = "conductor" | "worker" | "reviewer" | "audit"

export interface PhaseTokens {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
}

export interface PhaseMetrics {
  tokens: PhaseTokens
  /** Number of runs (a subagent spawn, or an audit invocation). */
  calls: number
  /** Wall-clock time in milliseconds documented at the call site. */
  wallMs: number
}

export const PHASES: readonly Phase[] = ["conductor", "worker", "reviewer", "audit"]

export function emptyTokens(): PhaseTokens {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
}

/**
 * Sum the `step-finish` tokens of every assistant message. A subagent's session
 * has many assistant messages (one per model turn); this collapses them into
 * the phase's total. Non-assistant messages and parts without tokens contribute
 * nothing.
 */
export function sumStepTokens(messages: Iterable<MessageV2.WithParts>): PhaseTokens {
  const acc = emptyTokens()
  for (const msg of messages) {
    if (msg.info.role !== "assistant") continue
    for (const part of msg.parts) {
      if (part.type !== "step-finish") continue
      acc.input += part.tokens.input
      acc.output += part.tokens.output
      acc.reasoning += part.tokens.reasoning
      acc.cacheRead += part.tokens.cache.read
      acc.cacheWrite += part.tokens.cache.write
    }
  }
  return acc
}

export function addTokens(target: PhaseTokens, delta: PhaseTokens): PhaseTokens {
  return {
    input: target.input + delta.input,
    output: target.output + delta.output,
    reasoning: target.reasoning + delta.reasoning,
    cacheRead: target.cacheRead + delta.cacheRead,
    cacheWrite: target.cacheWrite + delta.cacheWrite,
  }
}

function emptyMetrics(): PhaseMetrics {
  return { tokens: emptyTokens(), calls: 0, wallMs: 0 }
}

/**
 * Per-run accumulator. One instance per roadmap goal run; the task tool writes
 * each completed subagent into it, and the storage layer flushes a snapshot.
 */
export class PhaseCostCollector {
  private phases = new Map<Phase, PhaseMetrics>()
  private perItem = new Map<string, PhaseMetrics>()

  record(input: {
    phase: Phase
    tokens: PhaseTokens
    calls?: number
    wallMs?: number
    /** Roadmap item id the work belongs to, for the per-item breakdown. */
    item?: string
  }): void {
    const calls = input.calls ?? 1
    const wallMs = input.wallMs ?? 0
    const current = this.phases.get(input.phase) ?? emptyMetrics()
    this.phases.set(input.phase, {
      tokens: addTokens(current.tokens, input.tokens),
      calls: current.calls + calls,
      wallMs: current.wallMs + wallMs,
    })
    if (input.item) {
      const item = this.perItem.get(input.item) ?? emptyMetrics()
      this.perItem.set(input.item, {
        tokens: addTokens(item.tokens, input.tokens),
        calls: item.calls + calls,
        wallMs: item.wallMs + wallMs,
      })
    }
  }

  snapshot(): { phases: Record<Phase, PhaseMetrics>; items: { id: string; metrics: PhaseMetrics }[] } {
    const phases = {
      conductor: emptyMetrics(),
      worker: emptyMetrics(),
      reviewer: emptyMetrics(),
      audit: emptyMetrics(),
    }
    for (const [phase, metrics] of this.phases) phases[phase] = metrics
    const items = [...this.perItem.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, metrics]) => ({ id, metrics }))
    return { phases, items }
  }

  reset(): void {
    this.phases.clear()
    this.perItem.clear()
  }
}