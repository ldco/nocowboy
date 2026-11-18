// Amazon Bedrock: region and credential resolution plus the API shape Bedrock needs.

import { Effect } from "effect"
import { iife } from "@/util/iife"
import type { CustomDep, CustomLoader } from "../types"
import type { Info } from "../info"


/** Cross-region inference prefixes a model id may already carry. */
const CROSS_REGION_MODEL_PREFIXES = ["global.", "us.", "eu.", "jp.", "apac.", "au."]

const US_PREFIXED_MODELS = ["nova-micro", "nova-lite", "nova-pro", "nova-premier", "nova-2", "claude", "deepseek"]
const EU_PREFIXED_MODELS = ["claude", "nova-lite", "nova-micro", "llama3", "pixtral"]
const EU_PREFIX_REGIONS = ["eu-west-1", "eu-west-2", "eu-west-3", "eu-north-1", "eu-central-1", "eu-south-1", "eu-south-2"]
const AU_PREFIXED_MODELS = ["anthropic.claude-sonnet-4-5", "anthropic.claude-haiku"]
const AU_PREFIX_REGIONS = ["ap-southeast-2", "ap-southeast-4"]
const APAC_PREFIXED_MODELS = ["claude", "nova-lite", "nova-micro", "nova-pro"]

/** Prefix an AP/APAC/JP id per region; models that already carry a prefix pass through. */
function prefixApacModel(modelID: string, region: string): string {
  const matches = (list: string[]) => list.some((m) => modelID.includes(m))
  if (AU_PREFIX_REGIONS.includes(region) && matches(AU_PREFIXED_MODELS)) return `au.${modelID}`
  if (region === "ap-northeast-1") return matches(APAC_PREFIXED_MODELS) ? `jp.${modelID}` : modelID
  // Other APAC regions use the apac. prefix
  return matches(APAC_PREFIXED_MODELS) ? `apac.${modelID}` : modelID
}

/**
 * Bedrock cross-region inference needs a region prefix on some model ids:
 * `us.` / `eu.` / `au.` / `jp.` / `apac.`. GovCloud keeps the bare id.
 */
export function prefixBedrockModel(modelID: string, region: string): string {
  // Models from models.dev may already include a cross-region prefix
  if (CROSS_REGION_MODEL_PREFIXES.some((prefix) => modelID.startsWith(prefix))) return modelID

  const regionPrefix = region.split("-")[0]
  if (regionPrefix === "us") {
    const isGovCloud = region.startsWith("us-gov")
    return !isGovCloud && US_PREFIXED_MODELS.some((m) => modelID.includes(m)) ? `us.${modelID}` : modelID
  }
  if (regionPrefix === "eu") {
    const regionRequiresPrefix = EU_PREFIX_REGIONS.some((r) => region.includes(r))
    return regionRequiresPrefix && EU_PREFIXED_MODELS.some((m) => modelID.includes(m)) ? `eu.${modelID}` : modelID
  }
  if (regionPrefix === "ap") return prefixApacModel(modelID, region)
  return modelID
}

export function bedrockLoaders(dep: CustomDep): Record<string, CustomLoader> {
  return {
    "amazon-bedrock": Effect.fnUntraced(function* () {
      const providerConfig = (yield* dep.config()).provider?.["amazon-bedrock"]
      const auth = yield* dep.auth("amazon-bedrock")
      const env = yield* dep.env()

      // Region precedence: 1) config file, 2) env var, 3) default
      const configRegion = providerConfig?.options?.region
      const envRegion = env["AWS_REGION"]
      const defaultRegion = configRegion ?? envRegion ?? "us-east-1"

      // Profile: config file takes precedence over env var
      const configProfile = providerConfig?.options?.profile
      const envProfile = env["AWS_PROFILE"]
      const profile = configProfile ?? envProfile

      const awsAccessKeyId = env["AWS_ACCESS_KEY_ID"]

      // TODO: Using process.env directly because Env.set only updates a process.env shallow copy,
      // until the scope of the Env API is clarified (test only or runtime?)
      const awsBearerToken = iife(() => {
        const envToken = process.env.AWS_BEARER_TOKEN_BEDROCK
        if (envToken) return envToken
        if (auth?.type === "api") {
          process.env.AWS_BEARER_TOKEN_BEDROCK = auth.key
          return auth.key
        }
        return undefined
      })

      const awsWebIdentityTokenFile = env["AWS_WEB_IDENTITY_TOKEN_FILE"]

      const containerCreds = Boolean(
        process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI || process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI,
      )

      if (!profile && !awsAccessKeyId && !awsBearerToken && !awsWebIdentityTokenFile && !containerCreds)
        return { autoload: false }

      const { fromNodeProviderChain } = yield* Effect.promise(() => import("@aws-sdk/credential-providers"))

      const providerOptions: Record<string, any> = {
        region: defaultRegion,
      }

      // Only use credential chain if no bearer token exists
      // Bearer token takes precedence over credential chain (profiles, access keys, IAM roles, web identity tokens)
      if (!awsBearerToken) {
        // Build credential provider options (only pass profile if specified)
        const credentialProviderOptions = profile ? { profile } : {}

        providerOptions.credentialProvider = fromNodeProviderChain(credentialProviderOptions)
      }

      // Add custom endpoint if specified (endpoint takes precedence over baseURL)
      const endpoint = providerConfig?.options?.endpoint ?? providerConfig?.options?.baseURL
      if (endpoint) {
        providerOptions.baseURL = endpoint
      }

      return {
        autoload: true,
        options: providerOptions,
        async getModel(sdk: any, modelID: string, options?: Record<string, any>) {
          // Region resolution precedence (highest to lowest):
          // 1. options.region from nocowboy.json provider config
          // 2. defaultRegion from AWS_REGION environment variable
          // 3. Default "us-east-1" (baked into defaultRegion)
          return sdk.languageModel(prefixBedrockModel(modelID, options?.region ?? defaultRegion))
        },
      }
    }),
  }
}
