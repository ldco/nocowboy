// Tool: complete_task
// Programmatic gate: LSP diagnostics before closing a task, then the NUTAUSIK
// certification contract.
//
// Replaces a direct nutausik_task_done call (blocked-tools refuses that one).
// Two independent checks:
//   1. LSP diagnostics: no type errors, or the completion is rejected.
//   2. Certification (ADR-004 addendum): when the memory endpoint is unavailable,
//      no certification gate ran. A gate that did not run is not a gate that
//      passed, so done is refused unless the caller overrides it explicitly
//      with ac_verified: true AND supplies recorded evidence.

import * as Tool from "./tool"
import { LSP } from "@/lsp/lsp"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { InstanceState } from "@/effect/instance-state"
import { Certification } from "@/nocowboy/certification"
import { MemoryAdapter } from "@/nocowboy/memory-adapter"
import { callTool, fetchAcEvidence, memoryStatus } from "@/nocowboy/nutausik-client"
import { Effect, Schema } from "effect"

export const Parameters = Schema.Struct({
  slug: Schema.String.annotate({
    description: "Task slug (from nutausik_task_list or the task you are working on)",
  }),
  ac_verified: Schema.Boolean.annotate({
    description: "Acceptance criteria have been verified? MUST be true to complete.",
  }),
  evidence: Schema.optional(Schema.String).annotate({
    description:
      "Evidence backing an explicit manual certification (the command and its output). Required when the memory endpoint is unavailable and the gate is overridden with ac_verified: true; it is recorded with the completion.",
  }),
})

const DESCRIPTION = [
  "Complete a NUTAUSIK task with verification.",
  "",
  "This tool REPLACES direct nutausik_task_done calls.",
  "Before completing the task, it runs LSP diagnostics on changed files and",
  "only forwards to nutausik_task_done when there are no type errors.",
  "If there are any type errors or compilation errors, task completion is REJECTED.",
  "",
  "Certification contract: when the NUTAUSIK memory endpoint is unavailable, no",
  "certification gate ran, so the task is NOT completed unless you pass",
  "ac_verified: true together with the evidence that backs it. The outcome is",
  "then reported as manual/unchecked, never as a passed gate.",
  "",
  "Returns:",
  "  completed successfully, if verification passes",
  "  completed as manual/degraded, if the certification gate could not run",
  "  rejected, if verification fails or certification is blocked",
].join("\n")

function reject(title: string, lines: string[], metadata: Record<string, unknown>): Tool.ExecuteResult {
  return { title, metadata: { rejected: true, ...metadata }, output: lines.join("\n") }
}

export const CompleteTaskTool = Tool.define(
  "complete_task",
  Effect.gen(function* () {
    const lsp = yield* LSP.Service

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (
        params: Schema.Schema.Type<typeof Parameters>,
        ctx: Tool.Context,
      ): Effect.Effect<Tool.ExecuteResult> =>
        Effect.gen(function* () {
          // Step 1: LSP diagnostics across ALL files.
          const diagnostics = yield* lsp.diagnostics()
          const errors: Array<{ file: string; line: number; col: number; message: string }> = []
          for (const [file, issues] of Object.entries(diagnostics)) {
            for (const issue of issues) {
              if (issue.severity === 1) {
                errors.push({
                  file: AppFileSystem.normalizePath(file),
                  line: (issue.range?.start?.line ?? 0) + 1,
                  col: (issue.range?.start?.character ?? 0) + 1,
                  message: issue.message,
                })
              }
            }
          }

          if (errors.length > 0) {
            const sample = errors.slice(0, 20)
            const lines = sample.map((e) => "  ERROR [" + e.line + ":" + e.col + "] " + e.file + ": " + e.message)
            if (errors.length > 20) lines.push("  ... and " + (errors.length - 20) + " more errors")
            return reject(
              "Task completion rejected",
              [
                "Cannot complete task " + params.slug + " — verification failed",
                "Found " + errors.length + " LSP error(s). Fix them first, then retry complete_task.",
                "",
                ...lines,
                "",
                "Run check to see full diagnostics.",
              ],
              { errors: errors.length },
            )
          }

          // Step 2: the certification contract. The status is what was observed,
          // not an assumption: unavailable means no certification gate ran.
          const instance = yield* InstanceState.context
          const projectDir = instance.directory
          // Observe the endpoint at certification time: a stale status must not
          // block a recovered server, and a dead one must not pass as gated.
          const status = yield* Effect.promise(async () => {
            await MemoryAdapter.probe(1500)
            return memoryStatus()
          })

          let recorded = ""
          if (status === "unavailable" && params.ac_verified) {
            recorded = yield* Effect.promise(() => fetchAcEvidence(params.slug, projectDir))
          }
          const supplied = params.evidence?.trim() ?? ""
          const evidence = supplied.length > 0 || recorded.length > 0
          const decision = Certification.decide({
            memoryStatus: status,
            acVerified: params.ac_verified,
            evidence,
          })

          if (!decision.allowed) {
            return reject(
              "Certification blocked",
              [decision.reason ?? Certification.refusal({ memoryStatus: status, acVerified: params.ac_verified, evidence })],
              { certification_state: decision.state, memory_status: status },
            )
          }

          // Step 3: a manual completion records its evidence on the server when it
          // is reachable, so the override can be audited later.
          if (decision.state === "manual" && supplied.length > 0) {
            yield* Effect.promise(() =>
              callTool("nutausik_ac_evidence_log", { slug: params.slug, evidence: supplied }, { projectDir, sessionID: ctx.sessionID }),
            )
          }

          // Step 4: forward to the server. A failed forward must never read as a
          // completed task.
          const forwarded = yield* Effect.promise(() =>
            callTool(
              "nutausik_task_done",
              { slug: params.slug, ac_verified: params.ac_verified, memory_status: status },
              { projectDir, sessionID: ctx.sessionID },
            ),
          )
          if (!forwarded.ok) {
            return {
              title: "Task completion not recorded",
              metadata: {
                ok: false,
                slug: params.slug,
                certification_state: decision.state,
                memory_status: status,
                error: forwarded.error.code,
              },
              output: [
                "Task " + params.slug + " was NOT completed: NUTAUSIK did not record it.",
                "  reason: " + forwarded.error.code + ": " + forwarded.error.message,
                "  certification state before the call: " + decision.state,
                "Retry once the memory endpoint is reachable; do not report the task as done.",
              ].join("\n"),
            }
          }

          const headline =
            decision.state === "manual"
              ? "Task " + params.slug + " completed MANUALLY (unchecked): the memory endpoint was unavailable, so no certification gate ran."
              : decision.state === "degraded"
                ? "Task " + params.slug + " completed with DEGRADED memory: a memory/gate call failed, report the outcome as degraded, not as a clean pass."
                : "Task " + params.slug + " completed successfully."
          const verification =
            decision.state === "gates"
              ? "Verification passed: no LSP errors found."
              : "LSP verification passed; certification gates did not run."

          return {
            title: decision.state === "gates" ? "Task completed" : "Task completed (" + decision.state + ")",
            metadata: {
              slug: params.slug,
              ac_verified: params.ac_verified,
              certification_state: decision.state,
              memory_status: status,
              evidence_recorded: evidence,
            },
            output: [headline, "NUTAUSIK result: " + forwarded.text, "", verification].join("\n"),
          }
        }).pipe(Effect.orDie),
    }
  }),
)

