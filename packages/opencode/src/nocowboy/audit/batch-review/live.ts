/**
 * Production `batch-review` agent.
 *
 * The reviewer must be a *different* model from the worker/reviewer that
 * approved the items — otherwise the batch pass repeats the same blind spot.
 * The model comes from `audit.semantic.model` (or the agent's configured
 * model), exactly like the semantic pass, and every call is priced from the
 * provider usage so the per-batch budget is real.
 *
 * Nothing here touches the network at import time: the transport is created
 * lazily and only the read-only completion path is used (no tools).
 */

import { EMPTY_GRAPH_SNAPSHOT } from "../../knowledge-graph/provider"
import { NoCowboyModelAuthority } from "@/nocowboy/config/model-authority"
import { buildSemanticSlice } from "../semantic/slice"
import {
  createLiveSemanticAgent,
  createLiveSemanticTransport,
  resolveCompletionModel,
  type SemanticSettings,
} from "../semantic/live"
import type { BatchReviewAgent } from "./index"

export interface LiveBatchReviewOptions {
  /** Project directory the completion runs inside. */
  directory: string
  /** `audit.semantic` settings; `model` selects the reviewer model. */
  settings?: SemanticSettings
}

/**
 * Build the production agent plus the model identity the cache is keyed by.
 * The slice is structure-only (no files): batch-review sends its own prompt and
 * never asks the semantic runner to build one.
 */
export function createLiveBatchReviewAgent(options: LiveBatchReviewOptions): { agent: BatchReviewAgent; model: string } {
  const transport = createLiveSemanticTransport({
    directory: options.directory,
    ...(options.settings ? { settings: options.settings } : {}),
  })
  const inner = createLiveSemanticAgent({ ...(options.settings ? { settings: options.settings } : {}), transport })
  const model = NoCowboyModelAuthority.format(resolveCompletionModel(options.settings?.model, undefined))
  const slice = buildSemanticSlice({
    subsystem: "batch-review",
    language: "batch",
    files: [],
    graph: EMPTY_GRAPH_SNAPSHOT,
  })
  const usage = inner.usage
  const agent: BatchReviewAgent = {
    analyze: (request) =>
      inner.analyze({
        subsystem: request.label,
        language: "batch",
        prompt: request.prompt,
        slice,
      }),
    ...(usage ? { usage: () => usage() } : {}),
  }
  return { agent, model }
}
