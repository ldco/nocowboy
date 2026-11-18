// The two halves of a full sweep: the code audit and the merged-row directives.

import { batchEvidenceGate, type RoadmapFeature } from "@/nocowboy/roadmap/archive"
import { emptyTokens } from "@/nocowboy/phase-cost"
import { recordPhase } from "@/nocowboy/phase-cost-store"
import { resolveFullAuditCommand, tail } from "./paths"
import type { Prepared } from "./prepare"
import type { InReviewFailure } from "./types"
import { verifyFeatureDirectives } from "./verify-feature"
import { runVerifier } from "./verifier-run"

export type VerifierRun = Awaited<ReturnType<typeof runVerifier>>
export type CodeAudit = { command: string; ok: boolean; exitCode: number; output: string; timedOut?: boolean }

/**
 * Run the full code audit before the roadmap verifier.
 *
 * Exit 1 means a new confirmed finding, exit 2 an incomplete audit; neither may
 * promote a merged item.
 */
export async function codeHalf(prepared: Prepared): Promise<CodeAudit | undefined> {
  const { input, timeoutMs } = prepared
  const fullCommand = input.codeAudit === false ? undefined : resolveFullAuditCommand(input.root)
  if (!fullCommand) return undefined
  input.onProgress?.(`▶ ${fullCommand}\n`)
  const code = await runVerifier({
    root: input.root,
    command: fullCommand,
    timeoutMs,
    signal: input.signal,
    onOutput: input.onProgress,
  })
  recordPhase({ phase: "audit", tokens: emptyTokens(), calls: 1, wallMs: code.durationMs })
  return {
    command: fullCommand,
    ok: code.ok,
    exitCode: code.code,
    output: code.output,
    ...(code.timedOut ? { timedOut: true } : {}),
  }
}

/** Fold the code audit's failure into the verifier result. */
export function foldCodeAudit(result: VerifierRun, codeAudit: CodeAudit | undefined): VerifierRun {
  if (!codeAudit || codeAudit.ok) return result
  return {
    ...result,
    ok: false,
    code: codeAudit.exitCode,
    timedOut: result.timedOut || codeAudit.timedOut === true,
    output: [
      result.output,
      "",
      "--- audit project-audit (code) ---",
      `command: ${codeAudit.command}`,
      `exit: ${codeAudit.exitCode} (0 clean, 1 new confirmed finding, 2 incomplete)`,
      tail(codeAudit.output, 40),
    ].join("\n"),
  }
}

/** Why the audit failed, naming the item whenever the report lets it. */
export function reasonOf(input: {
  result: VerifierRun
  failedIds: string[]
  directiveFailures: InReviewFailure[]
  codeAudit: CodeAudit | undefined
}): string {
  const { result, failedIds, directiveFailures, codeAudit } = input
  // The reason must NAME the failing feature: the tail of the output is the
  // trailing ✅ passes, which told nobody which directive broke. A `FAIL <id>`
  // line from the verifier contract is the most precise blame; a synthesized
  // directive failure is next. stderr is never the reason — `bash -lc` prints
  // shell-init noise there.
  const reasonStdout = result.stdout.trim().length > 0 ? result.stdout : result.output
  const codeAuditFailure =
    codeAudit && !codeAudit.ok
      ? [
          `the full code audit failed: ${codeAudit.command} (exit ${codeAudit.exitCode})`,
          tail(codeAudit.output, 40),
        ].join("\n")
      : undefined
  if (failedIds.length > 0) {
    return [
      `FAIL ${failedIds.join(", ")}\n${tail(reasonStdout, 20)}`,
      ...(codeAuditFailure ? ["", codeAuditFailure] : []),
    ].join("\n")
  }
  if (directiveFailures.length > 0) {
    return [...directiveFailures.map((item) => item.text), ...(codeAuditFailure ? ["", codeAuditFailure] : [])].join(
      "\n",
    )
  }
  return [tail(reasonStdout, 40), ...(codeAuditFailure ? ["", codeAuditFailure] : [])].join("\n")
}

/**
 * Run the verify directives of the merged rows in the trunk.
 *
 * The project verifier may only inspect `done` features (PM4's
 * scripts/verify-roadmap.ts does exactly that), so a PASS from it does not
 * prove merged work is complete: run those directives here, in the merged
 * trunk, before any promotion.
 */
export async function reviewedHalf(prepared: Prepared, reviewed: any[], result: VerifierRun) {
  const { input, timeoutMs } = prepared
  // The batch-review ledger is read once, not per feature. A project that
  // never ran the gate has no file and is not blocked by it; once the ledger
  // exists, every merged item must carry its own proven verdict.
  // Promotion evidence is the row's own `review.batch` — durable, committed
  // with the roadmap — not the gitignored ledger a trunk clean can wipe. A
  // merge without a gate records an explicit `waived` entry instead of leaving
  // a hole, and legacy rows get one through `roadmap waive-batch` after the
  // merge is proven in the trunk.
  const batchReviewEvidence = batchEvidenceGate(reviewed as RoadmapFeature[])
  if (!batchReviewEvidence.ok) {
    prepared.warnings.push(
      `merged item(s) have no recorded batch-review verdict: ${batchReviewEvidence.unproven.join(", ")}; ` +
        `they cannot be promoted to done. ${batchReviewEvidence.reason}`,
    )
  }
  const verified = await verifyFeatureDirectives({
    root: input.root,
    features: reviewed,
    timeoutMs,
    signal: input.signal,
    onProgress: input.onProgress,
  })
  let folded = result
  // A cancelled audit must never promote (it did not finish) and must never
  // blame an item (the cancellation is not a code failure).
  if (result.ok && (verified.failures.length > 0 || verified.cancelled)) {
    folded = {
      ...result,
      ok: false,
      code: 1,
      timedOut: verified.timedOut,
      output:
        verified.failures.length > 0
          ? [result.output, "", ...verified.failures.map((item) => item.text)].join("\n")
          : result.output,
    }
  }
  return { verified, folded, held: batchReviewEvidence.unproven }
}
