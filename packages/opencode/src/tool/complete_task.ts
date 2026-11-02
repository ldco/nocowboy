// Tool: complete_task
// Programmatic gate: перед закрытием задачи запускает LSP diagnostics.
// Если есть ошибки — ОТКЛОНЯЕТ task_done.
// Агент НЕ МОЖЕТ закрыть задачу с type errors.
//
// Заменяет прямой вызов nutausik_task_done. Агент должен использовать
// complete_task вместо nutausik_task_done.

import * as Tool from "./tool"
import { LSP } from "@/lsp/lsp"
import { AppFileSystem } from "@nocowboy/core/filesystem"
import { Effect, Schema } from "effect"

const NUTAUSIK_DEFAULT = "http://127.0.0.1:9210/mcp"

export const Parameters = Schema.Struct({
  slug: Schema.String.annotate({
    description: "Task slug (from nutausik_task_list or the task you're working on)",
  }),
  ac_verified: Schema.Boolean.annotate({
    description: "Acceptance criteria have been verified? MUST be true to complete.",
  }),
})

export const CompleteTaskTool = Tool.define(
  "complete_task",
  Effect.gen(function* () {
    const lsp = yield* LSP.Service

    return {
      description: [
        "Complete a NUTAUSIK task with verification.",
        "",
        "This tool REPLACES direct nutausik_task_done calls.",
        "Before completing the task, it runs LSP diagnostics on changed files and",
        "only forwards to nutausik_task_done when there are no type errors.",
        "If there are any type errors or compilation errors — task completion is REJECTED.",
        "",
        "⚠️ You MUST use this tool instead of calling nutausik_task_done directly.",
        "Calling nutausik_task_done directly bypasses verification and BREAKS THE PROJECT.",
        "",
        "Returns:",
        "  ✅ Task '<slug>' completed successfully — if verification passes",
        "  ❌ Cannot complete task '<slug>' — verification failed — if there are errors",
      ].join("\n"),
      parameters: Parameters,
      execute: (
        params: Schema.Schema.Type<typeof Parameters>,
        _ctx: Tool.Context,
      ): Effect.Effect<Tool.ExecuteResult> =>
        Effect.gen(function* () {
          // Step 1: Run LSP diagnostics
          const diagnostics = yield* lsp.diagnostics()

          // Collect errors across ALL files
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

          // Step 2: If errors → REJECT
          if (errors.length > 0) {
            const sample = errors.slice(0, 20)
            const lines = sample.map(
              (e) => `  ERROR [${e.line}:${e.col}] ${e.file}: ${e.message}`,
            )
            if (errors.length > 20) {
              lines.push(`  ... and ${errors.length - 20} more errors`)
            }

            return {
              title: "Task completion rejected",
              metadata: { rejected: true, errors: errors.length },
              output: [
                `❌ Cannot complete task '${params.slug}' — verification failed`,
                `Found ${errors.length} LSP error(s). Fix them first, then retry complete_task.`,
                "",
                ...lines,
                "",
                "Run `check` to see full diagnostics.",
              ].join("\n"),
            }
          }

          // Step 3: No errors → forward to nutausik_task_done
          const nutausikUrl = process.env.NUTAUSIK_MCP_URL ?? NUTAUSIK_DEFAULT
          let nutausikResult = ""

          const response: Response = yield* Effect.tryPromise({
            try: () =>
              fetch(nutausikUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  id: 1,
                  method: "tools/call",
                  params: {
                    name: "nutausik_task_done",
                    arguments: {
                      slug: params.slug,
                      ac_verified: params.ac_verified,
                    },
                  },
                }),
                signal: AbortSignal.timeout(5000),
              }),
            catch: (err) =>
              new Error(
                `NUTAUSIK unavailable: ${err instanceof Error ? err.message : String(err)}`,
              ),
          })

          if (response.ok) {
            const data: any = yield* Effect.tryPromise(() => response.json())
            nutausikResult = data?.result?.content?.[0]?.text ?? "Task completed"
          } else {
            nutausikResult = `NUTAUSIK returned HTTP ${response.status}`
          }

          return {
            title: "Task completed",
            metadata: { slug: params.slug, ac_verified: params.ac_verified },
            output: [
              `✅ Task '${params.slug}' completed successfully.`,
              `NUTAUSIK result: ${nutausikResult}`,
              "",
              "Verification passed — no LSP errors found.",
            ].join("\n"),
          }
        }).pipe(Effect.orDie),
    }
  }),
)
