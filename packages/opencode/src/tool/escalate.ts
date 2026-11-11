import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import { Question } from "../question"
import { callTool } from "@/nocowboy/nutausik-client"
import { InstanceState } from "@/effect/instance-state"
import { NoCowboySession } from "@/nocowboy/session"
import { KiloQuestionTool } from "@/nocowboy/tool/question"

const ACKNOWLEDGE = "Acknowledge"
const KEEP_OPEN = "Keep open"

const Parameters = Schema.Struct({
  severity: Schema.Literals(["P0", "P1", "P2"]).annotate({
    description: "P0 wakes the human with a blocking prompt, P1 queues for review, P2 files to the backlog",
  }),
  reason: Schema.String.annotate({
    description: "What is blocked and exactly what is needed to unblock it",
  }),
  task_id: Schema.optional(Schema.String).annotate({
    description: "Task slug or work item this escalation belongs to",
  }),
  target: Schema.optional(Schema.String).annotate({
    description: "Optional explicit addressee; defaults by severity (human / reviewer / backlog)",
  }),
})

type EscalationRecord = {
  id: string
  severity: "P0" | "P1" | "P2"
  source: { agent: string; taskID: string | null }
  reason: string
  target: string
  channel: "human" | "review" | "backlog"
  blocking: boolean
  createdAt: string
  ack: boolean
  ackedAt: string | null
  resolution?: string | null
  resolvedAt?: string | null
  /** True when NUTAUSIK returned an already-open identical blocker (ADR-015 §4). */
  alreadyOpen?: boolean
}

const DESCRIPTION = [
  "Record a blocker escalation and route it by severity.",
  "",
  "- P0 — immediate human attention: a blocking prompt is shown when a human is present.",
  "  In an autonomous run (subagent/autopilot) nobody can answer, so the escalation is",
  "  persisted and left open; never wait for a human there.",
  "- P1 — queued for review / the next step; does not block the current run.",
  "- P2 — recorded in the backlog / notes; never interrupts.",
  "",
  "Autonomous roles MUST call this before stopping on a blocker. A bare `blocked`",
  "status stays valid, but an escalation is what makes the blocker visible to the human.",
  "Escalations persist in NUTAUSIK, appear in the session handoff as open escalations,",
  "and are cleared by `nutausik_escalation_ack` (idempotent).",
].join("\n")

function isEscalation(value: unknown): value is EscalationRecord {
  if (!value || typeof value !== "object") return false
  const record = value as Partial<EscalationRecord>
  return (
    typeof record.id === "string" &&
    typeof record.severity === "string" &&
    typeof record.reason === "string" &&
    typeof record.target === "string" &&
    typeof record.channel === "string" &&
    typeof record.blocking === "boolean" &&
    typeof record.ack === "boolean"
  )
}

function failure(severity: string, message: string, code: string): Tool.ExecuteResult {
  return {
    title: "Escalation not recorded",
    metadata: { ok: false, severity, error: code },
    output: [`❌ Escalation NOT recorded (${code}).`, message, "Retry, or report the blocker directly with this failure."].join(
      "\n",
    ),
  }
}

export const EscalateTool = Tool.define(
  "escalate",
  Effect.gen(function* () {
    const question = yield* Question.Service

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context): Effect.Effect<Tool.ExecuteResult> =>
        Effect.gen(function* () {
          const instance = yield* InstanceState.context
          const projectDir = instance.directory
          const agent = ctx.agent
          const memoryCtx = { projectDir, sessionID: ctx.sessionID }

          const recorded = yield* Effect.promise(() =>
            callTool(
              "nutausik_escalate",
              {
                severity: params.severity,
                reason: params.reason,
                agent,
                ...(params.task_id ? { task_id: params.task_id } : {}),
                ...(params.target ? { target: params.target } : {}),
              },
              memoryCtx,
            ),
          )
          if (!recorded.ok) {
            return failure(params.severity, `${recorded.error.code}: ${recorded.error.message}`, recorded.error.code)
          }

          let escalation: EscalationRecord
          try {
            const parsed: unknown = JSON.parse(recorded.text)
            if (!isEscalation(parsed)) {
              return failure(params.severity, "NUTAUSIK returned an unexpected escalation payload.", "invalid-response")
            }
            escalation = parsed
          } catch (error) {
            return failure(
              params.severity,
              `NUTAUSIK returned malformed JSON: ${error instanceof Error ? error.message : String(error)}`,
              "invalid-response",
            )
          }

          const lines = escalation.alreadyOpen
            ? [
                `Escalation ${escalation.id} is ALREADY OPEN (${escalation.severity}); it was not duplicated.`,
                `source: ${escalation.source.agent}${escalation.source.taskID ? ` / ${escalation.source.taskID}` : ""}`,
                `target: ${escalation.target}`,
                `reason: ${escalation.reason}`,
                "Continue from that record: resolve it with evidence once the cause is gone.",
              ]
            : [
                `Escalation ${escalation.id} recorded (${escalation.severity}).`,
                `source: ${escalation.source.agent}${escalation.source.taskID ? ` / ${escalation.source.taskID}` : ""}`,
                `target: ${escalation.target}`,
                `reason: ${escalation.reason}`,
              ]
          let acked = false
          let humanPresent = true

          if (escalation.severity === "P0") {
            const noHuman = NoCowboySession.noHumanReason(ctx.sessionID)
            humanPresent = !noHuman
            if (noHuman) {
              lines.push(
                "",
                `P0 remains OPEN: no human is available here (${noHuman}).`,
                "Do NOT wait. It is injected into the next run preflight as a blocking item, so it is not lost.",
                "Continue if you can, otherwise stop and report this escalation id.",
              )
            } else {
              const answers = yield* question
                .ask({
                  sessionID: ctx.sessionID,
                  blocking: true,
                  questions: [
                    {
                      question: [
                        `P0 escalation from ${escalation.source.agent}`,
                        escalation.source.taskID ? `task: ${escalation.source.taskID}` : "",
                        "",
                        escalation.reason,
                      ]
                        .filter((line) => line !== "")
                        .join("\n"),
                      header: "P0 escalation",
                      options: [
                        { label: ACKNOWLEDGE, description: "I have seen this and am handling it" },
                        { label: KEEP_OPEN, description: "Leave the escalation open" },
                      ],
                      custom: false,
                    },
                  ],
                  tool: ctx.callID ? { messageID: ctx.messageID, callID: ctx.callID } : undefined,
                })
                .pipe(KiloQuestionTool.catchDismissed)

              if (KiloQuestionTool.isDismissed(answers)) {
                lines.push("", "The blocking prompt was dismissed; the escalation remains OPEN.")
              } else if (answers[0]?.includes(ACKNOWLEDGE)) {
                const ack = yield* Effect.promise(() =>
                  callTool("nutausik_escalation_ack", { id: escalation.id }, memoryCtx),
                )
                acked = ack.ok
                lines.push(
                  "",
                  acked
                    ? "Human acknowledged the P0; the escalation is cleared."
                    : `P0 shown to the human but the acknowledgement was NOT persisted; it remains OPEN.`,
                )
              } else {
                lines.push("", "The human chose to keep the escalation OPEN.")
              }
            }
          } else if (escalation.severity === "P1") {
            lines.push("", "P1 queued for review / the next step. It does not block this run.")
          } else {
            lines.push("", "P2 recorded in the backlog. The run is not interrupted.")
          }

          return {
            title: `${escalation.severity} escalation`,
            metadata: {
              ok: true,
              id: escalation.id,
              severity: escalation.severity,
              channel: escalation.channel,
              blocking: escalation.blocking,
              target: escalation.target,
              acked,
              human_present: humanPresent,
              already_open: escalation.alreadyOpen === true,
            },
            output: lines.join("\n"),
          }
        }).pipe(Effect.orDie),
    }
  }),
)
