// Cloudflare Workers AI and AI Gateway: account-scoped endpoints.

import { Effect } from "effect"
import os from "os"
import { iife } from "@/util/iife"
import { InstallationVersion } from "@nocowboy/core/installation/version"
import type { CustomDep, CustomLoader } from "../types"
import type { Info } from "../info"

export function workersAiLoader(dep: CustomDep): Record<string, CustomLoader> {
  return {
    "cloudflare-workers-ai": Effect.fnUntraced(function* (input: Info) {
      // When baseURL is already configured (e.g. corporate config routing through a proxy/gateway),
      // skip the account ID check because the URL is already fully specified.
      if (input.options?.baseURL) return { autoload: false }

      const auth = yield* dep.auth(input.id)
      const env = yield* dep.env()
      const accountId = env["CLOUDFLARE_ACCOUNT_ID"] || (auth?.type === "api" ? auth.metadata?.accountId : undefined)
      if (!accountId)
        return {
          autoload: false,
          async getModel() {
            throw new Error(
              "CLOUDFLARE_ACCOUNT_ID is missing. Set it with: export CLOUDFLARE_ACCOUNT_ID=<your-account-id>",
            )
          },
        }

      const apiKey = yield* Effect.gen(function* () {
        const envToken = env["CLOUDFLARE_API_KEY"]
        if (envToken) return envToken
        if (auth?.type === "api") return auth.key
        return undefined
      })

      return {
        autoload: !!apiKey,
        options: {
          apiKey,
          headers: {
            "User-Agent": `nocowboy/${InstallationVersion} cloudflare-workers-ai (${os.platform()} ${os.release()}; ${os.arch()})`,
          },
        },
        async getModel(sdk: any, modelID: string) {
          return sdk.languageModel(modelID)
        },
        vars(_options) {
          return {
            CLOUDFLARE_ACCOUNT_ID: accountId,
          }
        },
      }
    }),
  }
}

/** The gateway credentials, account id from env or the stored auth metadata. */
function gatewayCredentials(
  env: Record<string, string | undefined>,
  auth: { type: string; metadata?: { accountId?: string; gatewayId?: string } } | undefined,
) {
  const meta = auth?.type === "api" ? auth.metadata : undefined
  return {
    accountId: env["CLOUDFLARE_ACCOUNT_ID"] || meta?.accountId,
    // The Cloudflare auth prompt stores this value as gatewayId metadata.
    gateway: env["CLOUDFLARE_GATEWAY_ID"] || meta?.gatewayId,
  }
}

function missingGatewayMessage(missing: string[]): string {
  return `${missing.join(" and ")} missing. Set with: ${missing.map((x) => `export ${x}=<value>`).join(" && ")}`
}

/** Gateway request options for the ai-gateway-provider factory. */
function gatewayOptions(input: Info) {
  const metadata = iife(() => {
    if (input.options?.metadata) return input.options.metadata
    try {
      return JSON.parse(input.options?.headers?.["cf-aig-metadata"])
    } catch {
      return undefined
    }
  })
  const opts = {
    metadata,
    cacheTtl: input.options?.cacheTtl,
    cacheKey: input.options?.cacheKey,
    skipCache: input.options?.skipCache,
    collectLog: input.options?.collectLog,
    headers: {
      "User-Agent": `nocowboy/${InstallationVersion} cloudflare-ai-gateway (${os.platform()} ${os.release()}; ${os.arch()})`,
    },
  }
  return Object.values(opts).some((v) => v !== undefined) ? { options: opts } : {}
}

/** The AI Gateway account endpoint. */
export function aiGatewayLoader(dep: CustomDep): Record<string, CustomLoader> {
  return {
    "cloudflare-ai-gateway": Effect.fnUntraced(function* (input: Info) {
      // When baseURL is already configured (e.g. corporate config), skip the ID checks.
      if (input.options?.baseURL) return { autoload: false }

      const auth = yield* dep.auth(input.id)
      const env = yield* dep.env()
      const { accountId, gateway } = gatewayCredentials(env, auth)

      if (!accountId || !gateway) {
        const missing = [
          !accountId ? "CLOUDFLARE_ACCOUNT_ID" : undefined,
          !gateway ? "CLOUDFLARE_GATEWAY_ID" : undefined,
        ].filter((x): x is string => Boolean(x))
        const message = missingGatewayMessage(missing)
        return {
          autoload: false,
          async getModel() {
            throw new Error(message)
          },
        }
      }

      // Get API token from env or auth - required for authenticated gateways
      const apiToken = yield* Effect.gen(function* () {
        const envToken = env["CLOUDFLARE_API_TOKEN"] || env["CF_AIG_TOKEN"]
        if (envToken) return envToken
        if (auth?.type === "api") return auth.key
        return undefined
      })

      if (!apiToken) {
        throw new Error(
          "CLOUDFLARE_API_TOKEN (or CF_AIG_TOKEN) is required for Cloudflare AI Gateway. " +
            "Set it via environment variable or run `kilo auth cloudflare-ai-gateway`.",
        )
      }

      // Use official ai-gateway-provider package (v2.x for AI SDK v5 compatibility)
      const { createAiGateway } = yield* Effect.promise(() => import("ai-gateway-provider"))
      const { createUnified } = yield* Effect.promise(() => import("ai-gateway-provider/providers/unified"))

      const aigateway = createAiGateway({
        accountId,
        gateway,
        apiKey: apiToken,
        ...gatewayOptions(input),
      })
      const unified = createUnified()

      return {
        autoload: true,
        async getModel(_sdk: any, modelID: string, _options?: Record<string, any>) {
          // Model IDs use Unified API format: provider/model (e.g., "anthropic/claude-sonnet-4-5")
          return aigateway(unified(modelID))
        },
        options: {},
      }
    }),
  }
}

/** Both Cloudflare providers. */
export function cloudflareLoaders(dep: CustomDep): Record<string, CustomLoader> {
  return { ...workersAiLoader(dep), ...aiGatewayLoader(dep) }
}
