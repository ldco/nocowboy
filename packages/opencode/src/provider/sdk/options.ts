// SDK options for one model: provider options, the resolved baseURL (with
// `vars` substitution) and the cache key those options hash to.

import { Hash } from "@nocowboy/core/util/hash"
import { iife } from "@/util/iife"
import type { Model } from "../info"
import type { State } from "../init/context"

export function buildSdkOptions(model: Model, s: State, envs: Record<string, string | undefined>) {
  const provider = s.providers[model.providerID]
  const options: Record<string, any> = { ...provider.options }

  if (model.providerID === "google-vertex" && !model.api.npm.includes("@ai-sdk/openai-compatible")) {
    delete options.fetch
  }

  if (model.api.npm.includes("@ai-sdk/openai-compatible") && options["includeUsage"] !== false) {
    options["includeUsage"] = true
  }

  const baseURL = iife(() => {
    let url =
      typeof options["baseURL"] === "string" && options["baseURL"] !== "" ? options["baseURL"] : model.api.url
    if (!url) return

    const loader = s.varsLoaders[model.providerID]
    if (loader) {
      const vars = loader(options)
      for (const [key, value] of Object.entries(vars)) {
        const field = "${" + key + "}"
        url = url.replaceAll(field, value)
      }
    }

    url = url.replace(/\$\{([^}]+)\}/g, (item, key) => {
      const val = envs[String(key)]
      return val ?? item
    })
    return url
  })

  if (baseURL !== undefined) options["baseURL"] = baseURL
  if (options["apiKey"] === undefined && provider.key) options["apiKey"] = provider.key
  if (model.headers)
    options["headers"] = {
      ...options["headers"],
      ...model.headers,
    }

  const key = Hash.fast(
    JSON.stringify({
      providerID: model.providerID,
      npm: model.api.npm,
      options,
    }),
  )
  return { provider, options, key }
}
