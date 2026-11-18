// Azure OpenAI: endpoint/resource resolution from config, auth metadata and env.

import { Effect } from "effect"
import { iife } from "@/util/iife"
import type { CustomDep, CustomLoader } from "../types"
import type { Info } from "../info"
import { selectAzureLanguageModel } from "../helpers"

export function azureLoaders(dep: CustomDep): Record<string, CustomLoader> {
  return {
    azure: Effect.fnUntraced(function* (provider: Info) {
      const env = yield* dep.env()
      const auth = yield* dep.auth(provider.id)
      const endpoint = iife(() => {
        return [
          provider.options?.baseURL,
          auth?.type === "api" ? auth.metadata?.baseURL : undefined,
          env["AZURE_OPENAI_ENDPOINT"],
        ].find((url) => typeof url === "string" && url.trim() !== "")
      })
      const resource = endpoint
        ? undefined
        : iife(() => {
            return [
              provider.options?.resourceName,
              auth?.type === "api" ? auth.metadata?.resourceName : undefined,
              env["AZURE_RESOURCE_NAME"],
              env["AZURE_OPENAI_RESOURCE_NAME"],
            ].find((name) => typeof name === "string" && name.trim() !== "")
          })

      if (!resource && !endpoint) {
        return {
          autoload: false,
          async getModel() {
            throw new Error(
              "Azure resource name or endpoint is missing. Set AZURE_RESOURCE_NAME, AZURE_OPENAI_RESOURCE_NAME, AZURE_OPENAI_ENDPOINT, or reconnect the azure provider.",
            )
          },
        }
      }

      return {
        autoload: false,
        async getModel(sdk: any, modelID: string, options?: Record<string, any>) {
          return selectAzureLanguageModel(sdk, modelID, Boolean(options?.["useCompletionUrls"]))
        },
        options: {
          ...(endpoint ? { baseURL: endpoint } : { resourceName: resource }),
        },
        vars(_options): Record<string, string> {
          if (resource) {
            return {
              AZURE_RESOURCE_NAME: resource,
            }
          }
          return {}
        },
      }
    }),
    "azure-cognitive-services": Effect.fnUntraced(function* () {
      const resourceName = yield* dep.get("AZURE_COGNITIVE_SERVICES_RESOURCE_NAME")
      return {
        autoload: false,
        async getModel(sdk: any, modelID: string, options?: Record<string, any>) {
          return selectAzureLanguageModel(sdk, modelID, Boolean(options?.["useCompletionUrls"]))
        },
        options: {
          baseURL: resourceName ? `https://${resourceName}.cognitiveservices.azure.com/openai` : undefined,
        },
      }
    }),
  }
}
