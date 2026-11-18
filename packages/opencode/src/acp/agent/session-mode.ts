import type { LoadSessionRequest } from "@agentclientprotocol/sdk"
import { ConfigMCP } from "@/config/mcp"
import { log } from "./log"
import { defaultModel } from "./model"
import {
  buildAvailableModels,
  buildConfigOptions,
  buildVariantMeta,
  formatModelIdWithVariant,
  modelVariantsFromProviders,
  sortProvidersByName,
} from "./model-options"
import { resolveModeState } from "./mode"
import type { AgentState } from "./state"

/** Everything the client needs to render a loaded session: model, modes, commands. */
export async function loadSessionMode(state: AgentState, params: LoadSessionRequest) {
  const directory = params.cwd
  const sessionId = params.sessionId
  const model = state.sessionManager.get(sessionId).model ?? (await defaultModel(state.config, directory))

  const selection = await modelSelection(state, directory, sessionId, model)
  const modeState = await resolveModeState(state, directory, sessionId)
  const modes = modeState.currentModeId
    ? { availableModes: modeState.availableModes, currentModeId: modeState.currentModeId }
    : undefined

  await applyMcpServers(state, directory, params.mcpServers)
  await advertiseCommands(state, directory, sessionId)

  const currentModelId = formatModelIdWithVariant(model, selection.variant, selection.variants, false)
  return {
    sessionId,
    models: { currentModelId, availableModels: selection.models },
    modes,
    configOptions: buildConfigOptions({
      currentModelId,
      availableModels: selection.models,
      currentVariant: selection.variant,
      availableVariants: selection.variants,
      modes,
    }),
    _meta: buildVariantMeta({
      model,
      variant: state.sessionManager.getVariant(sessionId),
      availableVariants: selection.variants,
    }),
  }
}

/** Providers, models and the variant list for one session's current model. */
async function modelSelection(
  state: AgentState,
  directory: string,
  sessionId: string,
  model: Awaited<ReturnType<typeof defaultModel>>,
) {
  const providers = await state.sdk.config.providers({ directory }).then((x) => x.data!.providers)
  const entries = sortProvidersByName(providers)
  const variants = modelVariantsFromProviders(entries, model)
  const variant = state.sessionManager.getVariant(sessionId)
  if (variant && !variants.includes(variant)) {
    state.sessionManager.setVariant(sessionId, undefined)
  }
  return { variant, variants, models: buildAvailableModels(entries) }
}

/** Register the MCP servers the client asked for; a failed one is logged, not fatal. */
async function applyMcpServers(
  state: AgentState,
  directory: string,
  servers: LoadSessionRequest["mcpServers"],
) {
  const mcpServers: Record<string, ConfigMCP.Info> = {}
  for (const server of servers) {
    if ("type" in server) {
      mcpServers[server.name] = {
        url: server.url,
        headers: headersOf(server.headers),
        type: "remote",
      }
    } else {
      mcpServers[server.name] = {
        type: "local",
        command: [server.command, ...server.args],
        environment: headersOf(server.env),
      }
    }
  }

  await Promise.all(
    Object.entries(mcpServers).map(async ([key, mcp]) => {
      await state.sdk.mcp
        .add({ directory, name: key, config: mcp }, { throwOnError: true })
        .catch((error) => {
          log.error("failed to add mcp server", { name: key, error })
        })
    }),
  )
}

function headersOf(pairs: Array<{ name: string; value: string }>): Record<string, string> {
  return pairs.reduce<Record<string, string>>((acc, { name, value }) => {
    acc[name] = value
    return acc
  }, {})
}

/** Tell the editor which slash commands exist; `compact` is always offered. */
async function advertiseCommands(state: AgentState, directory: string, sessionId: string) {
  const commands = await state.config.sdk.command
    .list({ directory }, { throwOnError: true })
    .then((resp) => resp.data!)

  const availableCommands = commands.map((command) => ({
    name: command.name,
    description: command.description ?? "",
  }))
  if (!availableCommands.some((c) => c.name === "compact")) {
    availableCommands.push({ name: "compact", description: "compact the session" })
  }

  setTimeout(() => {
    void state.connection.sessionUpdate({
      sessionId,
      update: {
        sessionUpdate: "available_commands_update",
        availableCommands,
      },
    })
  }, 0)
}
