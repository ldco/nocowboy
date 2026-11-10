import type {
  Message,
  Agent,
  Provider,
  Session,
  Part,
  Config,
  Todo,
  Command,
  PermissionRequest,
  QuestionRequest,
  SuggestionRequest,
  SessionNetworkWait,
  LspStatus,
  McpStatus,
  McpResource,
  FormatterStatus,
  SessionStatus,
  ProviderListResponse,
  ProviderAuthMethod,
  VcsInfo,
  BackgroundProcessInfo,
} from "@nocowboy/sdk/v2"
import { createStore, produce, reconcile } from "solid-js/store"
import { useProject } from "@tui/context/project"
import { useEvent } from "@tui/context/event"
import { mark as fdMark } from "@/nocowboy/diagnostics/fd-probe"
import { useSDK } from "@tui/context/sdk"
import { Binary } from "@nocowboy/core/util/binary"
import { createSimpleContext } from "./helper"
import type { Snapshot } from "@/snapshot"
import { useExit } from "./exit"
import { useArgs } from "./args"
import { batch, createEffect, on, onCleanup, onMount } from "solid-js"
import { handleSuggestionEvent } from "./suggestion-sync"
import { useToast } from "@tui/ui/toast"
import * as Log from "@nocowboy/core/util/log"
import { emptyConsoleState, type ConsoleState } from "@/config/console-state"
import type { IndexingStatus } from "@nocowboy/indexing/status"
import path from "path"
import { useKV } from "./kv"
import { aggregateFailures } from "./aggregate-failures"
import { PART_WINDOW_CHECK_BYTES, PART_WINDOW_MIN_MESSAGES, estimatePartBytes, isMessageTrimmed, planTrim, trimParts } from "./part-window"
import { MemoryGuard } from "@/nocowboy/memory-guard"
import { t } from "@tui/context/i18n"

export const { use: useSync, provider: SyncProvider } = createSimpleContext({
  name: "Sync",
  init: () => {
    const [store, setStore] = createStore<{
      status: "loading" | "partial" | "complete"
      provider: Provider[]
      provider_default: Record<string, string>
      provider_next: ProviderListResponse
      console_state: ConsoleState
      provider_auth: Record<string, ProviderAuthMethod[]>
      agent: Agent[]
      command: Command[]
      permission: {
        [sessionID: string]: PermissionRequest[]
      }
      question: {
        [sessionID: string]: QuestionRequest[]
      }
      suggestion: {
        [sessionID: string]: SuggestionRequest[]
      }
      network: {
        [sessionID: string]: SessionNetworkWait[]
      }
      config: Config
      globalConfig: Config
      session: Session[]
      session_status: {
        [sessionID: string]: SessionStatus
      }
      session_diff: {
        [sessionID: string]: Omit<Snapshot.FileDiff, "before" | "after">[]
      }
      todo: {
        [sessionID: string]: Todo[]
      }
      background_process: {
        [sessionID: string]: BackgroundProcessInfo[]
      }
      message: {
        [sessionID: string]: Message[]
      }
      part: {
        [messageID: string]: Part[]
      }
      // Bodies dropped from `part` by the retention window. A set entry means
      // "this message's history is on the server, not in memory"; the renderer
      // shows a load affordance and `parts.ensure` refetches it.
      trimmed: {
        [messageID: string]: true
      }
      lsp: LspStatus[]
      mcp: {
        [key: string]: McpStatus
      }
      mcp_resource: {
        [key: string]: McpResource
      }
      formatter: FormatterStatus[]
      vcs: VcsInfo | undefined
      indexing: IndexingStatus
      // nocowboy_change: live goal/autopilot state, pushed by the server's
      // "session.goal" bus event. Absent key means "no active goal".
      // `roadmap`/`stage`/`done`/`total` power the run indicator; `items` is the
      // remaining-work checklist the sidebar renders.
      goal: {
        [sessionID: string]:
          | {
              condition: string
              react: number
              maxTurns: number
              auto: boolean
              roadmap?: boolean
              preflight?: boolean
              stage?: string
              done?: number
              total?: number
              items?: { id: string; status: string }[]
            }
          | undefined
      }
    }>({
      provider_next: {
        all: [],
        default: {},
        connected: [],
        failed: [],
      },
      console_state: emptyConsoleState,
      provider_auth: {},
      config: {},
      globalConfig: {},
      status: "loading",
      agent: [],
      permission: {},
      question: {},
      suggestion: {},
      network: {},
      command: [],
      provider: [],
      provider_default: {},
      session: [],
      session_status: {},
      session_diff: {},
      todo: {},
      background_process: {},
      message: {},
      part: {},
      trimmed: {},
      lsp: [],
      mcp: {},
      mcp_resource: {},
      formatter: [],
      vcs: undefined,
      indexing: { state: "Disabled", message: t("indexing.disabled"), processedFiles: 0, totalFiles: 0, percent: 0 },
      goal: {},
    })

    const event = useEvent()
    const project = useProject()
    const sdk = useSDK()
    const toast = useToast()
    const kv = useKV()

    // ── Retention window ────────────────────────────────────────────────────
    // The store keeps every part a session ever produced; a long session then
    // holds thousands of live tool outputs and the harness scope has to kill
    // the process. `part-window` decides what the client may keep; the server
    // stays the source of truth and `parts.ensure` refetches a trimmed message.
    const pendingBytes = new Map<string, number>()
    const restoring = new Set<string>()

    function noteBytes(sessionID: string | undefined, bytes: number) {
      if (!sessionID || bytes <= 0) return
      const next = (pendingBytes.get(sessionID) ?? 0) + bytes
      if (next < PART_WINDOW_CHECK_BYTES) {
        pendingBytes.set(sessionID, next)
        return
      }
      pendingBytes.set(sessionID, 0)
      enforceWindow(sessionID)
    }

    function enforceWindow(sessionID: string) {
      const messages = store.message[sessionID]
      if (!messages || messages.length <= PART_WINDOW_MIN_MESSAGES) return
      const plan = planTrim({ messages, parts: store.part })
      if (plan.messageIDs.length === 0) return
      batch(() => {
        for (const messageID of plan.messageIDs) {
          const parts = store.part[messageID]
          if (!parts || isMessageTrimmed(parts)) continue
          setStore("part", messageID, reconcile(trimParts(parts)))
          setStore("trimmed", messageID, true)
        }
      })
      Log.Default.debug("trimmed message bodies", {
        sessionID,
        messages: plan.messageIDs.length,
        before: plan.before,
        after: plan.after,
      })
    }

    /**
     * Refetch one trimmed message from the server and put its bodies back.
     * Called by the renderer's load affordance; concurrent calls are deduped so
     * a row that is redrawn on every tick cannot stampede the server.
     */
    async function ensureParts(messageID: string) {
      if (!store.trimmed[messageID] || restoring.has(messageID)) return
      const sessionID = store.part[messageID]?.[0]?.sessionID
      if (!sessionID) return
      restoring.add(messageID)
      try {
        const result = await sdk.client.session.message({ sessionID, messageID })
        const parts = result.data?.parts
        if (!parts) return
        batch(() => {
          setStore("part", messageID, reconcile(parts))
          setStore(
            "trimmed",
            produce((draft) => {
              delete draft[messageID]
            }),
          )
        })
      } catch (error) {
        Log.Default.warn("failed to refetch trimmed message", {
          messageID,
          error: error instanceof Error ? error.message : String(error),
        })
      } finally {
        restoring.delete(messageID)
      }
    }

    /**
     * Pressure relief for the part store.
     *
     * Compaction already dropped these bodies on the server: a compacted tool
     * part carries `time.compacted`, and `message-v2` hides its output from the
     * model context. The copy in `store.part` is UI history that nothing reads,
     * and it is frequently the largest thing the process holds after a long
     * session. Dropping it is a projection like `enforceWindow`, not a deletion:
     * the message keeps its rows and `trimmed` marker, so the transcript offers
     * a refetch instead of rendering a silently empty body.
     *
     * Only messages that actually contain a compacted tool body are touched, so
     * the live turn and uncompacted history keep their output under pressure.
     */
    function releaseCompacted(): number {
      let released = 0
      batch(() => {
        for (const messageID of Object.keys(store.part)) {
          const parts = store.part[messageID]
          if (!parts || parts.length === 0) continue
          if (isMessageTrimmed(parts)) continue
          const compacted = parts.some(
            (part) => part.type === "tool" && part.state.status === "completed" && part.state.time.compacted !== undefined,
          )
          if (!compacted) continue
          setStore("part", messageID, reconcile(trimParts(parts)))
          setStore("trimmed", messageID, true)
          released++
        }
      })
      return released
    }

    function evict(sessionID: string) {
      // Collect child session IDs so we can evict them too.
      const children = store.session.filter((s) => s.parentID === sessionID).map((s) => s.id)
      setStore(
        produce((draft) => {
          const messages = draft.message[sessionID]
          if (messages) {
            for (const msg of messages) {
              delete draft.part[msg.id]
              delete draft.trimmed[msg.id]
            }
          }
          delete draft.message[sessionID]
          delete draft.session_diff[sessionID]
          delete draft.session_status[sessionID]
          delete draft.todo[sessionID]
          delete draft.background_process[sessionID]
          delete draft.permission[sessionID]
          delete draft.question[sessionID]
          delete draft.suggestion[sessionID]
          delete draft.network[sessionID]
          delete draft.goal[sessionID]
        }),
      )
      fullSyncedSessions.delete(sessionID)
      for (const child of children) evict(child)
    }

    // Strip summary.diffs from user messages — the TUI never reads them
    // and they can carry multi-MB before/after file content strings.
    function strip(msg: Message): Message {
      if (msg.role !== "user" || !msg.summary?.diffs) return msg
      return { ...msg, summary: { ...msg.summary, diffs: [] } } as Message
    }

    const fullSyncedSessions = new Set<string>()
    const deleted = new Set<string>()
    let syncedWorkspace = project.workspace.current()
    let vcsVersion = 0

    function sessionListQuery(): { scope?: "project"; path?: string } {
      if (!kv.get("session_directory_filter_enabled", true)) return { scope: "project" }
      if (!project.data.instance.path.worktree || !project.data.instance.path.directory) return { scope: "project" }
      return {
        path: path
          .relative(path.resolve(project.data.instance.path.worktree), project.data.instance.path.directory)
          .replaceAll("\\", "/"),
      }
    }

    function listSessions() {
      return sdk.client.session
        .list({ start: Date.now() - 30 * 24 * 60 * 60 * 1000, ...sessionListQuery() })
        .then((x) => (x.data ?? []).toSorted((a, b) => a.id.localeCompare(b.id)))
    }

    type SyncHandler = Parameters<typeof event.subscribe>[0]
    const applyEvent: SyncHandler = (event, { workspace }) => {
      // nocowboy_change: live autopilot/goal state. The bus event is emitted by
      // the server on every goal set/bump/clear, so the badge reflects the real
      // run instead of a client-side guess. (No generated SDK type yet — a full
      // SDK regen would type this case.)
      if ((event as { type: string }).type === "session.goal") {
        const props = (
          event as unknown as {
            properties: {
              sessionID: string
              goal: {
                condition: string
                react: number
                maxTurns: number
                auto: boolean
                roadmap?: boolean
                preflight?: boolean
                stage?: string
                done?: number
                total?: number
                items?: { id: string; status: string }[]
              } | null
            }
          }
        ).properties
        setStore(
          "goal",
          produce((draft) => {
            if (props.goal) draft[props.sessionID] = props.goal
            else delete draft[props.sessionID]
          }),
        )
        return
      }
      switch (event.type) {
        case "server.connected":
          // The event stream reconnected. A server restart drops every in-flight
          // run, so the last status this window saw can be a stale `busy`: refresh
          // it instead of leaving the spinner and the Esc hint stuck forever.
          void sdk.client.session
            .status({ workspace })
            .then((x) => setStore("session_status", reconcile(x.data ?? {})))
            .catch(() => {})
          break
        case "server.instance.disposed":
          deleted.clear()
          setStore("background_process", {})
          void bootstrap()
          break
        case "permission.replied": {
          const requests = store.permission[event.properties.sessionID]
          if (!requests) break
          const match = Binary.search(requests, event.properties.requestID, (r) => r.id)
          if (!match.found) break
          setStore(
            "permission",
            event.properties.sessionID,
            produce((draft) => {
              draft.splice(match.index, 1)
            }),
          )
          break
        }

        case "permission.asked": {
          const request = event.properties
          const requests = store.permission[request.sessionID]
          if (!requests) {
            setStore("permission", request.sessionID, [request])
            break
          }
          const match = Binary.search(requests, request.id, (r) => r.id)
          if (match.found) {
            setStore("permission", request.sessionID, match.index, reconcile(request))
            break
          }
          setStore(
            "permission",
            request.sessionID,
            produce((draft) => {
              draft.splice(match.index, 0, request)
            }),
          )
          break
        }

        case "question.replied":
        case "question.rejected": {
          const requests = store.question[event.properties.sessionID]
          if (!requests) break
          const match = Binary.search(requests, event.properties.requestID, (r) => r.id)
          if (!match.found) break
          setStore(
            "question",
            event.properties.sessionID,
            produce((draft) => {
              draft.splice(match.index, 1)
            }),
          )
          break
        }

        case "question.asked": {
          const request = event.properties
          const requests = store.question[request.sessionID]
          if (!requests) {
            setStore("question", request.sessionID, [request])
            break
          }
          const match = Binary.search(requests, request.id, (r) => r.id)
          if (match.found) {
            setStore("question", request.sessionID, match.index, reconcile(request))
            break
          }
          setStore(
            "question",
            request.sessionID,
            produce((draft) => {
              draft.splice(match.index, 0, request)
            }),
          )
          break
        }

        case "session.network.replied":
        case "session.network.rejected": {
          const requests = store.network[event.properties.sessionID]
          if (!requests) break
          const match = Binary.search(requests, event.properties.requestID, (r) => r.id)
          if (!match.found) break
          setStore(
            "network",
            event.properties.sessionID,
            produce((draft) => {
              draft.splice(match.index, 1)
            }),
          )
          break
        }

        case "suggestion.accepted":
        case "suggestion.dismissed":
        case "suggestion.shown": {
          handleSuggestionEvent(event, store, setStore)
          break
        }

        case "session.network.restored": {
          const requests = store.network[event.properties.sessionID]
          if (!requests) break
          const match = Binary.search(requests, event.properties.requestID, (r) => r.id)
          if (match.found) {
            setStore("network", event.properties.sessionID, match.index, "restored", true)
            setStore("network", event.properties.sessionID, match.index, "time", "restored", event.properties.time)
          }
          break
        }

        case "session.network.asked": {
          const request = event.properties
          const requests = store.network[request.sessionID]
          if (!requests) {
            setStore("network", request.sessionID, [request])
            break
          }
          const match = Binary.search(requests, request.id, (r) => r.id)
          if (match.found) {
            setStore("network", request.sessionID, match.index, reconcile(request))
            break
          }
          setStore(
            "network",
            request.sessionID,
            produce((draft) => {
              draft.splice(match.index, 0, request)
            }),
          )
          break
        }
        case "todo.updated":
          setStore("todo", event.properties.sessionID, event.properties.todos)
          break

        case "session.diff":
          setStore("session_diff", event.properties.sessionID, event.properties.diff)
          break

        case "session.status": {
          setStore("session_status", event.properties.sessionID, event.properties.status)
          break
        }

        case "background_process.updated": {
          const info = event.properties.info
          deleted.delete(info.id)
          const list = store.background_process[info.sessionID]
          if (!list) {
            setStore("background_process", info.sessionID, [info])
            break
          }
          const result = Binary.search(list, info.id, (item) => item.id)
          if (result.found) {
            setStore("background_process", info.sessionID, result.index, reconcile(info))
            break
          }
          setStore(
            "background_process",
            info.sessionID,
            produce((draft) => {
              draft.splice(result.index, 0, info)
            }),
          )
          break
        }

        case "background_process.deleted": {
          deleted.add(event.properties.processID)
          const list = store.background_process[event.properties.sessionID]
          if (!list) break
          const result = Binary.search(list, event.properties.processID, (item) => item.id)
          if (!result.found) break
          setStore(
            "background_process",
            event.properties.sessionID,
            produce((draft) => {
              draft.splice(result.index, 1)
            }),
          )
          break
        }

        case "message.part.delta": {
          const parts = store.part[event.properties.messageID]
          if (!parts) break
          const result = Binary.search(parts, event.properties.partID, (p) => p.id)
          if (!result.found) break
          setStore(
            "part",
            event.properties.messageID,
            produce((draft) => {
              const part = draft[result.index]
              const field = event.properties.field as keyof typeof part
              const existing = part[field] as string | undefined
              ;(part[field] as string) = (existing ?? "") + event.properties.delta
            }),
          )
          noteBytes(event.properties.sessionID, event.properties.delta.length * 2)
          break
        }

        case "lsp.updated": {
          const workspace = project.workspace.current()
          void sdk.client.lsp.status({ workspace }).then((x) => setStore("lsp", x.data ?? []))
          break
        }

        case "vcs.branch.updated": {
          if (workspace === project.workspace.current()) {
            vcsVersion += 1
            setStore("vcs", { branch: event.properties.branch })
          }
          break
        }

        case "global.config.updated": {
          sdk.client.global.config.get().then((x) => {
            if (x.data) setStore("globalConfig", reconcile(x.data))
          })
          sdk.client.config.get().then((x) => {
            if (x.data) setStore("config", reconcile(x.data))
          })
          break
        }
        case "indexing.status": {
          setStore("indexing", reconcile(event.properties.status))
          break
        }
      }
    }
    event.subscribe((event, metadata) => {
      fdMark("sync:handler:enter")
      try {
        applyEvent(event, metadata)
      } finally {
        fdMark("sync:handler:exit")
      }
    })

    event.sync((event) => {
      switch (event.name) {
        case "session.created.1": {
          const info = event.data.info
          const match = Binary.search(store.session, info.id, (s) => s.id)
          if (match.found) setStore("session", match.index, reconcile(info))
          if (!match.found) {
            setStore(
              "session",
              produce((draft) => {
                draft.splice(match.index, 0, info)
              }),
            )
          }
          break
        }
        case "session.updated.1": {
          const sid = event.data.sessionID
          const match = Binary.search(store.session, sid, (s) => s.id)
          if (!match.found) break
          setStore(
            "session",
            match.index,
            produce((draft) => {
              Object.assign(draft, event.data.info)
            }),
          )
          break
        }
        case "session.deleted.1": {
          const sid = event.data.sessionID
          const match = Binary.search(store.session, sid, (s) => s.id)
          if (match.found) {
            setStore(
              "session",
              produce((draft) => {
                draft.splice(match.index, 1)
              }),
            )
          }
          evict(sid)
          break
        }
        case "message.updated.1": {
          const info = strip(event.data.info)
          const messages = store.message[info.sessionID]
          if (!messages) {
            setStore("message", info.sessionID, [info])
            break
          }
          const match = Binary.search(messages, info.id, (m) => m.id)
          if (match.found) {
            setStore("message", info.sessionID, match.index, reconcile(info))
            break
          }
          setStore(
            "message",
            info.sessionID,
            produce((draft) => {
              draft.splice(match.index, 0, info)
            }),
          )
          const updated = store.message[info.sessionID]
          if (updated.length <= 100) break
          const oldest = updated[0]
          batch(() => {
            setStore(
              "message",
              info.sessionID,
              produce((draft) => {
                draft.shift()
              }),
            )
            setStore(
              "part",
              produce((draft) => {
                delete draft[oldest.id]
              }),
            )
          })
          break
        }
        case "message.removed.1": {
          const messages = store.message[event.data.sessionID]
          if (!messages) break
          const match = Binary.search(messages, event.data.messageID, (m) => m.id)
          if (!match.found) break
          setStore(
            "message",
            event.data.sessionID,
            produce((draft) => {
              draft.splice(match.index, 1)
            }),
          )
          setStore(
            "trimmed",
            produce((draft) => {
              delete draft[event.data.messageID]
            }),
          )
          break
        }
        case "message.part.updated.1": {
          const part = event.data.part
          const parts = store.part[part.messageID]
          if (!parts) {
            setStore("part", part.messageID, [part])
            noteBytes(part.sessionID, estimatePartBytes(part))
            break
          }
          const match = Binary.search(parts, part.id, (p) => p.id)
          if (match.found) {
            setStore("part", part.messageID, match.index, reconcile(part))
            noteBytes(part.sessionID, estimatePartBytes(part))
            break
          }
          setStore(
            "part",
            part.messageID,
            produce((draft) => {
              draft.splice(match.index, 0, part)
            }),
          )
          noteBytes(part.sessionID, estimatePartBytes(part))
          break
        }
        case "message.part.removed.1": {
          const parts = store.part[event.data.messageID]
          if (!parts) break
          const match = Binary.search(parts, event.data.partID, (p) => p.id)
          if (!match.found) break
          setStore(
            "part",
            event.data.messageID,
            produce((draft) => {
              draft.splice(match.index, 1)
            }),
          )
          break
        }
      }
    })

    const exit = useExit()
    const args = useArgs()

    async function bootstrap(input: { fatal?: boolean } = {}) {
      const fatal = input.fatal ?? true
      const workspace = project.workspace.current()
      if (workspace !== syncedWorkspace) {
        fullSyncedSessions.clear()
        deleted.clear()
        setStore("background_process", {})
        syncedWorkspace = workspace
      }
      const projectPromise = project.sync()
      const sessionListPromise = projectPromise.then(() => listSessions())
      const version = vcsVersion

      // blocking - include session.list when continuing a session
      const providersPromise = sdk.client.config.providers({ workspace }, { throwOnError: true })
      // The startup list only needs provider identity (name, id, defaults,
      // connected/failed). Model details come from config.providers for the
      // providers that are actually usable; asking for them here made every
      // cold start ship ~9k model records through the worker RPC.
      const providerListPromise = sdk.client.provider.list({ workspace, models: "none" }, { throwOnError: true })
      const consoleStatePromise = sdk.client.experimental.console
        .get({ workspace }, { throwOnError: true })
        .then((x) => x.data)
        .catch(() => emptyConsoleState)
      const agentsPromise = sdk.client.app.agents({ workspace }, { throwOnError: true })
      const configPromise = sdk.client.config.get({ workspace }, { throwOnError: true })
      const globalConfigPromise = sdk.client.global.config.get({ throwOnError: true })
      const blockingRequests: { name: string; promise: Promise<unknown> }[] = [
        { name: "config.providers", promise: providersPromise },
        { name: "provider.list", promise: providerListPromise },
        { name: "app.agents", promise: agentsPromise },
        { name: "config.get", promise: configPromise },
        { name: "global.config", promise: globalConfigPromise },
        { name: "project.sync", promise: projectPromise },
        ...(args.continue ? [{ name: "session.list", promise: sessionListPromise }] : []),
      ]

      await Promise.allSettled(blockingRequests.map((r) => r.promise))
        .then((settled) => {
          // Surface every failed endpoint in one labeled message instead of
          // letting the first rejection drown its siblings as unhandled
          // rejections.
          const failure = aggregateFailures(blockingRequests.map((r, i) => ({ name: r.name, result: settled[i] })))
          if (failure) throw failure
        })
        .then(async () => {
          const providersResponse = providersPromise.then((x) => x.data!)
          const providerListResponse = providerListPromise.then((x) => x.data!)
          const consoleStateResponse = consoleStatePromise
          const agentsResponse = agentsPromise.then((x) => x.data ?? [])
          const configResponse = configPromise.then((x) => x.data!)
          const globalConfigResponse = globalConfigPromise.then((x) => x.data!)
          const sessionListResponse = args.continue ? sessionListPromise : undefined

          return Promise.all([
            providersResponse,
            providerListResponse,
            consoleStateResponse,
            agentsResponse,
            configResponse,
            globalConfigResponse,
            sessionListResponse,
          ]).then((responses) => {
            const providers = responses[0]
            const rawProviderList = responses[1]
            const consoleState = responses[2]
            const agents = responses[3]
            const config = responses[4]
            const globalConfig = responses[5]
            const sessions = responses[6]

            const rawAll = rawProviderList?.all
            const providerList = rawAll && {
              ...rawProviderList,
              all: rawAll.map((p) =>
                p.id === "kilo" ? { ...p, id: "nocowboy", name: "NoCowboy Gateway" as const } : p,
              ),
            }

            batch(() => {
              setStore("provider", reconcile(providers.providers))
              setStore("provider_default", reconcile(providers.default))
              setStore("provider_next", reconcile(providerList))
              setStore("console_state", reconcile(consoleState))
              setStore("agent", reconcile(agents))
              setStore("config", reconcile(config))
              setStore("globalConfig", reconcile(globalConfig))
              if (sessions !== undefined) setStore("session", reconcile(sessions))
            })
          })
        })
        .then(() => {
          if (store.status !== "complete") setStore("status", "partial")
          // non-blocking
          void Promise.all([
            ...(args.continue ? [] : [sessionListPromise.then((sessions) => setStore("session", reconcile(sessions)))]),
            consoleStatePromise.then((consoleState) => setStore("console_state", reconcile(consoleState))),
            sdk.client.command.list({ workspace }).then((x) => setStore("command", reconcile(x.data ?? []))),
            sdk.client.lsp.status({ workspace }).then((x) => setStore("lsp", reconcile(x.data ?? []))),
            sdk.client.mcp.status({ workspace }).then((x) => setStore("mcp", reconcile(x.data ?? {}))),
            sdk.client.experimental.resource
              .list({ workspace })
              .then((x) => setStore("mcp_resource", reconcile(x.data ?? {}))),
            sdk.client.formatter.status({ workspace }).then((x) => setStore("formatter", reconcile(x.data!))),
            (sdk.client.network?.list() ?? Promise.resolve({ data: [] })).then((x: any) => {
              const next: Record<string, SessionNetworkWait[]> = {}
              for (const item of x.data ?? []) {
                if (!next[item.sessionID]) next[item.sessionID] = []
                next[item.sessionID].push(item)
              }
              setStore("network", reconcile(next))
            }),
            sdk.client.backgroundProcess.list({ workspace }).then((x) => {
              const next: Record<string, BackgroundProcessInfo[]> = {}
              for (const item of x.data ?? []) {
                if (!next[item.sessionID]) next[item.sessionID] = []
                next[item.sessionID].push(item)
              }
              for (const list of Object.values(next)) list.sort((a, b) => a.id.localeCompare(b.id))
              setStore(
                "background_process",
                produce((draft) => {
                  for (const [sessionID, list] of Object.entries(next)) {
                    const items = new Map((draft[sessionID] ?? []).map((item) => [item.id, item]))
                    for (const item of list) {
                      if (deleted.has(item.id)) continue
                      const prev = items.get(item.id)
                      if (!prev || item.time.updated >= prev.time.updated) items.set(item.id, item)
                    }
                    const value = Array.from(items.values()).toSorted((a, b) => a.id.localeCompare(b.id))
                    if (value.length === 0) delete draft[sessionID]
                    else draft[sessionID] = value
                  }
                }),
              )
            }),
            sdk.client.session.status({ workspace }).then((x) => {
              setStore("session_status", reconcile(x.data ?? {}))
            }),
            sdk.client.provider.auth({ workspace }).then((x) => setStore("provider_auth", reconcile(x.data ?? {}))),
            sdk.client.vcs.get({ workspace }).then((x) => {
              if (version === vcsVersion && workspace === project.workspace.current()) {
                setStore("vcs", reconcile(x.data))
              }
            }),
            project.workspace.sync(),
            sdk.client.config
              .warnings()
              .then((x) => {
                const list = x.data ?? []
                if (list.length === 0) return
                const first = list[0]
                const suffix = list.length > 1 ? ` (and ${list.length - 1} more)` : ""
                toast.show({
                  title: "Config Warning",
                  message: first.message + suffix,
                  variant: "warning",
                  duration: 0,
                })
              })
              .catch(() => {}),
            sdk.client.indexing
              .status({ workspace })
              .then((x) => setStore("indexing", reconcile(x.data ?? store.indexing))),
          ]).then(() => {
            setStore("status", "complete")
          })
        })
        .catch(async (e) => {
          Log.Default.error("tui bootstrap failed", {
            error: e instanceof Error ? e.message : String(e),
            name: e instanceof Error ? e.name : undefined,
            stack: e instanceof Error ? e.stack : undefined,
          })
          if (fatal) {
            await exit(e)
          } else {
            throw e
          }
        })
    }

    onMount(() => {
      // The guard reports process-wide pressure; this store is one of the
      // owners of the bytes it is asking for. Subscribing once per Sync instance
      // (and unsubscribing with it) keeps a remount from stacking listeners.
      const stopPressure = MemoryGuard.subscribePressure(() => {
        const released = releaseCompacted()
        if (released > 0) Log.Default.warn("released compacted bodies under pressure", { messages: released })
      })
      onCleanup(stopPressure)
      void bootstrap()
    })

    createEffect(
      on(
        () => project.workspace.current(),
        () => {
          fullSyncedSessions.clear()
          void bootstrap()
        },
        { defer: true },
      ),
    )

    const result = {
      data: store,
      set: setStore,
      get status() {
        return store.status
      },
      get ready() {
        // return true
        if (process.env.NOCOWBOY_FAST_BOOT) return true
        return store.status !== "loading"
      },
      get path() {
        return project.instance.path()
      },
      session: {
        get(sessionID: string) {
          const match = Binary.search(store.session, sessionID, (s) => s.id)
          if (match.found) return store.session[match.index]
          return undefined
        },
        query() {
          return sessionListQuery()
        },
        async refresh() {
          const list = await listSessions()
          setStore("session", reconcile(list))
        },
        status(sessionID: string) {
          const session = result.session.get(sessionID)
          if (!session) return "idle"
          if (session.time.compacting) return "compacting"
          const messages = store.message[sessionID] ?? []
          const last = messages.at(-1)
          if (!last) return "idle"
          if (last.role === "user") return "working"
          return last.time.completed ? "idle" : "working"
        },
        async sync(sessionID: string) {
          if (!sessionID || !sessionID.startsWith("ses")) return
          if (fullSyncedSessions.has(sessionID)) return
          const [session, messages, todo, diff] = await Promise.all([
            sdk.client.session.get({ sessionID }, { throwOnError: true }),
            sdk.client.session.messages({ sessionID, limit: 100 }),
            sdk.client.session.todo({ sessionID }),
            sdk.client.session.diff({ sessionID }),
          ])
          setStore(
            produce((draft) => {
              const match = Binary.search(draft.session, sessionID, (s) => s.id)
              if (match.found) draft.session[match.index] = session.data!
              if (!match.found) draft.session.splice(match.index, 0, session.data!)
              draft.todo[sessionID] = todo.data ?? []
              const infos: (typeof draft.message)[string] = []
              for (const message of messages.data ?? []) {
                infos.push(strip(message.info))
                draft.part[message.info.id] = message.parts
              }
              draft.message[sessionID] = infos
              draft.session_diff[sessionID] = diff.data ?? []
            }),
          )
          fullSyncedSessions.add(sessionID)
          // A cold open can hydrate 100 messages of tool output at once.
          enforceWindow(sessionID)
        },
        evict,
      },
      parts: {
        ensure: ensureParts,
      },
      /**
       * Re-fetch agents + config. The agent list is otherwise a startup snapshot;
       * after a model assignment (or any external config edit) the settings view
       * must see the new `agent.<name>.model` without a full TUI restart.
       */
      async refreshAgents() {
        const workspace = project.workspace.current()
        const [agents, config, globalConfig] = await Promise.all([
          sdk.client.app.agents({ workspace }, { throwOnError: true }),
          sdk.client.config.get({ workspace }, { throwOnError: true }),
          sdk.client.global.config.get({ throwOnError: true }),
        ])
        batch(() => {
          setStore("agent", reconcile(agents.data ?? []))
          if (config.data) setStore("config", reconcile(config.data))
          if (globalConfig.data) setStore("globalConfig", reconcile(globalConfig.data))
        })
      },
      bootstrap,
    }
    return result
  },
})
