import type { CancelNotification, PromptRequest } from "@agentclientprotocol/sdk"
import { type PromptResponse, type Usage } from "@agentclientprotocol/sdk"
import type { AssistantMessage } from "@nocowboy/sdk/v2"
import { ACPRuntime } from "../runtime"
import { sendUsageUpdate } from "./context-usage"
import { log } from "./log"
import { defaultModel } from "./model"
import { commandOf, toPromptParts, type PromptPart } from "./prompt-parts"
import type { AgentState } from "./state"

type ModelRef = Awaited<ReturnType<typeof defaultModel>>

/** What a prompt run needs once the session, model and agent are resolved. */
interface PromptTarget {
  sessionID: string
  directory: string
  model: ModelRef
  agent: string
}

/** One user prompt: resolve the model, stream the reply parts, apply edits. */
export async function prompt(state: AgentState, params: PromptRequest): Promise<PromptResponse> {
  const session = state.sessionManager.get(params.sessionId)
  const directory = session.cwd
  const model = await sessionModel(state, session.id, directory)
  const agent = session.modeId ?? (await ACPRuntime.defaultAgentInfo(directory)).name
  const parts = toPromptParts(params.prompt)
  log.info("parts", { parts })

  const target = { sessionID: params.sessionId, directory, model, agent }
  const cmd = commandOf(parts)
  if (!cmd) return runPrompt(state, target, parts)

  const command = await findCommand(state, directory, cmd.name)
  if (command) return runCommand(state, target, command.name, cmd.args)
  if (cmd.name === "compact") await compact(state, target)
  await sendUsageUpdate(state.connection, state.sdk, target.sessionID, directory)
  return { stopReason: "end_turn", _meta: {} }
}

/** The session's model, stored on first use so later turns reuse the same one. */
async function sessionModel(state: AgentState, sessionID: string, directory: string): Promise<ModelRef> {
  const current = state.sessionManager.get(sessionID).model
  if (current) return current
  const model = await defaultModel(state.config, directory)
  state.sessionManager.setModel(sessionID, model)
  return model
}

async function runPrompt(state: AgentState, target: PromptTarget, parts: PromptPart[]): Promise<PromptResponse> {
  const response = await state.sdk.session.prompt({
    sessionID: target.sessionID,
    model: { providerID: target.model.providerID, modelID: target.model.modelID },
    variant: state.sessionManager.getVariant(target.sessionID),
    parts,
    agent: target.agent,
    directory: target.directory,
  })
  await sendUsageUpdate(state.connection, state.sdk, target.sessionID, target.directory)
  return { stopReason: "end_turn", usage: usageOf(response.data?.info), _meta: {} }
}

async function findCommand(state: AgentState, directory: string, name: string) {
  return state.config.sdk.command
    .list({ directory }, { throwOnError: true })
    .then((x) => x.data!.find((c) => c.name === name))
}

async function runCommand(
  state: AgentState,
  target: PromptTarget,
  name: string,
  args: string,
): Promise<PromptResponse> {
  const response = await state.sdk.session.command({
    sessionID: target.sessionID,
    command: name,
    arguments: args,
    model: target.model.providerID + "/" + target.model.modelID,
    agent: target.agent,
    directory: target.directory,
  })
  await sendUsageUpdate(state.connection, state.sdk, target.sessionID, target.directory)
  return { stopReason: "end_turn", usage: usageOf(response.data?.info), _meta: {} }
}

async function compact(state: AgentState, target: PromptTarget) {
  await state.config.sdk.session.summarize(
    {
      sessionID: target.sessionID,
      directory: target.directory,
      providerID: target.model.providerID,
      modelID: target.model.modelID,
    },
    { throwOnError: true },
  )
}

function usageOf(msg: AssistantMessage | undefined): Usage | undefined {
  if (!msg) return
  return {
    totalTokens:
      msg.tokens.input +
      msg.tokens.output +
      msg.tokens.reasoning +
      (msg.tokens.cache?.read ?? 0) +
      (msg.tokens.cache?.write ?? 0),
    inputTokens: msg.tokens.input,
    outputTokens: msg.tokens.output,
    thoughtTokens: msg.tokens.reasoning || undefined,
    cachedReadTokens: msg.tokens.cache?.read || undefined,
    cachedWriteTokens: msg.tokens.cache?.write || undefined,
  }
}

export async function cancel(state: AgentState, params: CancelNotification) {
  const session = state.sessionManager.get(params.sessionId)
  await state.config.sdk.session.abort(
    {
      sessionID: params.sessionId,
      directory: session.cwd,
    },
    { throwOnError: true },
  )
}
