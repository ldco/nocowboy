//
// nocowboy_change — idle compaction: bring Claude Code's "compact a long,
// idle conversation" trigger to NoCowboy.
//
// A conversation that sits idle long enough for the provider's prompt cache to
// expire is exactly when the next message is most expensive: the whole history
// has to be re-sent. Compacting while it is idle turns that re-send into a
// summary + retained tail, so the next message is cheap.
//
// This module is deliberately pure. It resolves the token window at which the
// trigger fires (separately for a main session and a subagent, clamped so a
// subagent can only narrow it), decides whether a tick should compact, and
// reports whether the prompt cache has expired. All clock access is injected
// (`now`), which is what makes the tests deterministic — no 200K prompts and
// no ten-minute sleeps.
//
import type { Config } from "@/config/config"
import type { Provider } from "@/provider/provider"
import type { MessageV2 } from "@/session/message-v2"
import { usable } from "@/session/overflow"
import { NoCowboySessionOverflow } from "./overflow"

/** Default idle window: five minutes, matching a typical provider prompt-cache TTL. */
export const DEFAULT_IDLE_COMPACTION_MS = 300_000
/** Default assumed prompt-cache lifetime. */
export const DEFAULT_PROMPT_CACHE_TTL_MS = 300_000

export type SkipReason =
  | "disabled"
  | "unknown-context"
  | "not-idle"
  | "already-compacted"
  | "below-threshold"
  | "no-model"
  | "in-flight"
  | "failed"

export type Result =
  | { compacted: true; reason: "compact"; cacheExpired: boolean }
  | { compacted: false; reason: SkipReason }

export type Decision =
  | { compact: true; reason: "compact" }
  | { compact: false; reason: SkipReason }

export interface Settings {
  enabled: boolean
  idleMs: number
  cacheTtlMs: number
}

/** Resolved idle settings. `compaction.auto === false` disables idle compaction too. */
export function settings(input: { cfg: Config.Info }): Settings {
  const idle = input.cfg.compaction?.idle
  return {
    enabled: input.cfg.compaction?.auto !== false && idle?.enabled !== false,
    idleMs: idle?.idle_ms ?? DEFAULT_IDLE_COMPACTION_MS,
    cacheTtlMs: idle?.cache_ttl_ms ?? DEFAULT_PROMPT_CACHE_TTL_MS,
  }
}

/**
 * Token window at which the idle trigger fires.
 *
 * Returns `undefined` when the model window is unknown (`limit.context === 0`).
 * That guard is load-bearing: a threshold computed from an unknown window would
 * be zero, so every tick would compact and the session would loop forever.
 *
 * A subagent is clamped to its parent's window (`parentWindow`), so a subagent
 * can only narrow the window it inherits — never widen it.
 */
export function window(input: {
  cfg: Config.Info
  model: Provider.Model
  subagent: boolean
  parentWindow?: number
  outputTokenMax?: number
}): number | undefined {
  const context = input.model.limit.input || input.model.limit.context
  if (context <= 0) return undefined

  const idle = input.cfg.compaction?.idle
  const percent = input.subagent
    ? (idle?.subagent_threshold_percent ?? idle?.threshold_percent)
    : idle?.threshold_percent
  const usableTokens = usable({
    cfg: input.cfg,
    model: input.model,
    outputTokenMax: input.outputTokenMax,
  })

  const cap =
    percent === undefined || percent === null
      ? NoCowboySessionOverflow.limit({ cfg: input.cfg, model: input.model, usable: usableTokens })
      : Math.min(usableTokens, Math.floor(context * (percent / 100)))

  const narrowed =
    input.subagent && input.parentWindow !== undefined ? Math.min(cap, input.parentWindow) : cap
  return narrowed > 0 ? narrowed : undefined
}

/** Does the compiled conversation history already carry a summary at its tail? */
export function alreadyCompacted(messages: MessageV2.WithParts[]): boolean {
  const last = messages.at(-1)
  if (!last) return false
  // A summary assistant is the settled result of a compaction.
  if (last.info.role === "assistant" && last.info.summary === true) return true
  // A compaction marker with no assistant after it means a compaction was
  // started but never finished (or is still running). Starting another one
  // would duplicate the in-flight work.
  if (last.info.role === "user" && last.parts.some((part) => part.type === "compaction")) return true
  return false
}

/** Token count of the most recent finished assistant message, if any. */
export function latestTokens(messages: MessageV2.WithParts[]): number | undefined {
  const last = messages.findLast((msg) => {
    if (msg.info.role !== "assistant") return false
    if (!msg.info.finish || msg.info.error) return false
    return true
  })
  if (!last || last.info.role !== "assistant") return undefined
  return NoCowboySessionOverflow.count(last.info.tokens)
}

/**
 * Decide whether an idle tick should compact. Pure: the caller supplies `now`,
 * the activity timestamp and the resolved window.
 */
export function decide(input: {
  enabled: boolean
  window?: number
  alreadyCompacted: boolean
  lastActivityAt?: number
  now: number
  idleMs: number
  tokens?: number
}): Decision {
  if (!input.enabled) return { compact: false, reason: "disabled" }
  // Explicit guard for models with an unknown context limit. Without it
  // `window` is undefined and a naive `tokens >= window` would either always
  // fire or crash; both turn idle compaction into a loop.
  if (input.window === undefined || input.window <= 0) return { compact: false, reason: "unknown-context" }
  if (input.alreadyCompacted) return { compact: false, reason: "already-compacted" }
  if (input.lastActivityAt === undefined) return { compact: false, reason: "not-idle" }
  if (input.now - input.lastActivityAt < input.idleMs) return { compact: false, reason: "not-idle" }
  if ((input.tokens ?? 0) < input.window) return { compact: false, reason: "below-threshold" }
  return { compact: true, reason: "compact" }
}

/**
 * Whether the provider's prompt cache has plausibly expired by `now`.
 *
 * Idle compaction is useful precisely in this state: the next message can no
 * longer reuse the cached prefix, so sending summary + tail instead of the
 * full history saves a full re-send. The default idle window equals the default
 * cache TTL, so a tick that fires has normally reached this point already.
 */
export function promptCacheExpired(input: {
  lastActivityAt?: number
  now: number
  cacheTtlMs: number
}): boolean {
  if (input.lastActivityAt === undefined) return false
  if (input.cacheTtlMs <= 0) return true
  return input.now - input.lastActivityAt >= input.cacheTtlMs
}

export * as IdleCompaction from "./idle-compaction"
