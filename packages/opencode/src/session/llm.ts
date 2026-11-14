import { Provider } from "@/provider/provider"
import * as Log from "@nocowboy/core/util/log"
import { Context, Effect, Layer, Record } from "effect"
import * as Stream from "effect/Stream"
import {
  streamText,
  wrapLanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type Tool,
  tool,
  jsonSchema,
} from "ai"
import { mergeDeep } from "remeda"
import { GitLabWorkflowLanguageModel } from "gitlab-ai-provider"
import { ProviderTransform } from "@/provider/transform"
import { familyOf, normalizeStreamResult } from "@/provider/chinese-toolcall"
import type { LanguageModelV3Middleware } from "@ai-sdk/provider"
import { Config } from "@/config/config"
import { InstanceState } from "@/effect/instance-state"
import type { Agent } from "@/agent/agent"
import type { MessageV2 } from "./message-v2"
import { usable } from "./overflow"
import { Plugin } from "@/plugin"
import { SystemPrompt } from "./system"
import { collapseSystemForCaching } from "./system-messages"
import { Permission } from "@/permission"
import { PermissionID } from "@/permission/schema"
import { Bus } from "@/bus"
import { Wildcard } from "@/util/wildcard"
import { SessionID } from "@/session/schema"
import { Auth } from "@/auth"
import { DEFAULT_HEADERS } from "@/nocowboy/const"
import { getNoCowboyProjectId } from "@/nocowboy/project-id"
const HEADER_FEATURE = "x-nocowboy-feature"
const HEADER_PARENT_TASKID = "x-nocowboy-parent-taskid"
const HEADER_PROJECTID = "x-nocowboy-projectid"
const HEADER_MACHINEID = "x-nocowboy-machineid"
const HEADER_TASKID = "x-nocowboy-taskid"
import { Identity } from "@nocowboy/telemetry"
import { NoCowboySession } from "@/nocowboy/session"
import { KiloLLM } from "@/nocowboy/session/llm"
import { getPeakPricing } from "@/nocowboy/provider-balance"
import { NoCowboySessionOverflow } from "@/nocowboy/session/overflow"
import { SessionExport } from "@/nocowboy/session-export"
import { getActiveOrg } from "@/nocowboy/session-export/eligibility"
import { USER_AGENT } from "@/installation"
import { EffectBridge } from "@/effect/bridge"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { streamFirstEventTimeoutMs, streamIdleTimeoutMs } from "@/nocowboy/session/watchdog"
import { withIdleTimeout, type StallInfo } from "@/nocowboy/session/stream-idle"
import * as Option from "effect/Option"
import * as OtelTracer from "@effect/opentelemetry/Tracer"

const log = Log.create({ service: "llm" })
export const OUTPUT_TOKEN_MAX = ProviderTransform.OUTPUT_TOKEN_MAX
type Result = Awaited<ReturnType<typeof streamText>>
type StreamResult = { fullStream: AsyncIterable<Event> }

// Avoid re-instantiating remeda's deep merge types in this hot LLM path; the runtime behavior is still mergeDeep.
const mergeOptions = (target: Record<string, any>, source: Record<string, any> | undefined): Record<string, any> =>
  mergeDeep(target, source ?? {}) as Record<string, any>

function estimateRequestCost(input: {
  model: Provider.Model
  messages: { role: string; content: string | Array<{ type: string; text?: string }> }[]
  maxOutputTokens?: number
  peakMultiplier: number
}): number {
  const costPerM = input.model.cost
  if (!costPerM || !costPerM.input) return 0
  const totalChars = input.messages.reduce((sum, m) => {
    if (typeof m.content === "string") return sum + m.content.length
    if (Array.isArray(m.content)) {
      return sum + m.content.reduce((s, part) => {
        if (part.type === "text" && "text" in part) return s + (part.text ?? "").length
        return s + 85
      }, 0)
    }
    return sum
  }, 0)
  const estimatedInputTokens = Math.round((totalChars / 4) * 1.3)
  const estimatedOutputTokens = input.maxOutputTokens ?? 4096
  const inputCost = (estimatedInputTokens / 1_000_000) * (costPerM.input ?? 0)
  const outputCost = (estimatedOutputTokens / 1_000_000) * (costPerM.output ?? 0)
  return (inputCost + outputCost) * input.peakMultiplier
}

export type StreamInput = {
  user: MessageV2.User
  sessionID: string
  parentSessionID?: string
  model: Provider.Model
  agent: Agent.Info
  permission?: Permission.Ruleset
  system: string[]
  /**
   * Unstable system content (environment, repomap, memory, handoff). Appended
   * after the stable system blocks and excluded from the prompt-cache prefix.
   */
  dynamicSystem?: string[]
  messages: ModelMessage[]
  small?: boolean
  tools: Record<string, Tool>
  retries?: number
  toolChoice?: "auto" | "required" | "none"
  preflight?: boolean
  // nocowboy_change — provider stall telemetry (nocowboy/session/stream-idle.ts)
  onStall?: (info: StallInfo) => void
  onStallClear?: () => void
  // nocowboy_change — true while a tool the model is blocked on is still running, so the idle
  // watchdog does not abort a turn that is legitimately waiting for the user (question/permission).
  toolBusy?: () => boolean
}

export type StreamRequest = StreamInput & {
  abort: AbortSignal
}

export type Event = Result["fullStream"] extends AsyncIterable<infer T> ? T : never

export interface Interface {
  readonly stream: (input: StreamInput) => Stream.Stream<Event, unknown>
}

export class Service extends Context.Service<Service, Interface>()("@nocowboy/LLM") {}

const live: Layer.Layer<
  Service,
  never,
  Auth.Service | Config.Service | Provider.Service | Plugin.Service | Permission.Service | RuntimeFlags.Service
> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const auth = yield* Auth.Service
    const config = yield* Config.Service
    const provider = yield* Provider.Service
    const plugin = yield* Plugin.Service
    const perm = yield* Permission.Service
    const flags = yield* RuntimeFlags.Service

    const run = Effect.fn("LLM.run")(function* (input: StreamRequest) {
      const l = log
        .clone()
        .tag("providerID", input.model.providerID)
        .tag("modelID", input.model.id)
        .tag("session.id", input.sessionID)
        .tag("small", (input.small ?? false).toString())
        .tag("agent", input.agent.name)
        .tag("mode", input.agent.mode)
      l.info("stream", {
        modelID: input.model.id,
        providerID: input.model.providerID,
      })

      const [language, cfg, item, info] = yield* Effect.all(
        [
          provider.getLanguage(input.model),
          config.get(),
          provider.getProvider(input.model.providerID),
          auth.get(input.model.providerID),
        ],
        { concurrency: "unbounded" },
      )
      const attr = NoCowboySession.attribution(input.sessionID)

      // TODO: move this to a proper hook
      const isOpenaiOauth = item.id === "openai" && info?.type === "oauth"

      SystemPrompt.setLang((cfg as Record<string, unknown>)?.lang as string | undefined)

      const system: string[] = []
      system.push(
        [
          ...(isOpenaiOauth ? [] : [SystemPrompt.soul()]),
          // use agent prompt otherwise provider prompt
          ...(input.agent.prompt ? [input.agent.prompt] : SystemPrompt.provider(input.model)),
          // static instructions and skills (project AGENTS.md, rules, skill index)
          ...input.system,
          // any custom prompt from last user message
          ...(input.user.system ? [input.user.system] : []),
        ]
          .filter((x) => x)
          .join("\n"),
      )
      // Stable anchors live in the second cached block. Models process context
      // sequentially with recency bias; keeping the role anchor adjacent to the
      // dynamic tail (and before it) preserves its strength while keeping the
      // cacheable prefix stable.
      system.push(
        [
          SystemPrompt.identityAnchor(),
          SystemPrompt.criticalRules(),
          // Role anchor: recency bias makes the final anchor dominate. Without
          // it a Tab switch only changes the opening prompt and the model keeps
          // behaving like the previous agent.
          SystemPrompt.agentAnchor(input.agent),
          // Chinese families get one extra rule about the tool-call wire format.
          ProviderTransform.toolCallSystemHint(input.model),
        ]
          .filter((x) => x)
          .join("\n"),
      )
      // Dynamic environment (date, git state, repomap, memory, handoff) changes
      // between turns. It is appended *after* the two stable blocks so the cache
      // breakpoint in provider/transform.ts never covers it.
      for (const part of input.dynamicSystem ?? []) if (part) system.push(part)

      const header = system[0]
      yield* plugin.trigger(
        "experimental.chat.system.transform",
        { sessionID: input.sessionID, model: input.model },
        { system },
      )
      // Keep [stable header, stable anchors, dynamic tail] so explicit prompt
      // caching covers only the stable prefix.
      const collapsed = collapseSystemForCaching(system, header)
      if (collapsed !== system) {
        system.length = 0
        system.push(...collapsed)
      }

      const variant =
        !input.small && input.model.variants && input.user.model.variant
          ? input.model.variants[input.user.model.variant]
          : {}
      const base = input.small
        ? ProviderTransform.smallOptions(input.model)
        : ProviderTransform.options({
            model: input.model,
            sessionID: input.sessionID,
            providerOptions: item.options,
          })
      const options = mergeOptions(mergeOptions(mergeOptions(base, input.model.options), input.agent.options), variant)
      if (isOpenaiOauth) {
        options.instructions = SystemPrompt.soul() + "\n" + system.join("\n") + "\n" + SystemPrompt.identityAnchor() + "\n" + SystemPrompt.criticalRules()
      }

      const isWorkflow = language instanceof GitLabWorkflowLanguageModel
      const messages = isOpenaiOauth
        ? input.messages
        : isWorkflow
          ? input.messages
          : [
              ...system.map(
                (x): ModelMessage => ({
                  role: "system",
                  content: x,
                }),
              ),
              ...input.messages,
            ]

      const params = yield* plugin.trigger(
        "chat.params",
        {
          sessionID: input.sessionID,
          agent: input.agent.name,
          model: input.model,
          provider: item,
          message: input.user,
        },
        {
          temperature: input.model.capabilities.temperature
            ? (input.agent.temperature ?? ProviderTransform.temperature(input.model))
            : undefined,
          topP: input.agent.topP ?? ProviderTransform.topP(input.model),
          topK: ProviderTransform.topK(input.model),
          // rejects `max_tokens`; OpenAI requires `max_completion_tokens` and the compatible
          // SDK cannot rename the field, so drop the cap and let the upstream default apply.
          maxOutputTokens:
            input.model.api.npm === "@ai-sdk/openai-compatible" && input.model.api.id.toLowerCase().includes("gpt-5")
              ? undefined
              : ProviderTransform.maxOutputTokens(input.model, flags.outputTokenMax),
          options,
        },
      )

      const { headers } = yield* plugin.trigger(
        "chat.headers",
        {
          sessionID: input.sessionID,
          agent: input.agent.name,
          model: input.model,
          provider: item,
          message: input.user,
        },
        {
          headers: {},
        },
      )

      const isNc = input.model.api.npm === "@nocowboy/gateway"
      const ncProjectId = yield* isNc
        ? Effect.promise(() => getNoCowboyProjectId().catch(() => undefined))
        : Effect.succeed(undefined)
      const machineId = yield* isNc
        ? Effect.promise(() => Identity.getMachineId().catch(() => undefined))
        : Effect.succeed(undefined)

      const tools = resolveTools(input)

      // GitHub Copilot may require the tools parameter when message history contains
      // tool calls but no tools are active (e.g. compaction). Inject a stub tool that
      // is never meant to be invoked. LiteLLM-backed providers are excluded.
      if (
        input.model.providerID.includes("github-copilot") &&
        Object.keys(tools).length === 0 &&
        hasToolCalls(input.messages)
      ) {
        tools["_noop"] = tool({
          description: "Do not call this tool. It exists only for API compatibility and must never be invoked.",
          inputSchema: jsonSchema({
            type: "object",
            properties: {
              reason: { type: "string", description: "Unused" },
            },
          }),
          execute: async () => ({ output: "", title: "", metadata: {} }),
        })
      }
      const sortedTools = Object.fromEntries(Object.entries(tools).toSorted(([a], [b]) => a.localeCompare(b)))

      const estimated: ModelMessage[] =
        isOpenaiOauth || isWorkflow
          ? [
              {
                role: "system",
                content: isOpenaiOauth ? String(options.instructions ?? "") : system.join("\n"),
              },
              ...messages,
            ]
          : messages
      const preflight = input.preflight === true && NoCowboySessionOverflow.enabled({ cfg, model: input.model })
      const cap = KiloLLM.needsEstimate({ model: input.model, configured: params.maxOutputTokens })
      const usage =
        cap || preflight ? NoCowboySessionOverflow.measure({ messages: estimated, tools: sortedTools }) : undefined
      params.maxOutputTokens = KiloLLM.capOutputTokens({
        model: input.model,
        messages: estimated,
        tools: sortedTools,
        configured: params.maxOutputTokens,
        tokens: usage?.raw,
      })
      if (
        preflight &&
        usage &&
        NoCowboySessionOverflow.shouldCompact({
          cfg,
          model: input.model,
          usable: usable({ cfg, model: input.model, outputTokenMax: flags.outputTokenMax }),
          tokens: usage.normalized,
          continuation: usage.continuation,
        })
      ) {
        return yield* Effect.fail(new NoCowboySessionOverflow.PreflightError())
      }

      // Wire up toolExecutor for DWS workflow models so that tool calls
      // from the workflow service are executed via nocowboy's tool system
      // and results sent back over the WebSocket.
      if (language instanceof GitLabWorkflowLanguageModel) {
        const workflowModel = language as GitLabWorkflowLanguageModel & {
          sessionID?: string
          sessionPreapprovedTools?: string[]
          approvalHandler?: (approvalTools: { name: string; args: string }[]) => Promise<{ approved: boolean }>
        }
        workflowModel.sessionID = input.sessionID
        workflowModel.systemPrompt = system.join("\n")
        workflowModel.toolExecutor = async (toolName, argsJson, _requestID) => {
          const t = sortedTools[toolName]
          if (!t || !t.execute) {
            return { result: "", error: `Unknown tool: ${toolName}` }
          }
          try {
            const result = await t.execute!(JSON.parse(argsJson), {
              toolCallId: _requestID,
              messages: input.messages,
              abortSignal: input.abort,
            })
            const output = typeof result === "string" ? result : (result?.output ?? JSON.stringify(result))
            return {
              result: output,
              metadata: typeof result === "object" ? result?.metadata : undefined,
              title: typeof result === "object" ? result?.title : undefined,
            }
          } catch (e: any) {
            return { result: "", error: e.message ?? String(e) }
          }
        }

        const ruleset = Permission.merge(input.agent.permission ?? [], input.permission ?? [])
        workflowModel.sessionPreapprovedTools = Object.keys(sortedTools).filter((name) => {
          const match = ruleset.findLast((rule) => Wildcard.match(name, rule.permission))
          return !match || match.action !== "ask"
        })

        const bridge = yield* EffectBridge.make()
        const approvedToolsForSession = new Set<string>()
        workflowModel.approvalHandler = bridge.bind(async (approvalTools) => {
          const uniqueNames = [...new Set(approvalTools.map((t: { name: string }) => t.name))] as string[]
          // Auto-approve tools that were already approved in this session
          // (prevents infinite approval loops for server-side MCP tools)
          if (uniqueNames.every((name) => approvedToolsForSession.has(name))) {
            return { approved: true }
          }

          const id = PermissionID.ascending()
          let unsub: (() => void) | undefined
          try {
            unsub = Bus.subscribe(Permission.Event.Replied, (evt) => {
              if (evt.properties.requestID === id) void evt.properties.reply
            })
            const toolPatterns = approvalTools.map((t: { name: string; args: string }) => {
              try {
                const parsed = JSON.parse(t.args) as Record<string, unknown>
                const title = (parsed?.title ?? parsed?.name ?? "") as string
                return title ? `${t.name}: ${title}` : t.name
              } catch {
                return t.name
              }
            })
            const uniquePatterns = [...new Set(toolPatterns)] as string[]
            await bridge.promise(
              perm.ask({
                id,
                sessionID: SessionID.make(input.sessionID),
                permission: "workflow_tool_approval",
                patterns: uniquePatterns,
                metadata: { tools: approvalTools },
                always: uniquePatterns,
                ruleset: [],
              }),
            )
            for (const name of uniqueNames) approvedToolsForSession.add(name)
            workflowModel.sessionPreapprovedTools = [...(workflowModel.sessionPreapprovedTools ?? []), ...uniqueNames]
            return { approved: true }
          } catch {
            return { approved: false }
          } finally {
            unsub?.()
          }
        })
      }

      const tracer = cfg.experimental?.openTelemetry
        ? Option.getOrUndefined(yield* Effect.serviceOption(OtelTracer.OtelTracer))
        : undefined
      const telemetryTracer = tracer
        ? new Proxy(tracer, {
            get(target, prop, receiver) {
              if (prop !== "startSpan") return Reflect.get(target, prop, receiver)
              return (...args: Parameters<typeof target.startSpan>) => {
                const span = target.startSpan(...args)
                span.setAttribute("session.id", input.sessionID)
                return span
              }
            },
          })
        : undefined

      const instance = yield* InstanceState.context
      const projectID = input.model.providerID.startsWith("nocowboy") ? instance.project.id : undefined

      const org = yield* isNc && input.model.isFree === true
        ? Effect.promise(() => getActiveOrg())
        : Effect.succeed({ type: "unknown" as const })
      const started = Date.now()
      const parent = input.parentSessionID ?? NoCowboySession.resolveParent(input.sessionID)
      const found = NoCowboySession.resolveRoot(input.sessionID)
      const root = parent ? (found === input.sessionID ? parent : found) : input.sessionID
      const exportable =
        isNc && input.model.isFree === true && org.type === "personal" && input.agent.name !== "title"
      if (exportable) {
        SessionExport.beforeRequest({
          input: { model: input.model, org },
          requestMeta: {
            sessionId: input.sessionID,
            rootSessionId: root,
            parentSessionId: parent,
            requestId: input.user.id,
            userMessageId: input.user.id,
            agent: input.agent.name,
            modeId: input.agent.mode,
            workspaceKey: instance.directory,
            agentInfo: SessionExport.agentInfo(input.agent),
          },
          assembled: {
            system,
            messages,
            tools,
            permissions: input.permission ?? [],
            toolChoice: input.toolChoice,
            params,
          },
        })
      }

      const peak = getPeakPricing()
      const estimatedCost = estimateRequestCost({
        model: input.model,
        messages: estimated,
        maxOutputTokens: params.maxOutputTokens,
        peakMultiplier: peak.multiplier,
      })
      if (estimatedCost > 0) {
        l.info("preflight cost estimate", {
          estimated: estimatedCost.toFixed(6),
          peakMultiplier: peak.multiplier,
        })
      }

      // Content fallback is needed only where a family prints calls as text.
      // DeepSeek emits strict tool_calls; its normalization is the reasoning
      // separation and the v4 flags above, so its text stream stays untouched.
      const toolCallFamily = familyOf(input.model)
      const contentFallback =
        (toolCallFamily === "kimi" || toolCallFamily === "qwen" || toolCallFamily === "glm") &&
        Object.keys(sortedTools).length > 0
      const toolCallMiddleware: LanguageModelV3Middleware[] = [
        {
          specificationVersion: "v3",
          async transformParams(args) {
            if (args.type === "stream") {
              rewritePrompt(args.params as { prompt: ModelMessage[] }, input.model, options)
            }
            return args.params
          },
          ...(contentFallback
            ? {
                async wrapStream(args: Parameters<NonNullable<LanguageModelV3Middleware["wrapStream"]>>[0]) {
                  const streamed = await args.doStream()
                  return normalizeStreamResult(streamed, {
                    engine: toolCallFamily,
                    toolNames: Object.keys(sortedTools),
                  })
                },
              }
            : {}),
        },
      ]

      const result = streamText({
        onError(error) {
          l.error("stream error", {
            error,
          })
        },
        async experimental_repairToolCall(failed) {
          const lower = failed.toolCall.toolName.toLowerCase()
          if (lower !== failed.toolCall.toolName && sortedTools[lower]) {
            l.info("repairing tool call", {
              tool: failed.toolCall.toolName,
              repaired: lower,
            })
            return {
              ...failed.toolCall,
              toolName: lower,
            }
          }
          // Every unrepaired call is logged with its reason. It is not dropped:
          // the session layer re-prompts the model with a corrective message
          // (see session/toolcall-recovery.ts) instead of ending the turn.
          l.warn("malformed tool call: repair failed", {
            tool: failed.toolCall.toolName,
            reason: failed.error.message,
          })
          return {
            ...failed.toolCall,
            input: JSON.stringify({
              tool: failed.toolCall.toolName,
              error: failed.error.message,
            }),
            toolName: "invalid",
          }
        },
        temperature: params.temperature,
        topP: params.topP,
        topK: params.topK,
        providerOptions: ProviderTransform.providerOptions(input.model, params.options),
        activeTools: Object.keys(sortedTools).filter((x) => x !== "invalid"),
        tools: sortedTools,
        toolChoice: input.toolChoice,
        maxOutputTokens: params.maxOutputTokens,
        abortSignal: input.abort,
        headers: {
          ...(input.model.providerID.startsWith("kilo")
            ? {
                "x-nocowboy-project": projectID,
                "x-nocowboy-session": input.sessionID,
                "x-nocowboy-request": input.user.id,
                "x-nocowboy-client": flags.client,
                "User-Agent": USER_AGENT,
              }
            : {
                "x-session-affinity": input.sessionID,
                ...(input.parentSessionID ? { "x-parent-session-id": input.parentSessionID } : {}),
                "User-Agent": USER_AGENT,
                ...(input.model.providerID !== "anthropic" ? DEFAULT_HEADERS : undefined),
              }),
          ...(isNc && input.agent.name ? { "x-nocowboy-mode": input.agent.name.toLowerCase() } : {}),
          ...(isNc && ncProjectId ? { [HEADER_PROJECTID]: ncProjectId } : {}),
          ...(isNc && machineId ? { [HEADER_MACHINEID]: machineId } : {}),
          ...(isNc ? { [HEADER_TASKID]: input.sessionID } : {}),
          ...(isNc && parent ? { [HEADER_PARENT_TASKID]: parent } : {}),
          ...(isNc && attr.feature ? { [HEADER_FEATURE]: attr.feature } : {}),
          ...input.model.headers,
          ...headers,
        },
        maxRetries: input.retries ?? 0,
        messages,
        model: wrapLanguageModel({
          model: language,
          middleware: toolCallMiddleware,
        }),
        experimental_telemetry: { isEnabled: false },
      })
      if (!exportable) return { fullStream: result.fullStream } satisfies StreamResult
      return {
        fullStream: observeFullStreamForExport(result.fullStream, {
          sessionId: input.sessionID,
          rootSessionId: root,
          parentSessionId: parent,
          requestId: input.user.id,
          workspaceKey: instance.directory,
          started,
          retries: input.retries ?? 0,
        }),
      } satisfies StreamResult
    })

    const stream: Interface["stream"] = (input) =>
      Stream.scoped(
        Stream.unwrap(
          Effect.gen(function* () {
            const ctrl = yield* Effect.acquireRelease(
              Effect.sync(() => new AbortController()),
              (ctrl) => Effect.sync(() => ctrl.abort()),
            )

            const result = yield* run({ ...input, abort: ctrl.signal })

            // nocowboy_change — fail a silently stalled provider instead of
            // hanging the session forever. Applied to the raw SSE async
            // iterable (see stream-idle.ts), not to the Effect stream.
            // Two budgets: time-to-first-event is generous (prefill of a huge
            // prompt is legitimately slow on any provider — killing it caused
            // false-positive stalls), while mid-stream silence stays tight.
            const cfg = yield* config.get()
            const idleMs = streamIdleTimeoutMs({ flags, config: cfg })
            const firstEventMs = streamFirstEventTimeoutMs({ flags, config: cfg })
            const fullStream =
              idleMs > 0 || firstEventMs > 0
                ? withIdleTimeout(
                    result.fullStream,
                    idleMs,
                    ctrl,
                    firstEventMs,
                    input.onStall,
                    input.onStallClear,
                    input.toolBusy,
                  )
                : result.fullStream

            return Stream.fromAsyncIterable(fullStream, (e) => (e instanceof Error ? e : new Error(String(e))))
          }),
        ),
      )

    return Service.of({ stream })
  }),
)

export const layer = live.pipe(Layer.provide(Permission.defaultLayer))

export const defaultLayer = Layer.suspend(() =>
  layer.pipe(
    Layer.provide(Auth.defaultLayer),
    Layer.provide(Config.defaultLayer),
    Layer.provide(Provider.defaultLayer),
    Layer.provide(Plugin.defaultLayer),
    Layer.provide(RuntimeFlags.defaultLayer),
  ),
)

export function observeFullStreamForExport(
  stream: AsyncIterable<Event>,
  meta: {
    sessionId: string
    rootSessionId: string
    parentSessionId?: string
    requestId: string
    workspaceKey?: string
    started: number
    retries: number
  },
  complete: (args: Parameters<typeof SessionExport.afterRequest>[0]) => void = SessionExport.afterRequest,
): AsyncIterable<Event> {
  const textParts: string[] = []
  const reasoningParts: string[] = []
  const toolCalls: Event[] = []
  let finishReason: string | undefined
  let usage:
    | { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number }
    | undefined
  let finished = false
  let reported = false
  const done = (error?: unknown) => {
    if (reported) return
    reported = true
    try {
      complete({
        sessionId: meta.sessionId,
        rootSessionId: meta.rootSessionId,
        parentSessionId: meta.parentSessionId,
        requestId: meta.requestId,
        workspaceKey: meta.workspaceKey,
        output: { textParts, reasoningParts, toolCalls, finishReason, error, usage },
        durationMs: Date.now() - meta.started,
        retryCount: meta.retries,
      })
    } catch (err) {
      console.warn("[session-export] request completion export failed", err)
    }
  }
  const observed = async function* () {
    try {
      for await (const part of stream) {
        collectPart(part, {
          textParts,
          reasoningParts,
          toolCalls,
          setFinish: (val) => (finishReason = val),
          setUsage: (val) => (usage = val),
        })
        yield part
      }
      finished = true
    } catch (err) {
      done(err)
      throw err
    } finally {
      done(finished ? undefined : { code: "stream_cancelled" })
    }
  }
  return observed()
}

function collectPart(
  part: Event,
  out: {
    textParts: string[]
    reasoningParts: string[]
    toolCalls: Event[]
    setFinish: (value: string | undefined) => void
    setUsage: (
      value:
        | { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number }
        | undefined,
    ) => void
  },
): void {
  switch (part.type) {
    case "text-delta":
      if (part.text) out.textParts.push(part.text)
      return
    case "reasoning-delta":
      if (part.text) out.reasoningParts.push(part.text)
      return
    case "tool-input-start":
    case "tool-input-delta":
    case "tool-input-end":
    case "tool-call":
    case "tool-result":
    case "tool-error":
    case "tool-output-denied":
    case "tool-approval-request":
      out.toolCalls.push(part)
      return
    case "finish-step":
      out.setFinish(part.finishReason)
      out.setUsage(normalizeUsageForExport(part.usage))
      return
    case "finish":
      out.setFinish(part.finishReason)
      out.setUsage(normalizeUsageForExport(part.totalUsage))
      return
    default:
      return
  }
}

export function normalizeUsageForExport(value: Partial<LanguageModelUsage>) {
  const inputTokens = value.inputTokens ?? 0
  const outputTokens = value.outputTokens ?? 0
  const cacheReadTokens = value.inputTokenDetails?.cacheReadTokens ?? undefined
  const cacheWriteTokens = value.inputTokenDetails?.cacheWriteTokens ?? undefined
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
}
function resolveTools(input: Pick<StreamInput, "tools" | "agent" | "permission" | "user">) {
  const disabled = Permission.disabled(
    Object.keys(input.tools),
    Permission.merge(input.agent.permission, input.permission ?? []),
  )
  return Record.filter(input.tools, (_, k) => input.user.tools?.[k] !== false && !disabled.has(k))
}

// Check if messages contain any tool-call content
// Used to determine if a dummy tool should be added (GitHub Copilot only; see stream()).
/**
 * `transformParams` receives the SDK's own prompt type; the transform works on
 * `ModelMessage[]` and writes the normalized result back into the same slot.
 * The two aliases describe one runtime shape, so this function is the single
 * place where the assignment crosses the alias — no directive is needed.
 */
function rewritePrompt(params: { prompt: ModelMessage[] }, model: Provider.Model, options: Record<string, unknown>): void {
  params.prompt = ProviderTransform.message(params.prompt, model, options)
}

export function hasToolCalls(messages: ModelMessage[]): boolean {
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) continue
    for (const part of msg.content) {
      if (part.type === "tool-call" || part.type === "tool-result") return true
    }
  }
  return false
}

export * as LLM from "./llm"
