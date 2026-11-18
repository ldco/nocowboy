// GitLab Duo: discovery of the models a self-hosted instance exposes.

import os from "os"
import { Effect } from "effect"
import { InstallationVersion } from "@nocowboy/core/installation/version"
import { InstanceState } from "@/effect/instance-state"
import { ModelID, ProviderID } from "../schema"
import type { Model } from "../info"
import { log } from "../helpers"
import type { CustomDep, CustomLoader } from "../types"
import type { Info } from "../info"

/** What the GitLab SDK and its discovery call need at runtime. */
type Runtime = {
  instanceUrl: string
  token: string | undefined
  aiGatewayHeaders: Record<string, string>
  featureFlags: Record<string, boolean>
}

/** Resolve the instance url, credentials and per-instance SDK options. */
function* gitlabRuntime(dep: CustomDep, input: Info, version: string) {
  const instanceUrl = (yield* dep.get("GITLAB_INSTANCE_URL")) || "https://gitlab.com"
  const auth = yield* dep.auth(input.id)
  const apiKey = yield* Effect.sync(() => {
    if (auth?.type === "oauth") return auth.access
    if (auth?.type === "api") return auth.key
    return undefined
  })
  const token = apiKey ?? (yield* dep.get("GITLAB_TOKEN"))
  const providerConfig = (yield* dep.config()).provider?.["gitlab"]

  const runtime: Runtime = {
    instanceUrl,
    token,
    aiGatewayHeaders: {
      "User-Agent": `kilo/${InstallationVersion} gitlab-ai-provider/${version} (${os.platform()} ${os.release()}; ${os.arch()})`,
      "anthropic-beta": "context-1m-2025-08-07",
      ...providerConfig?.options?.aiGatewayHeaders,
    },
    featureFlags: {
      duo_agent_platform_agentic_chat: true,
      duo_agent_platform: true,
      ...providerConfig?.options?.featureFlags,
    },
  }
  const authType = auth?.type
  return { runtime, authType }
}

/** Duo workflow models go through `workflowChat`, agentic ones through `agenticChat`. */
function gitlabModel(
  runtime: Runtime,
  isWorkflowModel: (id: string) => boolean,
  sdk: any,
  modelID: string,
  options?: Record<string, any>,
) {
  if (!modelID.startsWith("duo-workflow-")) return sdk.agenticChat(modelID, { aiGatewayHeaders: runtime.aiGatewayHeaders, featureFlags: runtime.featureFlags })

  const workflowRef = typeof options?.workflowRef === "string" ? options.workflowRef : undefined
  // Use the static mapping if it exists, otherwise use duo-workflow with selectedModelRef
  const sdkModelID = isWorkflowModel(modelID) ? modelID : "duo-workflow"
  const workflowDefinition = typeof options?.workflowDefinition === "string" ? options.workflowDefinition : undefined
  const model = sdk.workflowChat(sdkModelID, { featureFlags: runtime.featureFlags, workflowDefinition })
  if (workflowRef) model.selectedModelRef = workflowRef
  return model
}

/** One discovered model record, as the provider list expects it. */
function discoveredModel(id: string, name: string, context: number, output: number, ref: string, url: string): Model {
  return {
    id: ModelID.make(id),
    providerID: ProviderID.make("gitlab"),
    name: `Agent Platform (${name})`,
    family: "",
    api: { id, url, npm: "gitlab-ai-provider" },
    status: "active",
    headers: {},
    options: { workflowRef: ref },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context, output },
    capabilities: {
      temperature: false,
      reasoning: true,
      attachment: true,
      toolcall: true,
      input: { text: true, audio: false, image: true, video: false, pdf: true },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "",
    variants: {},
  }
}

type Discovered = { id: string; name: string; context: number; output: number; ref: string }

/** Ask the instance which workflow models it exposes; empty on any failure. */
async function discoverGitlabModels(args: {
  input: Info
  runtime: Runtime
  directory: string
  authType: string | undefined
  discoverWorkflowModels: (opts: any, ctx: any) => Promise<{ models: Discovered[]; project?: unknown }>
}): Promise<Record<string, Model>> {
  const { input, runtime, directory, authType, discoverWorkflowModels } = args
  if (!runtime.token) {
    log.info("gitlab model discovery skipped: no apiKey")
    return {}
  }

  try {
    const token = runtime.token
    const getHeaders = (): Record<string, string> =>
      authType === "api" ? { "PRIVATE-TOKEN": token } : { Authorization: `Bearer ${token}` }

    log.info("gitlab model discovery starting", { instanceUrl: runtime.instanceUrl })
    const result = await discoverWorkflowModels(
      { instanceUrl: runtime.instanceUrl, getHeaders },
      { workingDirectory: directory },
    )

    if (!result.models.length) {
      log.info("gitlab model discovery skipped: no models found", {
        project: result.project
          ? {
              id: (result.project as { id: string }).id,
              path: (result.project as { pathWithNamespace: string }).pathWithNamespace,
            }
          : null,
      })
      return {}
    }

    const models: Record<string, Model> = {}
    for (const m of result.models) {
      if (!input.models[m.id]) {
        models[m.id] = discoveredModel(m.id, m.name, m.context, m.output, m.ref, runtime.instanceUrl)
      }
    }

    log.info("gitlab model discovery complete", {
      count: Object.keys(models).length,
      models: Object.keys(models),
    })
    return models
  } catch (e) {
    log.warn("gitlab model discovery failed", { error: e })
    return {}
  }
}

/** The GitLab Duo loader: SDK options plus on-demand model discovery. */
export function gitlabLoader(dep: CustomDep): CustomLoader {
  return Effect.fnUntraced(function* (input: Info) {
    const { VERSION, isWorkflowModel, discoverWorkflowModels } = yield* Effect.promise(
      () => import("gitlab-ai-provider"),
    )
    const { runtime, authType } = yield* gitlabRuntime(dep, input, VERSION)
    const directory = yield* InstanceState.directory

    return {
      autoload: !!runtime.token,
      options: {
        instanceUrl: runtime.instanceUrl,
        apiKey: runtime.token,
        aiGatewayHeaders: runtime.aiGatewayHeaders,
        featureFlags: runtime.featureFlags,
      },
      async getModel(sdk: any, modelID: string, options?: Record<string, any>) {
        return gitlabModel(runtime, isWorkflowModel, sdk, modelID, options)
      },
      discoverModels: () => discoverGitlabModels({ input, runtime, directory, authType, discoverWorkflowModels }),
    }
  })
}

export function gitlabLoaders(dep: CustomDep): Record<string, CustomLoader> {
  return { gitlab: gitlabLoader(dep) }
}
