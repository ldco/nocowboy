import {
  RequestError,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type SetSessionModeRequest,
  type SetSessionModeResponse,
  type SetSessionModelRequest,
} from "@agentclientprotocol/sdk"
import { ACPRuntime } from "../runtime"
import {
  buildAvailableModels,
  buildConfigOptions,
  buildVariantMeta,
  formatModelIdWithVariant,
  modelVariantsFromProviders,
  parseModelSelection,
  sortProvidersByName,
} from "./model-options"
import { defaultModel } from "./model"
import type { AgentState } from "./state"
import type { ModeOption } from "./types"

/** Modes and model selection: the config options an ACP client renders. */
export async function loadAvailableModes(state: AgentState, directory: string): Promise<ModeOption[]> {
  const agents = await state.config.sdk.app
    .agents(
      {
        directory,
      },
      { throwOnError: true },
    )
    .then((resp) => resp.data!)

  return agents
    .filter((agent) => agent.mode !== "subagent" && !agent.hidden)
    .map((agent) => ({
      id: agent.name,
      name: agent.name,
      description: agent.description,
    }))
}

export async function resolveModeState(state: AgentState, 
  directory: string,
  sessionId: string,
): Promise<{ availableModes: ModeOption[]; currentModeId?: string }> {
  const availableModes = await loadAvailableModes(state, directory)
  const storedModeId = state.sessionManager.get(sessionId).modeId
  if (storedModeId && availableModes.some((mode) => mode.id === storedModeId)) {
    return { availableModes, currentModeId: storedModeId }
  }

  const currentModeId = await (async () => {
    if (!availableModes.length) return undefined
    const defaultAgent = await ACPRuntime.defaultAgentInfo(directory)
    const resolvedModeId = availableModes.find((mode) => mode.name === defaultAgent.name)?.id ?? availableModes[0].id
    state.sessionManager.setMode(sessionId, resolvedModeId)
    return resolvedModeId
  })()

  return { availableModes, currentModeId }
}

export async function unstable_setSessionModel(state: AgentState, params: SetSessionModelRequest) {
  const session = state.sessionManager.get(params.sessionId)
  const providers = await state.sdk.config
    .providers({ directory: session.cwd }, { throwOnError: true })
    .then((x) => x.data!.providers)

  const selection = parseModelSelection(params.modelId, providers)
  state.sessionManager.setModel(session.id, selection.model)
  state.sessionManager.setVariant(session.id, selection.variant)

  const entries = sortProvidersByName(providers)
  const availableVariants = modelVariantsFromProviders(entries, selection.model)
  const modeState = await resolveModeState(state, session.cwd, session.id)
  const modes = modeState.currentModeId
    ? { availableModes: modeState.availableModes, currentModeId: modeState.currentModeId }
    : undefined

  await state.connection.sessionUpdate({
    sessionId: session.id,
    update: {
      sessionUpdate: "config_option_update",
      configOptions: buildConfigOptions({
        currentModelId: formatModelIdWithVariant(selection.model, selection.variant, availableVariants, false),
        availableModels: buildAvailableModels(entries),
        currentVariant: selection.variant,
        availableVariants,
        modes,
      }),
    },
  })

  return {
    _meta: buildVariantMeta({
      model: selection.model,
      variant: selection.variant,
      availableVariants,
    }),
  }
}

export async function setSessionMode(state: AgentState, params: SetSessionModeRequest): Promise<SetSessionModeResponse | void> {
  const session = state.sessionManager.get(params.sessionId)
  const availableModes = await loadAvailableModes(state, session.cwd)
  if (!availableModes.some((mode) => mode.id === params.modeId)) {
    throw new Error(`Agent not found: ${params.modeId}`)
  }
  state.sessionManager.setMode(params.sessionId, params.modeId)
}

export async function setSessionConfigOption(state: AgentState, params: SetSessionConfigOptionRequest): Promise<SetSessionConfigOptionResponse> {
  const session = state.sessionManager.get(params.sessionId)
  const providers = await state.sdk.config
    .providers({ directory: session.cwd }, { throwOnError: true })
    .then((x) => x.data!.providers)
  const entries = sortProvidersByName(providers)

  if (params.configId === "model") {
    if (typeof params.value !== "string") throw RequestError.invalidParams("model value must be a string")
    const selection = parseModelSelection(params.value, providers)
    state.sessionManager.setModel(session.id, selection.model)
    state.sessionManager.setVariant(session.id, selection.variant)
  } else if (params.configId === "effort") {
    if (typeof params.value !== "string") throw RequestError.invalidParams("effort value must be a string")
    const current = session.model ?? (await defaultModel(state.config, session.cwd))
    const availableVariants = modelVariantsFromProviders(entries, current)
    if (!availableVariants.includes(params.value)) {
      throw RequestError.invalidParams(JSON.stringify({ error: `Effort not found: ${params.value}` }))
    }
    state.sessionManager.setVariant(session.id, params.value)
  } else if (params.configId === "mode") {
    if (typeof params.value !== "string") throw RequestError.invalidParams("mode value must be a string")
    const availableModes = await loadAvailableModes(state, session.cwd)
    if (!availableModes.some((mode) => mode.id === params.value)) {
      throw RequestError.invalidParams(JSON.stringify({ error: `Mode not found: ${params.value}` }))
    }
    state.sessionManager.setMode(session.id, params.value)
  } else {
    throw RequestError.invalidParams(JSON.stringify({ error: `Unknown config option: ${params.configId}` }))
  }

  const updatedSession = state.sessionManager.get(session.id)
  const model = updatedSession.model ?? (await defaultModel(state.config, session.cwd))
  const availableVariants = modelVariantsFromProviders(entries, model)
  const currentModelId = formatModelIdWithVariant(model, updatedSession.variant, availableVariants, false)
  const availableModels = buildAvailableModels(entries)
  const modeState = await resolveModeState(state, session.cwd, session.id)
  const modes = modeState.currentModeId
    ? { availableModes: modeState.availableModes, currentModeId: modeState.currentModeId }
    : undefined

  return {
    configOptions: buildConfigOptions({
      currentModelId,
      availableModels,
      currentVariant: updatedSession.variant,
      availableVariants,
      modes,
    }),
  }
}
