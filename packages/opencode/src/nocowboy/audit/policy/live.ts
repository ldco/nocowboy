/**
 * Production wiring for the audit model policy.
 *
 * The pure resolver (`models.ts`) does not know where config or the model
 * catalog come from; this module supplies both from the project instance and
 * builds the live per-domain agents. It is imported by the CLI and the full
 * report only, so unit tests of the policy never start a provider.
 */

import { Effect } from "effect"
import { ModelsDev } from "@nocowboy/core/models"
import { AppRuntime } from "@/effect/app-runtime"
import { InstanceRef } from "@/effect/instance-ref"
import { InstanceStore } from "@/project/instance-store"
import { Config } from "@/config/config"
import { Instance } from "@/nocowboy/instance"
import { createLiveSemanticAgent, createLiveSemanticTransport, type SemanticSettings } from "../semantic/live"
import type { SemanticAgent } from "../semantic/runner"
import { AuditBudget } from "./budget"
import { capabilitiesFrom, type Catalog, type ConfiguredProviders } from "./capability"
import { DEFAULT_AUDIT_DETECTOR_AGENT } from "./defaults"
import { secretValuesFromEnv } from "./egress"
import { resolveAuditPolicy } from "./models"
import { createPolicySemanticAgent } from "./router"
import type { AuditPolicy } from "./types"

async function withServices<R>(
  directory: string,
  fn: (input: {
    effective: Config.Info
    global: Config.Info
    catalog: Catalog
  }) => R,
): Promise<R> {
  // Same ownership rule as `withAuditConfig`: reusing a live instance must not
  // dispose it, because the disposers cancel every session in the directory.
  const { store, owned } = await AppRuntime.runPromise(
    InstanceStore.Service.use((store) =>
      store.loadOwned({ directory }).pipe(Effect.map((instance) => ({ store, owned: instance }))),
    ),
  )
  const ctx = owned.ctx
  try {
    return await Instance.restore(ctx, () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const config = yield* Config.Service
          const models = yield* ModelsDev.Service
          return {
            effective: yield* config.get(),
            global: yield* config.getGlobal(),
            catalog: (yield* models.get()) as Catalog,
          }
        }).pipe(Effect.provideService(InstanceRef, ctx), Effect.map(fn)),
      ),
    )
  } finally {
    await AppRuntime.runPromise(store.release(owned))
  }
}

/**
 * Load config and the model catalog and resolve the policy.
 *
 * The catalog is the runtime truth for availability, version and image
 * capability; custom models declared under `provider.<id>.models` are merged in
 * by `capabilitiesFrom`.
 */
export async function loadAuditPolicy(directory: string): Promise<AuditPolicy> {
  return withServices(directory, ({ effective, global, catalog }) =>
    resolveAuditPolicy({
      effective,
      global,
      capabilities: capabilitiesFrom(catalog, effective as ConfiguredProviders),
    }),
  )
}

/** Build the live semantic agent that enforces the policy. */
export function createLivePolicyAgent(input: {
  directory: string
  policy: AuditPolicy
  env?: Record<string, string | undefined>
}): SemanticAgent {
  const policy = input.policy
  const semantic = policy.settings.semantic
  const base: SemanticSettings = {
    ...(semantic?.agent ? { agent: semantic.agent } : {}),
    ...(semantic?.timeout_ms !== undefined ? { timeout_ms: semantic.timeout_ms } : {}),
    ...(semantic?.retries !== undefined ? { retries: semantic.retries } : {}),
  }
  const budget = new AuditBudget(policy.budget)
  return createPolicySemanticAgent({
    policy,
    budget,
    secrets: secretValuesFromEnv(input.env ?? process.env),
    factory: {
      create({ domain, model }) {
        const agent = policy.settings.domains[domain]?.agent ?? base.agent ?? DEFAULT_AUDIT_DETECTOR_AGENT
        const settings: SemanticSettings = {
          ...base,
          agent,
          model: `${model.provider}/${model.model}`,
        }
        return createLiveSemanticAgent({
          settings,
          transport: createLiveSemanticTransport({ directory: input.directory, settings }),
        })
      },
    },
  })
}
