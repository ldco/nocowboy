/**
 * Project wiring for `batch-review`.
 *
 * The library (`index.ts`, `production.ts`) takes the model agent as a seam so
 * it can be tested without a provider. This module is the one place that builds
 * that seam from the project's own configuration, so the merge queue and the
 * reviewer tool cannot disagree about which model answers.
 *
 * The agent is built lazily: a single-item batch, a batch with no interaction
 * surface and a cached verdict never construct a transport and never spend a
 * token. Configuration is read eagerly because an invalid `audit.semantic`
 * section must be reported as `unchecked` (a refusal), never mistaken for a
 * clean batch.
 */

import { readReleaseVersion } from "../release-report"
import type { SemanticSettings } from "../semantic/live"
import { loadSemanticSettings } from "../semantic/settings"
import { openBatchReviewCache } from "./cache"
import { createLiveBatchReviewAgent } from "./live"
import { createBatchReviewGate, type BatchReviewGate } from "./production"

export interface ProjectBatchReviewOptions {
  root: string
  /** Release tag for the backlog inbox; defaults to the roadmap version. */
  version?: string
  /** Injected settings (tests); production reads `audit.semantic`. */
  settings?: SemanticSettings
}

/** Release tag for routing non-blocking findings to `docs/backlog/<release>/`. */
function projectVersion(root: string): string | undefined {
  try {
    const version = readReleaseVersion(root).trim()
    return version || undefined
  } catch {
    return undefined
  }
}

/**
 * Build the production `batch-review` gate for a project.
 *
 * Nothing model-related happens here: the transport is created on the first
 * batch that actually needs an answer. A configuration error is captured and
 * re-thrown from the agent factory, so `runBatchReview` returns `unchecked`
 * with the exact reason and the merge is refused.
 */
export async function createProjectBatchReviewGate(
  options: ProjectBatchReviewOptions,
): Promise<BatchReviewGate> {
  let settings = options.settings
  let configError: string | undefined
  if (!settings) {
    try {
      settings = await loadSemanticSettings(options.root)
    } catch (error) {
      configError = error instanceof Error ? error.message : String(error)
    }
  }
  // The cache is attributed to the configured identity, not to a guess at the
  // provider's default: an explicit model, otherwise the agent whose model backs
  // the call. This is the same identity the semantic audit cache uses, so two
  // agents cannot replay each other's batch verdict.
  const model = settings?.model?.trim() || `agent:${settings?.agent?.trim() || "reviewer"}`
  const version = options.version?.trim() || projectVersion(options.root)
  return createBatchReviewGate({
    root: options.root,
    agent: () => {
      if (configError) throw new Error(`audit.semantic is invalid: ${configError}`)
      return createLiveBatchReviewAgent({
        directory: options.root,
        ...(settings ? { settings } : {}),
      }).agent
    },
    cache: openBatchReviewCache(options.root, model),
    model,
    ...(version ? { version } : {}),
  })
}
