/**
 * Telemetry facade — intentionally inert.
 *
 * NoCowboy does not send telemetry anywhere: there is no analytics endpoint and
 * no third-party client (the PostHog client was removed rather than left dead
 * behind a facade — it pointed at a US endpoint, which contradicts the project's
 * own data-sovereignty position, see docs/legal/152FZ-COMPLIANCE.md).
 *
 * Every function is a no-op and `isEnabled()` is false, so callers in the
 * harness can keep their call sites without leaking anything.
 */
import type { DevModeOutcome } from "./events"

export interface TelemetryProperties { [key: string]: unknown }
export type ReviewCommand = string

export type LlmCompletionEvent = {
  taskId: string
  apiProvider: string
  modelId: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cost: number
  completionTime: number
  mode?: string
  feature?: string
  command?: string
  tool?: string
  /** Developer mode only: per-turn tool-call outcome tag. */
  outcome?: DevModeOutcome
  toolCallCount?: number
  successfulToolCallCount?: number
}

export type ToolUsedEvent = {
  tool?: string
  callID?: string
  /** Developer mode only: per-turn tool-call outcome tag. */
  outcome?: DevModeOutcome
}

export namespace Telemetry {
  export async function init() {}
  export function setEnabled() {}
  export function isEnabled(): boolean { return false }
  export async function updateIdentity() {}
  export function track(_event: string, _props?: TelemetryProperties) {}
  export function trackCliStart() {}
  export function trackCliExit(_code?: number) {}
  export function trackSessionStart() {}
  export function trackSessionEnd() {}
  export function trackSessionMessage() {}
  export function trackLlmCompletion(_data: LlmCompletionEvent) {}
  export function trackCommandUsed() {}
  export function trackToolUsed(_data?: ToolUsedEvent) {}
  export function trackAgentUsed() {}
  export function trackPlanFollowup() {}
  export function trackSuggestionAccepted() {}
  export function trackSuggestionShown() {}
  export function trackIndexingStarted(_data: { trigger: string; source: string; mode?: string; provider: string; vectorStore: string; modelId?: string }) {}
  export function trackIndexingCompleted(_data: { trigger: string; source: string; mode: string; provider: string; vectorStore: string; modelId?: string; filesIndexed: number; filesDiscovered: number; totalBlocks: number; batchErrors: number }) {}
  export function trackIndexingFileCount(_data: { source: string; mode: string; provider: string; vectorStore: string; modelId?: string; discovered: number; candidate: number }) {}
  export function trackIndexingBatchRetry(_data: { source: string; mode: string; provider: string; vectorStore: string; modelId?: string; attempt: number; maxRetries: number; batchSize: number; error: string }) {}
  export function trackIndexingError(_data: { source: string; trigger?: string; mode?: string; provider: string; vectorStore: string; modelId?: string; location: string; error: string; retryCount?: number; maxRetries?: number }) {}
  export function trackShareCreated() {}
  export function trackShareDeleted() {}
  export function trackMcpServerConnected() {}
  export function trackMcpServerError() {}
  export function trackRemoteConnectionOpened() {}
  export function trackAuthSuccess() {}
  export function trackAuthLogout() {}
  export function trackError() {}
  export function trackFeedback() {}
  export async function shutdown(_timeout?: number) {}
}
