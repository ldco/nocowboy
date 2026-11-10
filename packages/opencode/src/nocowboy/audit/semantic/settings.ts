/**
 * Project access seam for the audit agents.
 *
 * The live semantic pass and the verifier need the project's resolved config
 * (`audit.semantic`, `audit.verify`) regardless of who started them: the CLI,
 * the TUI project-audit button, or the completion audit. This module owns the
 * one way to load it, so a second copy cannot drift.
 *
 * It is deliberately outside `cli/`: importing the CLI into a TUI command drags
 * yargs and the whole command table along.
 */

import { Effect } from "effect"
import { AppRuntime } from "@/effect/app-runtime"
import { InstanceStore } from "@/project/instance-store"
import { InstanceRef } from "@/effect/instance-ref"
import { Instance } from "@/nocowboy/instance"
import { Config } from "@/config/config"
import { semanticSettingsFromConfig, type SemanticSettings } from "./live"
import { verifierSettingsFromConfig, type AuditVerifySettings } from "../verify/verifier"

/**
 * Run `fn` with the project's resolved config. Exported because every audit
 * entry point that owns a config section (`audit.semantic`, `audit.verify`,
 * `audit.orchestrator`) must load it through this one seam, not a copy.
 */
export async function withAuditConfig<R>(directory: string, fn: (config: Config.Info) => R): Promise<R> {
  const { store, ctx } = await AppRuntime.runPromise(
    InstanceStore.Service.use((store) => store.load({ directory }).pipe(Effect.map((context) => ({ store, ctx: context })))),
  )
  try {
    return await Instance.restore(ctx, () =>
      AppRuntime.runPromise(
        Config.Service.use((cfg) => cfg.get()).pipe(
          Effect.map(fn),
          Effect.provideService(InstanceRef, ctx),
        ),
      ),
    )
  } finally {
    await AppRuntime.runPromise(store.dispose(ctx))
  }
}

/** `audit.semantic` for a project; `undefined` when the section is absent. */
export async function loadSemanticSettings(directory: string): Promise<SemanticSettings | undefined> {
  return withAuditConfig(directory, (config) => semanticSettingsFromConfig(config))
}

/** `audit.verify` for a project; `undefined` when the section is absent. */
export async function loadVerifierSettings(directory: string): Promise<AuditVerifySettings | undefined> {
  return withAuditConfig(directory, (config) => verifierSettingsFromConfig(config))
}
