import { BusEvent } from "@/bus/bus-event"
import { InstanceState } from "@/effect/instance-state"
import { EffectBridge } from "@/effect/bridge"
import type { InstanceContext } from "@/project/instance-context"
import { SessionID, MessageID } from "@/session/schema"
import { Effect, Layer, Context, Schema } from "effect"
import { Config } from "@/config/config"
import { MCP } from "../mcp"
import { renderPromptTemplate } from "../mcp/prompt-template"
import { Skill } from "../skill"
import { localReviewCommand, localReviewUncommittedCommand } from "@/nocowboy/review/command"
import { autopilotCommand, commitCleanCommand, completionAuditCommand, projectAuditCommand, roadmapCommand } from "@/nocowboy/autopilot/command" // nocowboy_change
import { scheduleCommand } from "@/nocowboy/scheduler/command" // nocowboy_change
import { mcpPromptArguments, mcpPromptHints } from "./mcp-prompt"
import PROMPT_REVIEW from "./template/review.txt"

type State = {
  commands: Record<string, Info>
}

export const Event = {
  Executed: BusEvent.define(
    "command.executed",
    Schema.Struct({
      name: Schema.String,
      sessionID: SessionID,
      arguments: Schema.String,
      messageID: MessageID,
    }),
  ),
}

export const Info = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  // One line: when to reach for this command/skill. Optional so third-party
  // markdown without the field still loads.
  when: Schema.optional(Schema.String),
  agent: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  source: Schema.optional(Schema.Literals(["command", "mcp", "skill"])),
  // Some command templates are lazy promises from MCP prompt resolution.
  template: Schema.Unknown,
  subtask: Schema.optional(Schema.Boolean),
  hints: Schema.Array(Schema.String),
}).annotate({ identifier: "Command" })

export type Info = Omit<Schema.Schema.Type<typeof Info>, "template"> & { template: Promise<string> | string }

export function hints(template: string) {
  const result: string[] = []
  const numbered = template.match(/\$\d+/g)
  if (numbered) {
    for (const match of [...new Set(numbered)].sort()) result.push(match)
  }
  if (template.includes("$ARGUMENTS")) result.push("$ARGUMENTS")
  return result
}

export const Default = {
  INIT: "init",
  REVIEW: "review",
  LOCAL_REVIEW: "local-review",
  LOCAL_REVIEW_UNCOMMITTED: "local-review-uncommitted",
} as const

export interface Interface {
  readonly get: (name: string) => Effect.Effect<Info | undefined>
  readonly list: () => Effect.Effect<Info[]>
}

function fromSkill(item: Skill.Info): Info {
  return {
    name: item.name,
    description: item.description,
    when: item.when,
    source: "skill",
    get template() {
      return item.content
    },
    hints: [],
  }
}

function skillName(name: string) {
  return name.endsWith(":skill") ? name.slice(0, -6) : undefined
}

function mcpName(name: string) {
  return name.endsWith(":mcp") ? name.slice(0, -4) : undefined
}

export class Service extends Context.Service<Service, Interface>()("@nocowboy/Command") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const mcp = yield* MCP.Service
    const skill = yield* Skill.Service

    const init = Effect.fn("Command.state")(function* (ctx: InstanceContext) {
      const cfg = yield* config.get()
      const bridge = yield* EffectBridge.make()
      const commands: Record<string, Info> = {}

      commands[Default.REVIEW] = {
        name: Default.REVIEW,
        description: "review changes [commit|branch|pr], defaults to uncommitted",
        when: "When you want an independent review of changes — uncommitted (default), a commit, a branch, or a PR.",
        source: "command",
        get template() {
          return PROMPT_REVIEW.replace("${path}", ctx.worktree)
        },
        subtask: true,
        hints: hints(PROMPT_REVIEW),
      }

      commands[Default.LOCAL_REVIEW] = localReviewCommand()
      commands[Default.LOCAL_REVIEW_UNCOMMITTED] = localReviewUncommittedCommand()
      // nocowboy_change: built-in unattended runner (conducts worker → reviewer
      // → next). `/autopilot` is the mode (armed by handleAutopilotCommand on
      // the active goal); `/roadmap` is the "finish the roadmap" target
      // (set by handleRoadmapCommand).
      commands.autopilot = autopilotCommand()
      commands.roadmap = roadmapCommand()
      commands["commit-clean"] = commitCleanCommand()
      // Canonical name first; `roadmap-audit` is a one-release alias (audit-terminology).
      commands["completion-audit"] = completionAuditCommand()
      commands["roadmap-audit"] = {
        ...completionAuditCommand(),
        name: "roadmap-audit",
        description: "Deprecated alias of /completion-audit — removed after v1.27.0",
      }
      // nocowboy_change — break a stuck workspace lease. The handler stops the
      // run first, then releases the lock (see /unlock in the command handler).
      commands.unlock = {
        name: "unlock",
        description: "Cancel the active roadmap run and release the workspace lease (--force)",
        when: "When a second instance reports the trunk is locked by a run you want to cancel.",
        source: "command",
        get template() {
          return "Force unlock the workspace lease."
        },
        hints: ["$ARGUMENTS"],
      }
      // project audit (agent pass + scan) -> docs/audit/<date>-project-audit.md.
      // Canonical name first; `audit` is a one-release alias (audit-terminology).
      commands["project-audit"] = projectAuditCommand()
      commands.audit = {
        ...projectAuditCommand(),
        name: "audit",
        description:
          "Deprecated alias of /project-audit — runs the project audit and writes docs/audit/<date>-project-audit.md; removed after v1.27.0",
      }
      // nocowboy_change — unattended scheduled goals/commands (deterministic handler).
      commands.schedule = scheduleCommand()

      for (const [name, command] of Object.entries(cfg.command ?? {})) {
        commands[name] = {
          name,
          agent: command.agent,
          model: command.model,
          description: command.description,
          when: command.when,
          source: "command",
          get template() {
            return command.template
          },
          subtask: command.subtask,
          hints: hints(command.template),
        }
      }

      for (const [name, prompt] of Object.entries(yield* mcp.prompts())) {
        // An MCP prompt has no per-request project field the way a tool has
        // `projectDir`; the instance fills the declared project argument so the
        // prompt reads the same NUTAUSIK database as the tools (see
        // `mcpPromptArguments`).
        const declared = prompt.arguments ?? []
        commands[name] = {
          name,
          source: "mcp",
          description: prompt.description,
          get template() {
            return bridge.promise(
              mcp
                .getPrompt(prompt.client, prompt.name, mcpPromptArguments(declared, ctx.worktree))
                .pipe(
                  Effect.map((template) =>
                    renderPromptTemplate(template, { client: prompt.client, name: prompt.name }),
                  ),
                ),
            )
          },
          hints: mcpPromptHints(declared),
        }
      }

      for (const item of yield* skill.all()) {
        if (commands[item.name]) continue
        commands[item.name] = fromSkill(item)
      }

      return {
        commands,
      }
    })

    const state = yield* InstanceState.make<State>((ctx) => init(ctx))

    const get = Effect.fn("Command.get")(function* (name: string) {
      const s = yield* InstanceState.get(state)
      const exact = s.commands[name]
      if (exact) return exact

      const target = skillName(name)
      if (target) {
        const item = yield* skill.get(target)
        if (item) return fromSkill(item)
        return undefined
      }
      const prompt = mcpName(name)
      if (prompt) {
        const cmd = s.commands[prompt]
        return cmd?.source === "mcp" ? cmd : undefined
      }
      return undefined
    })

    const list = Effect.fn("Command.list")(function* () {
      const s = yield* InstanceState.get(state)
      const result = Object.values(s.commands)
      const names = new Set(result.map((item) => item.name))
      for (const item of yield* skill.all()) {
        if (s.commands[item.name]?.source === "skill") continue
        if (names.has(item.name)) result.push(fromSkill(item))
      }
      return result
    })

    return Service.of({ get, list })
  }),
)

export const defaultLayer = layer.pipe(
  Layer.provide(Config.defaultLayer),
  Layer.provide(MCP.defaultLayer),
  Layer.provide(Skill.defaultLayer),
)

export * as Command from "."
