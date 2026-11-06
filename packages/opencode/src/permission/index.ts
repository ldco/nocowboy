import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { ConfigPermission } from "@/config/permission"
import * as Config from "@/config/config"
import { InstanceState } from "@/effect/instance-state"
import { ProjectID } from "@/project/schema"
import { MessageID, SessionID } from "@/session/schema"
import { PermissionTable } from "@/session/session.sql"
import { Database } from "@/storage/db"
import { eq } from "drizzle-orm"
import * as Log from "@nocowboy/core/util/log"
import { Wildcard } from "@/util/wildcard"
import { Deferred, Effect, Layer, Schema, Context } from "effect"
import os from "os"
import z from "zod"
import { zod } from "@nocowboy/core/effect-zod"
import { evaluate as evalRule } from "./evaluate"
import { PermissionID } from "./schema"
import { ConfigProtection } from "@/nocowboy/permission/config-paths"
import { isAllowEverythingConfig } from "@/nocowboy/permission/allow-everything-config"
import { drainCovered } from "@/nocowboy/permission/drain"
import { ReadPermission } from "@/nocowboy/permission/read"
import { ExternalDirectoryPermission } from "@/nocowboy/permission/external-directory"
import { WriteOutside } from "@/nocowboy/permission/write-outside"

const log = Log.create({ service: "permission" })

export const Action = Schema.Literals(["allow", "deny", "ask"]).annotate({ identifier: "PermissionAction" })
export type Action = Schema.Schema.Type<typeof Action>

export const Rule = Schema.Struct({
  permission: Schema.String,
  pattern: Schema.String,
  action: Action,
}).annotate({ identifier: "PermissionRule" })
export type Rule = Schema.Schema.Type<typeof Rule>

export const Ruleset = Schema.mutable(Schema.Array(Rule)).annotate({ identifier: "PermissionRuleset" })
export type Ruleset = Schema.Schema.Type<typeof Ruleset>

export class Request extends Schema.Class<Request>("PermissionRequest")({
  id: PermissionID,
  sessionID: SessionID,
  permission: Schema.String,
  patterns: Schema.Array(Schema.String),
  metadata: Schema.Record(Schema.String, Schema.Unknown),
  always: Schema.Array(Schema.String),
  tool: Schema.optional(
    Schema.Struct({
      messageID: MessageID,
      callID: Schema.String,
    }),
  ),
}) {}

export const Reply = Schema.Literals(["once", "always", "reject"])
export type Reply = Schema.Schema.Type<typeof Reply>

const reply = {
  reply: Reply,
  message: Schema.optional(Schema.String),
}

export const ReplyBody = Schema.Struct(reply).annotate({ identifier: "PermissionReplyBody" })
export type ReplyBody = Schema.Schema.Type<typeof ReplyBody>

export class Approval extends Schema.Class<Approval>("PermissionApproval")({
  projectID: ProjectID,
  patterns: Schema.Array(Schema.String),
}) {}

export const Event = {
  Asked: BusEvent.define("permission.asked", Request),
  Replied: BusEvent.define(
    "permission.replied",
    Schema.Struct({
      sessionID: SessionID,
      requestID: PermissionID,
      reply: Reply,
    }),
  ),
}

export class RejectedError extends Schema.TaggedErrorClass<RejectedError>()("PermissionRejectedError", {}) {
  override get message() {
    return "The user rejected permission to use this specific tool call."
  }
}

export class CorrectedError extends Schema.TaggedErrorClass<CorrectedError>()("PermissionCorrectedError", {
  feedback: Schema.String,
}) {
  override get message() {
    return `The user rejected permission to use this specific tool call with the following feedback: ${this.feedback}`
  }
}

export class DeniedError extends Schema.TaggedErrorClass<DeniedError>()("PermissionDeniedError", {
  ruleset: Schema.Any,
}) {
  override get message() {
    return `The user has specified a rule which prevents you from using this specific tool call. Here are some of the relevant rules ${JSON.stringify(this.ruleset)}`
  }
}

export type Error = DeniedError | RejectedError | CorrectedError

export const AskInput = Schema.Struct({
  ...Request.fields,
  id: Schema.optional(PermissionID),
  ruleset: Ruleset,
  hardRuleset: Schema.optional(Ruleset),
}).annotate({ identifier: "PermissionAskInput" })
export type AskInput = Schema.Schema.Type<typeof AskInput>

export const ReplyInput = Schema.Struct({
  requestID: PermissionID,
  ...reply,
}).annotate({ identifier: "PermissionReplyInput" })
export type ReplyInput = Schema.Schema.Type<typeof ReplyInput>

export const SaveAlwaysRulesInput = z.object({
  requestID: zod(PermissionID),
  approvedAlways: z.string().array().optional(),
  deniedAlways: z.string().array().optional(),
})

export const AllowEverythingInput = z.object({
  enable: z.boolean(),
  requestID: zod(PermissionID).optional(),
  sessionID: zod(SessionID).optional(),
})

export interface Interface {
  readonly ask: (input: AskInput) => Effect.Effect<void, Error>
  readonly reply: (input: ReplyInput) => Effect.Effect<boolean>
  readonly list: () => Effect.Effect<ReadonlyArray<Request>>
  readonly saveAlwaysRules: (input: z.infer<typeof SaveAlwaysRulesInput>) => Effect.Effect<boolean>
  readonly allowEverything: (input: z.infer<typeof AllowEverythingInput>) => Effect.Effect<void>
  readonly pending: (id: string) => Effect.Effect<Request | undefined>
}

interface PendingEntry {
  info: Request
  ruleset: Ruleset
  hardRuleset?: Ruleset
  saved?: boolean
  deferred: Deferred.Deferred<void, RejectedError | CorrectedError>
}

interface State {
  pending: Map<PermissionID, PendingEntry>
  approved: Ruleset
  session: Record<string, Ruleset>
}

export function evaluate(permission: string, pattern: string, ...rulesets: Ruleset[]): Rule {
  return evalRule(permission, pattern, ...rulesets)
}

export function resolve(permission: string, pattern: string, ruleset: Ruleset, ...overrides: Ruleset[]): Rule {
  const evalFn = permission === "external_directory" ? ExternalDirectoryPermission.evaluate : evaluate
  const base = ReadPermission.harden(permission, pattern, evalFn(permission, pattern, ruleset))
  const saved = evalFn(permission, pattern, ...overrides)
  if (base.action === "deny") return base
  if (saved.action === "deny") return saved
  if (base.action === "ask") {
    if (saved.action === "allow" && Wildcard.match(saved.pattern, base.pattern)) return saved
    return base
  }
  if (saved.action === "allow") return saved
  return base
}

function veto(permission: string, pattern: string, ruleset?: Ruleset) {
  if (!ruleset) return false
  return ExternalDirectoryPermission.evaluate(permission, pattern, ruleset).action === "deny"
}

function subset(permission: string, ruleset: Ruleset) {
  return ruleset.filter((rule) => Wildcard.match(permission, rule.permission))
}

function covered(entry: PendingEntry, approved: Ruleset, local: Ruleset) {
  if (ConfigProtection.isRequest(entry.info)) return false
  return entry.info.patterns.every((pattern) => {
    if (veto(entry.info.permission, pattern, entry.hardRuleset)) return false
    return resolve(entry.info.permission, pattern, entry.ruleset, approved, local).action === "allow"
  })
}

export class Service extends Context.Service<Service, Interface>()("@nocowboy/Permission") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const config = yield* Config.Service
    const state = yield* InstanceState.make<State>(
      Effect.fn("Permission.state")(function* (ctx) {
        const row = Database.use((db) =>
          db.select().from(PermissionTable).where(eq(PermissionTable.project_id, ctx.project.id)).get(),
        )
        const state = {
          pending: new Map<PermissionID, PendingEntry>(),
          approved: row?.data ?? [],
          session: {} as Record<string, Ruleset>,
        }

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            for (const item of state.pending.values()) {
              yield* Deferred.fail(item.deferred, new RejectedError())
            }
            state.pending.clear()
          }),
        )

        return state
      }),
    )

    const ask = Effect.fn("Permission.ask")(function* (input: AskInput) {
      const { approved, pending } = yield* InstanceState.get(state)
      const { ruleset, hardRuleset, ...request } = input
      const s = yield* InstanceState.get(state)
      const local = s.session[request.sessionID] ?? []
      let needsAsk = false

      const isProtected = ConfigProtection.isRequest(request)

      // Global "allow everything" (YOLO) is consulted lazily — only when a
      // prompt would otherwise be shown — so the common allowed path stays free
      // of config I/O. Read fresh from config so the grant is honoured in every
      // instance/worktree and survives restarts; it must not depend on
      // per-instance rule ordering (see isAllowEverythingConfig).
      let allowEverything: boolean | undefined
      const yoloAllows = Effect.fnUntraced(function* () {
        if (allowEverything === undefined) {
          const global = yield* config.get()
          allowEverything = isAllowEverythingConfig(global.permission)
        }
        return allowEverything
      })

      // The user's explicit deny rules in the top-level `permission` config are
      // the only thing YOLO does not lift: a global allow-everything grant is a
      // decision to override the tool's built-in agent policy (including the
      // read-only architect/planner/reviewer ceilings) and any per-agent config,
      // not a decision to override a rule the user wrote down to forbid
      // something. Scope is intentionally the top-level config only — `ask` has
      // no agent name, so per-agent config denies follow the same YOLO lift as
      // built-in agent policy. Computed lazily so the common path stays free of
      // config I/O.
      let configDenies: Ruleset | undefined
      const configForbids = Effect.fnUntraced(function* (permission: string, pattern: string) {
        if (configDenies === undefined) {
          const cfg = yield* config.get()
          configDenies = fromConfig(cfg.permission ?? {}).filter((rule) => rule.action === "deny")
        }
        return evaluate(permission, pattern, configDenies).action === "deny"
      })

      // Hard prohibition on file mutations outside the working directories.
      // Config is read lazily so the common path stays free of config I/O.
      // Only a concrete allow rule (from config, saved approvals or the agent
      // ruleset) permits the mutation; the YOLO catch-all never does.
      let configRules: Ruleset | undefined
      const writeOutsideAllowed = Effect.fnUntraced(function* (input: {
        patterns: readonly string[]
        metadata?: Record<string, any>
      }) {
        if (configRules === undefined) {
          const cfg = yield* config.get()
          configRules = fromConfig(cfg.permission ?? {})
        }
        return WriteOutside.allowed(
          { filepath: input.metadata?.filepath, patterns: input.patterns },
          configRules,
          ruleset,
          approved,
          local,
        )
      })

      for (const pattern of request.patterns) {
        // External-directory safety is a true invariant: a hard veto wins even
        // under YOLO.
        if (request.permission === "external_directory" && veto(request.permission, pattern, hardRuleset)) {
          return yield* new DeniedError({ ruleset: subset(request.permission, hardRuleset ?? []) })
        }

        const rule = resolve(request.permission, pattern, ruleset, approved, local)

        // Config-path protection: explicit deny always wins, but a YOLO
        // (allow-everything) grant lifts the "always ask" for config/AGENTS.md the
        // same way it lifts agent policy — otherwise an unattended/YOLO run still
        // dead-ends on a config edit with nobody to answer the prompt.
        if (isProtected) {
          if (rule.action === "deny") {
            return yield* new DeniedError({ ruleset: subset(request.permission, ruleset) })
          }
          // An explicit config deny is a decision the user wrote down. It must
          // deny, never be downgraded to a prompt (which an unattended run
          // cannot answer and a human might approve against their own rule).
          if (yield* configForbids(request.permission, pattern)) {
            log.info("evaluated", {
              permission: request.permission,
              pattern,
              action: { action: "deny", via: "config-deny" },
            })
            return yield* new DeniedError({ ruleset: subset(request.permission, configDenies ?? []) })
          }
          if (yield* yoloAllows()) {
            log.info("evaluated", { permission: request.permission, pattern, action: { action: "allow", via: "yolo" } })
            continue
          }
          log.info("evaluated", { permission: request.permission, pattern, action: rule })
          needsAsk = true
          continue
        }

        // File mutations outside the working directories are rejected in EVERY
        // permission mode. YOLO is deliberately not consulted here: it lifts
        // agent policy, not a hard safety boundary. An explicit allow rule for
        // the concrete external path is the only way through.
        if (WriteOutside.isRequest(request)) {
          // An explicit deny (agent ruleset, saved always-deny or session rule)
          // still wins over a broad external allow from config.
          if (rule.action === "deny" || !(yield* writeOutsideAllowed(request))) {
            log.info("evaluated", {
              permission: request.permission,
              pattern,
              action: { action: "deny", via: "blockWritesOutsideWorkingDirectories" },
            })
            return yield* new DeniedError({ ruleset: subset(request.permission, ruleset) })
          }
          log.info("evaluated", {
            permission: request.permission,
            pattern,
            action: { action: "allow", via: "blockWritesOutsideWorkingDirectories" },
          })
          continue
        }

        // Hard ceilings are absolute even under YOLO: the built-in read-only
        // agent policy (architect/planner/reviewer) and any agent `deny` stay
        // deny. YOLO is a "stop asking me", not "ignore the role": if it lifted
        // the read-only ceiling, an architect could write implementation code
        // instead of routing to the worker (which is exactly the defect this
        // guards). The architect still writes its ADRs through the explicit
        // `docs/**` allow, so the read-only role keeps its one writable path.
        if (veto(request.permission, pattern, hardRuleset)) {
          return yield* new DeniedError({ ruleset: subset(request.permission, hardRuleset ?? []) })
        }
        if (rule.action === "deny") {
          return yield* new DeniedError({
            ruleset: subset(request.permission, ruleset),
          })
        }
        if (rule.action === "allow") {
          log.info("evaluated", { permission: request.permission, pattern, action: rule })
          continue
        }
        // A global allow-everything grant skips the remaining ask prompt (the
        // reason YOLO exists) unless the user explicitly forbade it in the
        // top-level config. It never turns an earlier deny into an allow.
        if (yield* yoloAllows()) {
          if (!(yield* configForbids(request.permission, pattern))) {
            log.info("evaluated", { permission: request.permission, pattern, action: { action: "allow", via: "yolo" } })
            continue
          }
        }
        log.info("evaluated", { permission: request.permission, pattern, action: rule })
        needsAsk = true
      }

      if (!needsAsk) return

      const id = request.id ?? PermissionID.ascending()
      const info = Schema.decodeUnknownSync(Request)({
        id,
        ...request,
        metadata: {
          ...request.metadata,
          ...(isProtected ? { [ConfigProtection.DISABLE_ALWAYS_KEY]: true } : {}),
        },
      })
      log.info("asking", { id, permission: info.permission, patterns: info.patterns })

      const deferred = yield* Deferred.make<void, RejectedError | CorrectedError>()
      pending.set(id, { info, ruleset, hardRuleset, deferred })
      yield* bus.publish(Event.Asked, info)
      const cfg = yield* config.get()
      // Determine timeout: tool-specific > global > disabled
      const toolName = request.patterns[0] ?? ""
      const byTool = cfg.experimental?.permission_timeout_by_tool
      const toolTimeout = byTool ? byTool[toolName] ?? byTool["*"] : undefined
      const timeoutMs = toolTimeout ?? cfg.experimental?.permission_timeout
      const awaitPermission = Deferred.await(deferred)
      const withTimeout = timeoutMs && timeoutMs > 0
        ? awaitPermission.pipe(
            Effect.timeout(`${timeoutMs} millis`),
            Effect.catchTag("TimeoutError", () => Effect.void),
            Effect.map(() => undefined as void),
          )
        : awaitPermission as Effect.Effect<void>
      return yield* Effect.ensuring(
        withTimeout,
        Effect.sync(() => {
          pending.delete(id)
        }),
      )
    })

    const reply = Effect.fn("Permission.reply")(function* (input: ReplyInput) {
      const { approved, pending } = yield* InstanceState.get(state)
      const existing = pending.get(input.requestID)
      if (!existing) return false

      pending.delete(input.requestID)
      yield* bus.publish(Event.Replied, {
        sessionID: existing.info.sessionID,
        requestID: existing.info.id,
        reply: input.reply,
      })

      if (input.reply === "reject") {
        yield* Deferred.fail(
          existing.deferred,
          input.message ? new CorrectedError({ feedback: input.message }) : new RejectedError(),
        )

        for (const [id, item] of pending.entries()) {
          if (item.info.sessionID !== existing.info.sessionID) continue
          pending.delete(id)
          yield* bus.publish(Event.Replied, {
            sessionID: item.info.sessionID,
            requestID: item.info.id,
            reply: "reject",
          })
          yield* Deferred.fail(item.deferred, new RejectedError())
        }
        return true
      }

      yield* Deferred.succeed(existing.deferred, undefined)
      if (input.reply === "once") return true

      if (ConfigProtection.isRequest(existing.info)) return true

      for (const pattern of existing.info.always) {
        if (!existing.saved) {
          approved.push({
            permission: existing.info.permission,
            pattern,
            action: "allow",
          })
        }
      }

      yield* drainCovered(pending as unknown as Map<string, PendingEntry>, approved, DeniedError)

      if (!existing.saved) {
        const alwaysRules: Ruleset = existing.info.always.map((pattern) => ({
          permission: existing.info.permission,
          pattern,
          action: "allow" as const,
        }))
        if (alwaysRules.length > 0) {
          yield* config.updateGlobal({ permission: toConfig(alwaysRules) }, { dispose: false })
        }
      }
      return true
    })

    const list = Effect.fn("Permission.list")(function* () {
      const pending = (yield* InstanceState.get(state)).pending
      return Array.from(pending.values(), (item) => item.info)
    })

    const saveAlwaysRules = Effect.fn("Permission.saveAlwaysRules")(function* (
      input: z.infer<typeof SaveAlwaysRulesInput>,
    ) {
      const s = yield* InstanceState.get(state)
      const existing = s.pending.get(input.requestID)
      if (!existing) return false

      if (ConfigProtection.isRequest(existing.info)) return true

      const validRules = new Set([
        ...((existing.info.metadata?.rules as string[] | undefined) ?? []),
        ...existing.info.always,
      ])
      const permission = existing.info.permission

      const approvedSet = new Set(input.approvedAlways ?? [])
      const deniedSet = new Set(input.deniedAlways ?? [])
      const newRules: Ruleset = []
      for (const pattern of validRules) {
        if (approvedSet.has(pattern)) newRules.push({ permission, pattern, action: "allow" })
        if (deniedSet.has(pattern)) newRules.push({ permission, pattern, action: "deny" })
      }
      s.approved.push(...newRules)
      existing.saved = true

      if (newRules.length > 0) {
        yield* config.updateGlobal({ permission: toConfig(newRules) }, { dispose: false })
      }

      yield* drainCovered(
        s.pending as unknown as Map<string, PendingEntry>,
        s.approved,
        DeniedError,
        input.requestID as unknown as string,
      )
      return true
    })

    const allowEverything = Effect.fn("Permission.allowEverything")(function* (
      input: z.infer<typeof AllowEverythingInput>,
    ) {
      const s = yield* InstanceState.get(state)

      if (!input.enable) {
        if (input.sessionID) {
          delete s.session[input.sessionID]
          return
        }
        const idx = s.approved.findLastIndex((r) => r.permission === "*" && r.pattern === "*" && r.action === "allow")
        if (idx >= 0) s.approved.splice(idx, 1)
        return
      }

      const rule = { permission: "*", pattern: "*", action: "allow" } as const
      if (input.sessionID) s.session[input.sessionID] = [rule]
      else s.approved.push(rule)

      if (input.requestID) {
        const entry = s.pending.get(input.requestID)
        const ok = entry ? covered(entry, s.approved, s.session[entry.info.sessionID] ?? []) : false
        if (entry && ok && (!input.sessionID || entry.info.sessionID === input.sessionID)) {
          s.pending.delete(input.requestID)
          yield* bus.publish(Event.Replied, {
            sessionID: entry.info.sessionID,
            requestID: entry.info.id,
            reply: "once",
          })
          yield* Deferred.succeed(entry.deferred, undefined)
        }
      }

      for (const [id, entry] of s.pending) {
        if (input.sessionID && entry.info.sessionID !== input.sessionID) continue
        if (!covered(entry, s.approved, s.session[entry.info.sessionID] ?? [])) continue
        s.pending.delete(id)
        yield* bus.publish(Event.Replied, {
          sessionID: entry.info.sessionID,
          requestID: entry.info.id,
          reply: "once",
        })
        yield* Deferred.succeed(entry.deferred, undefined)
      }
    })

    const pending = Effect.fn("Permission.pending")(function* (id: string) {
      const s = yield* InstanceState.get(state)
      return s.pending.get(PermissionID.make(id))?.info
    })

    return Service.of({ ask, reply, list, saveAlwaysRules, allowEverything, pending })
  }),
)

function expand(pattern: string): string {
  if (pattern.startsWith("~/")) return os.homedir() + pattern.slice(1)
  if (pattern === "~") return os.homedir()
  if (pattern.startsWith("$HOME/")) return os.homedir() + pattern.slice(5)
  if (pattern.startsWith("$HOME")) return os.homedir() + pattern.slice(5)
  return pattern
}

export function fromConfig(permission: ConfigPermission.Info) {
  const ruleset: Ruleset = []
  for (const [key, value] of Object.entries(permission)) {
    if (typeof value === "string") {
      ruleset.push({ permission: key, action: value, pattern: "*" })
      continue
    }
    if (value === null) continue
    ruleset.push(
      ...Object.entries(value)
        .filter(([, action]) => action !== null)
        .map(([pattern, action]) => ({
          permission: key,
          pattern: expand(pattern),
          action: action as Action,
        })),
    )
  }
  return ruleset
}

export function merge(...rulesets: Ruleset[]): Ruleset {
  return rulesets.flat()
}

const EDIT_TOOLS = ["edit", "write", "apply_patch"]

export function disabled(tools: string[], ruleset: Ruleset): Set<string> {
  const result = new Set<string>()
  for (const tool of tools) {
    const permission = EDIT_TOOLS.includes(tool) ? "edit" : tool
    const rule = ruleset.findLast((rule) => Wildcard.match(permission, rule.permission))
    if (!rule) continue
    if (rule.pattern === "*" && rule.action === "deny") result.add(tool)
  }
  return result
}

export const defaultLayer = layer.pipe(Layer.provide(Bus.layer), Layer.provide(Config.defaultLayer))

const SCALAR_ONLY_PERMISSIONS = new Set(["todowrite", "todoread", "question", "webfetch", "websearch", "doom_loop"])

export function toConfig(rules: Ruleset): ConfigPermission.Info {
  const result: ConfigPermission.Info = {}
  for (const rule of rules) {
    const existing = result[rule.permission]

    if (SCALAR_ONLY_PERMISSIONS.has(rule.permission)) {
      if (rule.pattern === "*") result[rule.permission] = rule.action
      continue
    }

    if (existing === undefined || existing === null) {
      result[rule.permission] = { [rule.pattern]: rule.action }
      continue
    }
    if (typeof existing === "string") {
      result[rule.permission] = { "*": existing, [rule.pattern]: rule.action }
      continue
    }
    result[rule.permission] = { ...existing, [rule.pattern]: rule.action }
  }
  return result
}

export * as Permission from "."
