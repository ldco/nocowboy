import {
  type CloseSessionRequest,
  type CloseSessionResponse,
  type ForkSessionRequest,
  type ForkSessionResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
} from "@agentclientprotocol/sdk"
import { sendUsageUpdate } from "./context-usage"
import { rethrowAuthError } from "./acp-error"
import { log } from "./log"
import { loadSessionMessages, processMessage, restoreSessionStateFromMessages } from "./messages"
import { loadSessionMode } from "./session-mode"
import { defaultModel } from "./model"
import type { AgentState } from "./state"

export async function unstable_forkSession(
  state: AgentState,
  params: ForkSessionRequest,
): Promise<ForkSessionResponse> {
  const directory = params.cwd
  const mcpServers = params.mcpServers ?? []

  try {
    const model = await defaultModel(state.config, directory)

    const forked = await state.sdk.session
      .fork({ sessionID: params.sessionId, directory }, { throwOnError: true })
      .then((x) => x.data)

    if (!forked) {
      throw new Error("Fork session returned no data")
    }

    const sessionId = forked.id
    await state.sessionManager.load(sessionId, directory, mcpServers, model)

    const messages = await loadSessionMessages(state, directory, sessionId)
    restoreSessionStateFromMessages(state, sessionId, messages)

    log.info("fork_session", { sessionId, mcpServers: mcpServers.length })

    const mode = await loadSessionMode(state, { cwd: directory, mcpServers, sessionId })
    await replayMessages(state, messages)
    await sendUsageUpdate(state.connection, state.sdk, sessionId, directory)

    return mode
  } catch (e) {
    rethrowAuthError(state, e)
  }
}

export async function resumeSession(
  state: AgentState,
  params: ResumeSessionRequest,
): Promise<ResumeSessionResponse> {
  const directory = params.cwd
  const sessionId = params.sessionId
  const mcpServers = params.mcpServers ?? []

  try {
    const model = await defaultModel(state.config, directory)
    await state.sessionManager.load(sessionId, directory, mcpServers, model)

    const messages = await loadSessionMessages(state, directory, sessionId, 20)
    restoreSessionStateFromMessages(state, sessionId, messages)

    log.info("resume_session", { sessionId, mcpServers: mcpServers.length })

    const result = await loadSessionMode(state, { cwd: directory, mcpServers, sessionId })
    await sendUsageUpdate(state.connection, state.sdk, sessionId, directory)

    return result
  } catch (e) {
    rethrowAuthError(state, e)
  }
}

export async function closeSession(
  state: AgentState,
  params: CloseSessionRequest,
): Promise<CloseSessionResponse> {
  const session = state.sessionManager.remove(params.sessionId)
  if (!session) return {}

  await state.sdk.session
    .abort({ sessionID: params.sessionId, directory: session.cwd }, { throwOnError: true })
    .catch((error) => {
      log.error("failed to abort session while closing ACP session", { error, sessionID: params.sessionId })
    })

  state.permissionQueues.delete(params.sessionId)
  log.info("close_session", { sessionId: params.sessionId })
  return {}
}

/** Replay a loaded session's history into the editor. */
async function replayMessages(state: AgentState, messages: Awaited<ReturnType<typeof loadSessionMessages>>) {
  for (const msg of messages ?? []) {
    log.debug("replay message", msg)
    await processMessage(state, msg)
  }
}
