/**
 * PuppetMaster 4 opt-in Capacitor shell.
 *
 * The config literals are proof: `appId`/`webDir` presence, `androidScheme`
 * and `allowMixedContent` are the server's own declaration, so a violation is
 * `confirmed`. Everything that needs a built native project — cookies/session/
 * service-worker parity, plugin permissions, deep links, secure storage and
 * store signing — is `unchecked` when the native tree is absent and stays
 * `unchecked` when it is present but unprovable from text. It is never clean.
 *
 * Pure: reads the in-memory file set.
 */

import { lineAt, type SourceFile } from "../../contract/domain/source"
import type { AuditFinding } from "../../finding"
import { riseFinding } from "../../rules/architecture/finding"
import { PM4_RULE_IDS } from "./puppetmaster-rules"
import {
  CAPACITOR_CONFIG_NAMES,
  nativeTree,
  readCapacitorConfig,
  type CapacitorConfig,
} from "./puppetmaster-capacitor-config"
import type { CapacitorCheck, CapacitorReport } from "./puppetmaster-capacitor-types"
import { nativeCapacitorChecks } from "./puppetmaster-capacitor-native"

export { CAPACITOR_CONFIG_NAMES }
export type { CapacitorCheck, CapacitorReport } from "./puppetmaster-capacitor-types"
function configFinding(
  path: string,
  source: string,
  token: string,
  message: string,
  evidence: string[],
): AuditFinding {
  return riseFinding({
    ruleId: PM4_RULE_IDS.capacitorInsecure,
    severity: "error",
    confidence: "confirmed",
    path,
    line: lineAt(source, Math.max(source.indexOf(token), 0)),
    symbol: `capacitor:${token}`,
    message,
    evidence: [path, ...evidence],
  })
}

function requiredField(
  config: CapacitorConfig,
  id: string,
  value: string | undefined,
  message: string,
): { check: CapacitorCheck; finding?: AuditFinding } {
  if (value === undefined) {
    return {
      check: { id, status: "fail", evidence: [message] },
      finding: configFinding(config.path, config.source, id, message, [message]),
    }
  }
  return { check: { id, status: "pass", evidence: [`${id}: declared`] } }
}

function computesKey(source: string, key: string): boolean {
  return new RegExp(`\\b${key}\\s*:`).test(source)
}

function requiredOrComputed(
  config: CapacitorConfig,
  id: string,
  value: string | undefined,
  message: string,
  computedMessage: string,
  report: { checks: CapacitorCheck[]; findings: AuditFinding[] },
): void {
  const textConfig = !config.path.endsWith(".json")
  if (textConfig && value === undefined && computesKey(config.source, id)) {
    report.checks.push({ id, status: "unchecked", evidence: [computedMessage] })
    return
  }
  const field = requiredField(config, id, value, message)
  report.checks.push(field.check)
  if (field.finding) report.findings.push(field.finding)
}

function configChecks(config: CapacitorConfig): { checks: CapacitorCheck[]; findings: AuditFinding[] } {
  const checks: CapacitorCheck[] = []
  const findings: AuditFinding[] = []
  const report = { checks, findings }
  requiredOrComputed(
    config,
    "appId",
    config.appId,
    "Capacitor config declares no appId",
    "appId is computed in the TS config; the literal identity is not proven here",
    report,
  )
  requiredOrComputed(
    config,
    "webDir",
    config.webDir,
    "Capacitor config declares no webDir",
    "webDir is computed in the TS config; the bundled root is not proven here",
    report,
  )

  if (config.androidScheme === undefined) {
    checks.push({ id: "server.androidScheme", status: "unchecked", evidence: ["server.androidScheme not declared; the Capacitor default is not proven here"] })
  } else if (config.androidScheme === "https") {
    checks.push({ id: "server.androidScheme", status: "pass", evidence: ["server.androidScheme: https"] })
  } else {
    const message = `Capacitor server.androidScheme is "${config.androidScheme}", not "https"`
    checks.push({ id: "server.androidScheme", status: "fail", evidence: [message] })
    findings.push(configFinding(config.path, config.source, "androidScheme", message, [message]))
  }

  if (config.allowMixedContent === undefined) {
    checks.push({ id: "server.allowMixedContent", status: "unchecked", evidence: ["server.allowMixedContent not declared; the secure default is not proven here"] })
  } else if (config.allowMixedContent === false) {
    checks.push({ id: "server.allowMixedContent", status: "pass", evidence: ["server.allowMixedContent: false"] })
  } else {
    const message = "Capacitor server.allowMixedContent is true, permitting insecure origins"
    checks.push({ id: "server.allowMixedContent", status: "fail", evidence: [message] })
    findings.push(configFinding(config.path, config.source, "allowMixedContent", message, [message]))
  }
  return { checks, findings }
}

/** Read the Capacitor shell and produce literal checks plus honest unchecked native checks. */
export function scanCapacitor(files: readonly SourceFile[]): CapacitorReport {
  const config = readCapacitorConfig(files)
  if (!config) {
    return {
      detected: false,
      appId: null,
      webDir: null,
      androidScheme: null,
      allowMixedContent: null,
      nativeBuild: "unchecked",
      checks: [],
      findings: [],
    }
  }
  const native = nativeTree(files)
  if (config.parseError) {
    const reason = "Capacitor JSON config is not parseable; literal checks are unchecked, not clean"
    return {
      detected: true,
      configPath: config.path,
      appId: null,
      webDir: null,
      androidScheme: null,
      allowMixedContent: null,
      nativeBuild: native.built ? "built" : "unchecked",
      checks: [
        { id: "appId", status: "unchecked", evidence: [reason] },
        { id: "webDir", status: "unchecked", evidence: [reason] },
        { id: "server.androidScheme", status: "unchecked", evidence: [reason] },
        { id: "server.allowMixedContent", status: "unchecked", evidence: [reason] },
        ...nativeCapacitorChecks(native),
      ],
      findings: [],
    }
  }
  const { checks, findings } = configChecks(config)
  return {
    detected: true,
    configPath: config.path,
    appId: config.appId ?? null,
    webDir: config.webDir ?? null,
    androidScheme: config.androidScheme ?? null,
    allowMixedContent: config.allowMixedContent ?? null,
    nativeBuild: native.built ? "built" : "unchecked",
    checks: [...checks, ...nativeCapacitorChecks(native)],
    findings,
  }
}
