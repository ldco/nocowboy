import { Command } from "../../command"
import * as Log from "@nocowboy/core/util/log"
import { Effect, Schema } from "effect"
import DESCRIPTION from "./tool.txt"
import { Tool } from "../../tool/tool"
import { Question } from "../../question"
import { KiloQuestionTool } from "../tool/question"
import { Suggestion } from "./index"
import { SessionStatus } from "../../session/status"
import { SessionID } from "../../session/schema"
import { NoCowboySession } from "../session"

const log = Log.create({ service: "tool.suggest" })

const Params = Schema.Struct({
  suggest: Schema.String.annotate({ description: "Short suggestion text shown to the user" }),
  actions: Schema.Array(Suggestion.ActionSchema)
    .check(Schema.isMinLength(1), Schema.isMaxLength(3))
    .annotate({ description: "Available actions the user can take" }),
})

type Meta = {
  accepted?: Suggestion.Action
  dismissed: boolean
  truncated: boolean
}

function fill(template: string, args: string) {
  if (template.includes("$ARGUMENTS")) return template.replaceAll("$ARGUMENTS", args)
  return args ? `${template}\n\n${args}` : template
}

/**
 * If prompt starts with `/`, treat it as a slash-command reference.
 * Resolve the command template and return its content so the LLM can
 * act on it in the current turn — without injecting a synthetic user
 * message or trying to dispatch a command on the same session (which
 * would deadlock).
 */
export function resolvePrompt(prompt: string, commands: Command.Interface) {
  return Effect.gen(function* () {
    if (!prompt.startsWith("/")) return prompt

    const name = prompt.slice(1).split(/\s/, 1)[0]
    if (!name) return prompt

    const args = prompt.slice(1 + name.length).trim()
    const cmd = yield* commands.get(name)
    if (!cmd) {
      log.warn("unknown command in suggestion action", { name })
      return prompt
    }

    return yield* Effect.tryPromise(() => Promise.resolve(cmd.template)).pipe(
      Effect.map((template) => {
        log.info("resolved command template", { name, length: template.length })
        return fill(template, args)
      }),
      Effect.catch((err) => {
        log.warn("failed to resolve command template", { name, err })
        return Effect.succeed(prompt)
      }),
    )
  })
}

export const SuggestTool = Tool.define<
  typeof Params,
  Meta,
  Command.Service | SessionStatus.Service | Question.Service,
  "suggest"
>(
  "suggest",
  Effect.gen(function* () {
    const commands = yield* Command.Service
    const status = yield* SessionStatus.Service
    const question = yield* Question.Service
    return {
      description: DESCRIPTION,
      parameters: Params,
      execute: (params, ctx) =>
        Effect.gen(function* () {
          // A suggestion is a request for a HUMAN decision. In sessions with no
          // human at the other end the ask below never resolves, so the tool
          // parks forever and freezes the caller (the parent agent waiting on a
          // subagent result, or an autopilot/roadmap turn). Short-circuit with
          // guidance instead of blocking.
          const noHuman = NoCowboySession.noHumanReason(ctx.sessionID)
          if (noHuman) {
            log.info("skipped — no human at the other end", { sessionID: ctx.sessionID, reason: noHuman })
            const metadata: Meta = {
              accepted: undefined,
              dismissed: true,
              truncated: false,
            }
            return {
              title: "Suggestion skipped (no human available)",
              output:
                `The suggest tool is unavailable here because ${noHuman}. ` +
                `Do NOT call suggest and do NOT wait for the user: continue the task on your own ` +
                `and return your result (or report the exact blocker) directly.`,
              metadata,
            }
          }

          // Mark the session as idle while waiting for user interaction so the
          // session doesn't appear stuck/busy. The loop will set it back to busy
          // when the suggestion resolves and processing continues.
          yield* status
            .set(SessionID.make(ctx.sessionID), { type: "idle" })
            .pipe(Effect.catchCause((cause) => Effect.sync(() => log.warn("failed to set idle status", { cause }))))

          // The suggestion renders through the same human-decision surface as
          // `question`: the footer picker with option descriptions and the
          // always-present free-text field. The model supplies the content; the
          // harness owns the UI.
          const answers = yield* question
            .ask({
              sessionID: ctx.sessionID,
              blocking: true,
              questions: [
                {
                  question: params.suggest,
                  header: "Next step",
                  options: params.actions.map((a) => ({
                    label: a.label,
                    description: a.description ?? "",
                    ...(a.mode ? { mode: a.mode } : {}),
                  })),
                  custom: true,
                },
              ],
              tool: ctx.callID ? { messageID: ctx.messageID, callID: ctx.callID } : undefined,
            })
            .pipe(KiloQuestionTool.catchDismissed)

          if (KiloQuestionTool.isDismissed(answers)) {
            const metadata: Meta = {
              accepted: undefined,
              dismissed: true,
              truncated: false,
            }
            return {
              title: "Suggestion dismissed",
              output: "User dismissed the suggestion.",
              metadata,
            }
          }

          // Restore busy immediately on accept so the session doesn't flash idle
          // while the follow-up response is being generated. The next runLoop
          // iteration sets busy too, but not until after the stream finalizes.
          yield* status.set(SessionID.make(ctx.sessionID), { type: "busy" }).pipe(
            Effect.catchCause((cause) => Effect.sync(() => log.warn("failed to restore busy status", { cause }))),
          )

          const picked = (answers[0] ?? []).join(", ")
          const action = params.actions.find((item) => item.label === picked)

          // A free-text answer that matches no action label is the human's own
          // request: pass it through verbatim as the synthetic prompt.
          if (!action) {
            if (!picked) {
              const metadata: Meta = {
                accepted: undefined,
                dismissed: true,
                truncated: false,
              }
              return {
                title: "Suggestion dismissed",
                output: "User dismissed the suggestion.",
                metadata,
              }
            }

            const metadata: Meta = {
              accepted: { label: picked, prompt: picked },
              dismissed: false,
              truncated: false,
            }
            return {
              title: `User answered: ${picked}`,
              output: `User answered: ${picked}`,
              metadata,
            }
          }

          const resolved = yield* resolvePrompt(action.prompt, commands)
          const metadata: Meta = {
            accepted: action,
            dismissed: false,
            truncated: false,
          }

          return {
            title: `User accepted: ${action.label}`,
            output: `User accepted the suggestion "${action.label}". Carry out the following request now:\n\n${resolved}`,
            metadata,
          }
        }),
    }
  }),
)
