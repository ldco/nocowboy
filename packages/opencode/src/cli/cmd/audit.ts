import type { Argv } from "yargs"
import { readFileSync } from "node:fs"
import { Effect } from "effect"
import { cmd } from "./cmd"
import { AppRuntime } from "@/effect/app-runtime"
import { InstanceStore } from "@/project/instance-store"
import { InstanceRef } from "@/effect/instance-ref"
import { Instance } from "@/nocowboy/instance"
import { Config } from "@/config/config"
import { parseFindings } from "@/nocowboy/audit/finding"
import {
  applyLanguageCoverage,
  coreRegistry,
  type AuditRule,
  type AuditRuleRegistry,
} from "@/nocowboy/audit/registry"
import { renderText, toSarif, type TextOptions } from "@/nocowboy/audit/report"
import { createReproRunner, gitTreeFingerprint } from "@/nocowboy/audit/verify/repro"
import {
  DEFAULT_REPRO_TIMEOUT_MS,
  DEFAULT_VERIFIER_AGENT,
  DEFAULT_VERIFIER_MODEL,
  createAttestationRunner,
  parseAttestationFile,
  renderVerificationText,
  resolveVerifierConfig,
  toVerificationJson,
  verifierPermission,
  verifierSettingsFromConfig,
  verifyFindings,
  type AuditVerifySettings,
  type VerifierConfig,
} from "@/nocowboy/audit/verify/verifier"
import { createFileHistoryStore } from "@/nocowboy/audit/metrics/history"
import { buildMetricsReport } from "@/nocowboy/audit/metrics/report"
import type { MetricsReport } from "@/nocowboy/audit/metrics/types"

/** Output sink, injectable so tests exercise the same code the CLI runs. */
export interface AuditIO {
  out: (text: string) => void
  err: (text: string) => void
}

const consoleIO: AuditIO = {
  out: (text) => process.stdout.write(text.endsWith("\n") ? text : text + "\n"),
  err: (text) => process.stderr.write(text.endsWith("\n") ? text : text + "\n"),
}

/** Aligned catalog table. Empty registries still print the header. */
export function formatRuleCatalog(rules: readonly AuditRule[]): string {
  const header = ["language", "rule", "version", "detector", "autofix", "scope"]
  const rows = rules.map((rule) => [
    rule.language,
    rule.id,
    rule.version,
    rule.detector,
    rule.autofixable ? "yes" : "no",
    rule.scope,
  ])
  const all = [header, ...rows]
  const widths = header.map((_, column) => Math.max(...all.map((row) => row[column].length)))
  return all
    .map((row) => row.map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column]))).join("  "))
    .join("\n")
}

export interface RulesArgs {
  json?: boolean
}

/** `nocowboy audit rules` — print the versioned rule catalog. Always exits 0. */
export function runRules(
  args: RulesArgs = {},
  io: AuditIO = consoleIO,
  registry: AuditRuleRegistry = coreRegistry(),
): number {
  const rules = registry.rules()
  if (args.json) {
    io.out(JSON.stringify({ rules }, null, 2))
    return 0
  }
  io.out(formatRuleCatalog(rules))
  return 0
}

export interface ReportArgs {
  json?: boolean
  /** Findings JSON file; `-` reads stdin. Omitted means an empty finding set. */
  input?: string
  /** Audit-metrics history JSON file; attaches the metrics and their baseline. */
  metrics?: string
}

async function readText(path: string): Promise<string> {
  if (path === "-") return Bun.stdin.text()
  return readFileSync(path, "utf-8")
}

async function readFindingsInput(input: string | undefined): Promise<string> {
  if (!input) return "[]"
  return readText(input)
}

async function loadFindings(input: string | undefined) {
  return parseFindings(await readFindingsInput(input))
}

function loadMetrics(path: string): MetricsReport {
  return buildMetricsReport(createFileHistoryStore(path).load())
}

/** `nocowboy audit report` — SARIF JSON or the human text report. */
export async function runReport(
  args: ReportArgs = {},
  io: AuditIO = consoleIO,
  registry: AuditRuleRegistry = coreRegistry(),
): Promise<number> {
  let findings
  try {
    findings = await loadFindings(args.input)
  } catch (error) {
    io.err(`audit: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
  let metrics: MetricsReport | undefined
  if (args.metrics) {
    try {
      metrics = loadMetrics(args.metrics)
    } catch (error) {
      io.err(`audit: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }
  const normalized = applyLanguageCoverage(findings, registry)
  if (args.json) {
    const sarif = toSarif(normalized.findings)
    const run = sarif.runs[0]
    if (metrics && run) run.properties = { auditMetrics: metrics }
    io.out(JSON.stringify(sarif, null, 2))
    return 0
  }
  const options: TextOptions = { coverage: normalized.coverage, ...(metrics ? { metrics } : {}) }
  io.out(renderText(normalized.findings, options))
  return 0
}

export interface VerifyArgs {
  json?: boolean
  /** Findings JSON file; `-` reads stdin. */
  input?: string
  /** Manual/automated verdict file produced by the independent verifier. */
  attestations?: string
  /** Run each finding's repro command through the read-only runner. Defaults to true. */
  repro?: boolean
}

/**
 * Load `audit.verify` from the project config. The verifier's permission is the
 * shipped read-only policy (`verifierPermission`), not the calling agent's
 * effective ruleset: the CLI only merges verdicts and runs repros, and the
 * read-only ceiling must not be lifted by a YOLO/user permission override.
 */
export async function loadVerifierSettings(directory: string): Promise<AuditVerifySettings | undefined> {
  const { store, ctx } = await AppRuntime.runPromise(
    InstanceStore.Service.use((store) =>
      store.load({ directory }).pipe(Effect.map((ctx) => ({ store, ctx }))),
    ),
  )
  try {
    return await Instance.restore(ctx, () =>
      AppRuntime.runPromise(
        Config.Service.use((cfg) => cfg.get()).pipe(
          Effect.map((config) => verifierSettingsFromConfig(config)),
          Effect.provideService(InstanceRef, ctx),
        ),
      ),
    )
  } finally {
    await AppRuntime.runPromise(store.dispose(ctx))
  }
}

/** Who verified: the attestation wins, then `audit.verify`, then the default. */
export function resolveVerifierIdentity(input: {
  settings?: AuditVerifySettings
  attested?: { agent?: string; model?: string }
}): { agent: string; model?: string } {
  const agent = input.attested?.agent?.trim() || input.settings?.agent?.trim() || DEFAULT_VERIFIER_AGENT
  const model = input.attested?.model?.trim() || input.settings?.model?.trim() || undefined
  return { agent, ...(model ? { model } : {}) }
}

export interface VerifyDeps {
  /** Pre-resolved verifier config; skips config/agent loading. */
  config?: VerifierConfig
  /** `audit.verify` settings; when omitted they are loaded from the project config. */
  settings?: AuditVerifySettings
  /** Injectable project config loader (tests and embedding). */
  loadSettings?: (directory: string) => Promise<AuditVerifySettings | undefined>
  /** Injectable repro runner; defaults to the guarded git-snapshot runner. */
  repro?: ReturnType<typeof createReproRunner>
  cwd?: string
}

/**
 * `nocowboy audit verify` — apply independent verdicts to findings.
 *
 * The verifier agent runs elsewhere (the `reviewer` or a dedicated verifier)
 * and writes the verdict file; this command merges it, runs guarded repros,
 * and prints the confirmed-only report plus the rejected section and precision.
 *
 * `audit.verify` is read from the project config: `agent` selects the
 * read-only verifier, `model` is the fallback when the attestation does not
 * name one, `allow_repro` gates repro execution, and `repro_timeout_ms` bounds
 * every repro.
 */
export async function runVerify(args: VerifyArgs = {}, io: AuditIO = consoleIO, deps: VerifyDeps = {}): Promise<number> {
  if (!args.attestations) {
    io.err("audit: verify requires --attestations <file> (independent verifier verdicts)")
    return 1
  }
  let findings
  let attestationFile
  try {
    findings = await loadFindings(args.input)
    attestationFile = parseAttestationFile(await readText(args.attestations))
  } catch (error) {
    io.err(`audit: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }

  const detector = attestationFile.detector
  if (!detector) {
    io.err("audit: the attestation file must declare the detector identity")
    return 1
  }

  const cwd = deps.cwd ?? process.cwd()
  let settings = deps.settings
  if (!deps.config && !settings) {
    try {
      settings = await (deps.loadSettings ?? loadVerifierSettings)(cwd)
    } catch (error) {
      io.err(`audit: cannot load the verifier configuration: ${error instanceof Error ? error.message : String(error)}`)
      return 1
    }
  }

  let config: VerifierConfig
  let allowRepro: boolean
  try {
    const identity = resolveVerifierIdentity({ settings, attested: attestationFile.verifier })
    config =
      deps.config ??
      resolveVerifierConfig({
        settings: {
          agent: identity.agent,
          ...(identity.model ? { model: identity.model } : {}),
          allow_repro: true,
          repro_timeout_ms: settings?.repro_timeout_ms ?? DEFAULT_REPRO_TIMEOUT_MS,
        },
        agent: {
          name: identity.agent,
          model: identity.model ?? DEFAULT_VERIFIER_MODEL,
          permission: verifierPermission(),
        },
        detector,
      })
    allowRepro = deps.config ? deps.config.allowRepro : (settings?.allow_repro ?? true)
  } catch (error) {
    io.err(`audit: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }

  const repro =
    args.repro === false || !allowRepro
      ? undefined
      : (deps.repro ?? createReproRunner({ snapshot: gitTreeFingerprint, defaultTimeoutMs: config.reproTimeoutMs }))

  const report = await verifyFindings({
    findings,
    config,
    runner: createAttestationRunner(attestationFile.attestations),
    repro,
    cwd,
  })
  io.out(args.json ? JSON.stringify(toVerificationJson(report), null, 2) : renderVerificationText(report))
  return 0
}

export const AuditCommand = cmd({
  command: "audit",
  describe: "audit the codebase: rule catalog and findings report",
  builder: (yargs: Argv) =>
    yargs
      .command({
        command: "rules",
        describe: "print the versioned audit rule catalog",
        builder: (y: Argv) =>
          y.option("json", {
            type: "boolean",
            default: false,
            describe: "output the catalog as JSON",
          }),
        handler: async (args: { json: boolean }) => {
          const code = runRules({ json: args.json })
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "report",
        describe: "render audit findings as SARIF 2.1.0 JSON or text",
        builder: (y: Argv) =>
          y
            .option("json", {
              type: "boolean",
              default: false,
              describe: "output SARIF 2.1.0 JSON",
            })
            .option("input", {
              type: "string",
              describe: "findings JSON file to report on; '-' reads stdin",
            })
            .option("metrics", {
              type: "string",
              describe: "audit-metrics history JSON file to attach to the report",
            }),
        handler: async (args: { json: boolean; input?: string; metrics?: string }) => {
          const code = await runReport({ json: args.json, input: args.input, metrics: args.metrics })
          if (code !== 0) process.exitCode = code
        },
      })
      .command({
        command: "verify",
        describe: "apply independent verdicts to findings and print precision",
        builder: (y: Argv) =>
          y
            .option("json", {
              type: "boolean",
              default: false,
              describe: "output the verification report as JSON",
            })
            .option("input", {
              type: "string",
              describe: "findings JSON file to verify; '-' reads stdin",
            })
            .option("attestations", {
              type: "string",
              describe: "independent verifier verdicts JSON file",
            })
            .option("repro", {
              type: "boolean",
              default: true,
              describe: "run each finding's repro through the guarded read-only runner",
            }),
        handler: async (args: { json: boolean; input?: string; attestations?: string; repro: boolean }) => {
          const code = await runVerify({
            json: args.json,
            input: args.input,
            attestations: args.attestations,
            repro: args.repro,
          })
          if (code !== 0) process.exitCode = code
        },
      })
      .demandCommand(),
  handler: async () => {},
})
