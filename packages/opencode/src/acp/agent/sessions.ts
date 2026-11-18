import {
  type AuthMethod,
  type InitializeRequest,
  type InitializeResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type LoadSessionRequest,
  type NewSessionRequest,
  type SessionInfo,
} from "@agentclientprotocol/sdk"
import { InstallationVersion } from "@nocowboy/core/installation/version"
import { sendUsageUpdate } from "./context-usage"
import { rethrowAuthError } from "./acp-error"
import { log } from "./log"
import { loadSessionMessages, processMessage, restoreSessionStateFromMessages } from "./messages"
import { loadSessionMode } from "./session-mode"
import { defaultModel } from "./model"
import type { AgentState } from "./state"

/** Session lifecycle: create, load, list. Fork/resume/close live in sessions-lifecycle. */
export async function initialize(state: AgentState, params: InitializeRequest): Promise<InitializeResponse> {
  log.info("initialize", { protocolVersion: params.protocolVersion })

  const authMethod: AuthMethod = {
    description: "Run `nocowboy auth login` in the terminal",
    name: "Login with NoCowboy",
    id: "nocowboy-login",
  }

  // If client supports terminal-auth capability, use that instead.
  if (params.clientCapabilities?._meta?.["terminal-auth"] === true) {
    authMethod._meta = {
      "terminal-auth": {
        command: "nocowboy",
        args: ["auth", "login"],
        label: "NoCowboy Login",
      },
    }
  }

  return {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      mcpCapabilities: {
        http: true,
        sse: true,
      },
      promptCapabilities: {
        embeddedContext: true,
        image: true,
      },
      sessionCapabilities: {
        close: {},
        fork: {},
        list: {},
        resume: {},
      },
    },
    authMethods: [authMethod],
    agentInfo: {
      name: "NoCowboy",
      version: InstallationVersion,
    },
  }
}

export async function newSession(state: AgentState, params: NewSessionRequest) {
  const directory = params.cwd
  try {
    const model = await defaultModel(state.config, directory)

    // Store ACP session state
    const created = await state.sessionManager.create(params.cwd, params.mcpServers, model)
    const sessionId = created.id

    log.info("creating_session", { sessionId, mcpServers: params.mcpServers.length })

    const load = await loadSessionMode(state, {
      cwd: directory,
      mcpServers: params.mcpServers,
      sessionId,
    })

    return {
      sessionId,
      configOptions: load.configOptions,
      models: load.models,
      modes: load.modes,
      _meta: load._meta,
    }
  } catch (e) {
    rethrowAuthError(state, e)
  }
}

export async function loadSession(state: AgentState, params: LoadSessionRequest) {
  const directory = params.cwd
  const sessionId = params.sessionId

  try {
    const model = await defaultModel(state.config, directory)

    // Store ACP session state
    await state.sessionManager.load(sessionId, params.cwd, params.mcpServers, model)

    const messages = await loadSessionMessages(state, directory, sessionId)
    restoreSessionStateFromMessages(state, sessionId, messages)

    log.info("load_session", { sessionId, mcpServers: params.mcpServers.length })

    const result = await loadSessionMode(state, {
      cwd: directory,
      mcpServers: params.mcpServers,
      sessionId,
    })

    for (const msg of messages ?? []) {
      log.debug("replay message", msg)
      await processMessage(state, msg)
    }

    await sendUsageUpdate(state.connection, state.sdk, sessionId, directory)

    return result
  } catch (e) {
    rethrowAuthError(state, e)
  }
}

export async function listSessions(state: AgentState, params: ListSessionsRequest): Promise<ListSessionsResponse> {
  try {
    const cursor = params.cursor ? Number(params.cursor) : undefined
    const limit = 100

    const sessions = await state.sdk.session
      .list(
        {
          directory: params.cwd ?? undefined,
          roots: true,
        },
        { throwOnError: true },
      )
      .then((x) => x.data ?? [])

    const sorted = sessions.toSorted((a, b) => b.time.updated - a.time.updated)
    const filtered = cursor ? sorted.filter((s) => s.time.updated < cursor) : sorted
    const page = filtered.slice(0, limit)

    const entries: SessionInfo[] = page.map((session) => ({
      sessionId: session.id,
      cwd: session.directory,
      title: session.title,
      updatedAt: new Date(session.time.updated).toISOString(),
    }))

    const last = page[page.length - 1]
    const next = filtered.length > limit && last ? String(last.time.updated) : undefined

    const response: ListSessionsResponse = {
      sessions: entries,
    }
    if (next) response.nextCursor = next
    return response
  } catch (e) {
    rethrowAuthError(state, e)
  }
}
