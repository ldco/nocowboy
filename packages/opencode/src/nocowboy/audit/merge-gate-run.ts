/**
 * Merge-gate execution helpers: fast clean paths and the single workflow call.
 *
 * Kept out of `merge-gate.ts` so the gate itself stays a small classifier of
 * the workflow result.
 */

import { join } from "node:path"
import { isAuditScopePath } from "./capability"
import { runAuditWorkflow, type AuditWorkflowResult } from "./workflow"
import { AUDIT_WORKFLOW_CACHE_PATH } from "./workflow-cache"

type GateMode = "diff" | "full"

interface GateWorkflowOptions {
  language?: string
  baselinePath?: string
  cachePath?: string | null
  runWorkflow?: typeof runAuditWorkflow
}

interface GateWorkflowInput {
  options: GateWorkflowOptions
  mode: GateMode
  root: string
  changed: readonly string[]
}

function workflowRequest(input: GateWorkflowInput): Parameters<typeof runAuditWorkflow>[0] {
  const { options, mode, root, changed } = input
  return {
    root,
    mode,
    ...(mode === "diff" ? { changed } : {}),
    ...(options.language ? { language: options.language } : {}),
    // A merge blocks on errors; a warning is reported (belowThreshold) and
    // never forces a baseline acceptance of a real defect.
    blockingSeverity: "error",
    ...(options.baselinePath ? { baselinePath: options.baselinePath } : {}),
    cachePath: options.cachePath === undefined ? join(root, AUDIT_WORKFLOW_CACHE_PATH) : options.cachePath,
    // The gate is a read-only judgement: it must not record seen state or
    // accept anything into a baseline.
    seenPath: null,
    ...(mode === "diff" ? { failOnUncoveredChanged: true } : {}),
  }
}

/** Run the workflow seam once with the gate's read-only options. */
export async function runGateWorkflow(input: GateWorkflowInput): Promise<AuditWorkflowResult> {
  const runWorkflow = input.options.runWorkflow ?? runAuditWorkflow
  return runWorkflow(workflowRequest(input))
}

/**
 * Fast paths that avoid the workflow entirely: the scan (language detection,
 * graph build, clean-corpus precision) costs tens of seconds, and pre-commit
 * runs on every commit.
 *   1. nothing changed since the merge base;
 *   2. changed files exist but none is in audit scope (docs, data, config) —
 *      the common docs-only commit, where the index is never empty.
 */
export function cleanFastPath(input: {
  mode: GateMode
  changed: readonly string[]
}): { changed: readonly string[]; reason: string } | undefined {
  if (input.mode === "diff" && input.changed.length === 0) {
    return { changed: [], reason: "nothing changed since the merge base" }
  }
  if (input.mode === "diff" && !input.changed.some((path) => isAuditScopePath(path))) {
    return {
      changed: input.changed,
      reason: `no changed file is in audit scope — ${input.changed.length} file(s) changed, none auditable`,
    }
  }
  return undefined
}
