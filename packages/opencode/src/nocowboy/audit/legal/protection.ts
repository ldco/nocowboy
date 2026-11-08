/**
 * Protection and localisation checks (152-ФЗ ст. 12, 18.1, 19).
 *
 * These checks read configuration and client code for facts a rule can prove:
 * a known tracker host, a non-RF storage region, a disabled TLS option. They
 * prove the presence of the setting, not that personal data actually crossed
 * the border through it, so a cross-border or region finding is a hypothesis.
 */

import { LEGAL_RULE_IDS } from "./catalog"
import {
  codeOf,
  excerpt,
  fileCount,
  insideQuotes,
  isDocPath,
  legalFinding,
  lines,
  normalizePath,
  type LegalCheckOutput,
  type LegalFile,
} from "./patterns"

export interface TrackerSpec {
  id: string
  /** Human label used in evidence. */
  label: string
  /** Host or package literal; matched case-insensitively. */
  literal: string
  crossBorder: boolean
}

/**
 * Trackers the audit knows by name. RU-hosted analytics is listed so a project
 * that uses only it stays clean; a host absent from both lists is not guessed.
 */
export const TRACKER_SPECS: readonly TrackerSpec[] = [
  { id: "yandex-metrika", label: "Yandex.Metrika", literal: "mc.yandex.ru", crossBorder: false },
  { id: "yandex-metrika-alt", label: "Yandex.Metrika", literal: "yandex.ru/metrika", crossBorder: false },
  { id: "mailru-top", label: "Mail.ru top", literal: "top-fwz1.mail.ru", crossBorder: false },
  { id: "vk-pixel", label: "VK pixel", literal: "vk.com/rtrg", crossBorder: false },
  { id: "google-analytics", label: "Google Analytics", literal: "google-analytics.com", crossBorder: true },
  { id: "google-tag-manager", label: "Google Tag Manager", literal: "googletagmanager.com", crossBorder: true },
  { id: "google-doubleclick", label: "Google DoubleClick", literal: "doubleclick.net", crossBorder: true },
  { id: "meta-pixel", label: "Meta Pixel", literal: "connect.facebook.net", crossBorder: true },
  { id: "meta-pixel-alt", label: "Meta Pixel", literal: "facebook.com/tr", crossBorder: true },
  { id: "hotjar", label: "Hotjar", literal: "hotjar.com", crossBorder: true },
  { id: "mixpanel", label: "Mixpanel", literal: "mixpanel.com", crossBorder: true },
  { id: "amplitude", label: "Amplitude", literal: "amplitude.com", crossBorder: true },
  { id: "segment", label: "Segment", literal: "segment.io", crossBorder: true },
  { id: "intercom", label: "Intercom", literal: "intercom.io", crossBorder: true },
  { id: "sentry", label: "Sentry", literal: "sentry.io", crossBorder: true },
  { id: "datadog", label: "Datadog", literal: "datadoghq.com", crossBorder: true },
  { id: "hubspot", label: "HubSpot", literal: "hubspot.com", crossBorder: true },
  { id: "tiktok", label: "TikTok", literal: "analytics.tiktok.com", crossBorder: true },
  { id: "linkedin", label: "LinkedIn", literal: "snap.licdn.com", crossBorder: true },
  { id: "posthog", label: "PostHog", literal: "posthog.com", crossBorder: true },
]

export interface TrackerHit {
  path: string
  line: number
  index: number
  spec: TrackerSpec
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * One hit per tracker per file; a host mentioned twice is one dependency.
 *
 * The host must appear in a URL (`https://…` / `//…`) and outside docs: a
 * tracker is a loaded resource, not a sentence in a policy draft. This also
 * keeps the rule's own host table from matching itself.
 */
const TRACKER_MATCHERS: readonly { spec: TrackerSpec; pattern: RegExp }[] = TRACKER_SPECS.map((spec) => ({
  spec,
  pattern: new RegExp(`(?:https?:)?//(?:www\\.)?${escapeRegExp(spec.literal)}`, "i"),
}))

/** One cheap test before the per-tracker loop; most files hold no tracker URL. */
const TRACKER_UNION = new RegExp(
  `(?:https?:)?//(?:www\\.)?(?:${TRACKER_SPECS.map((spec) => escapeRegExp(spec.literal)).join("|")})`,
  "i",
)

export function trackerHits(files: readonly LegalFile[]): TrackerHit[] {
  const hits: TrackerHit[] = []
  for (const file of files) {
    if (isDocPath(file.path)) continue
    if (!TRACKER_UNION.test(file.source)) continue
    const path = normalizePath(file.path)
    const code = codeOf(file)
    if (!TRACKER_UNION.test(code)) continue
    for (const { spec, pattern } of TRACKER_MATCHERS) {
      const match = pattern.exec(code)
      if (!match) continue
      hits.push({
        path,
        line: lines(code.slice(0, match.index)).length,
        index: match.index,
        spec,
      })
    }
  }
  return hits.sort((left, right) => left.path.localeCompare(right.path) || left.index - right.index)
}

/** A foreign tracker is a cross-border transfer signal (ст. 12, 18.1). */
export function scanCrossBorderTracker(files: readonly LegalFile[]): LegalCheckOutput {
  const hits = trackerHits(files).filter((hit) => hit.spec.crossBorder)
  const findings = hits.map((hit) =>
    legalFinding({
      ruleId: LEGAL_RULE_IDS.crossBorderTracker,
      path: hit.path,
      line: hit.line,
      symbol: `cross-border-tracker:${hit.spec.id}`,
      severity: "warning",
      confidence: "hypothesis",
      detail: `${hit.spec.label} host ${hit.spec.literal}`,
      evidence: [
        `${hit.spec.label} is a third-party tracker; its data path leaves the Russian Federation unless a self-hosted/contractual arrangement proves otherwise`,
      ],
      message: `third-party tracker ${hit.spec.label} sends data across the border; confirm localisation, consent and the ст. 12 notification`,
    }),
  )
  return { findings, files: fileCount(hits.map((hit) => hit.path)) }
}

const STORAGE_CONTEXT =
  /(?:database|\bdb\b|postgres|mysql|mongo|redis|clickhouse|rds|dynamodb|\bs3\b|bucket|gcs|object\s+storage|backup)/i

const STORAGE_PATH = /(?:^|\/)(?:db|database|infra|terraform|deploy|cloud|storage)(?:\/|\.|$)|\.(?:tf|tfvars)$/i

const SCRIPT_PATH = /(?:^|\/)(?:script|scripts)\//i

/** The region line itself must name a data store unless the path already does. */
const STORAGE_LINE =
  /(?:database|\bdb\b|postgres|mysql|mongo|redis|clickhouse|rds|dynamodb|\bs3\b|bucket|gcs|storage|backup|cluster|instance)/i

/**
 * A file that configures a data store, not merely a provider list. A cloud SDK
 * region array is a provider capability; the rule is about where PII is stored.
 */
export function isStorageConfig(file: LegalFile): boolean {
  const path = normalizePath(file.path)
  if (isDocPath(path) || SCRIPT_PATH.test(path)) return false
  return STORAGE_CONTEXT.test(codeOf(file)) || STORAGE_PATH.test(path)
}

/**
 * AWS/GCP/Azure region names outside Russia. `ru-central1` and `russia-*` are
 * deliberately absent: a domestic region is the expected state.
 */
const FOREIGN_REGION =
  /\b(?:us|eu|ap|sa|ca|me|af)-(?:east|west|central|north|south|northeast|southeast|southwest|northwest)-\d\b|\b(?:us|europe|asia)-(?:central|east|west|north|south)\d\b|\b(?:eastus|westus|centralus|northcentralus|southcentralus|northeurope|westeurope|eastasia|southeastasia|uksouth|ukwest|japaneast|japanwest|australiaeast|brazilsouth)\b/i

/** Storage config naming a non-RF region (ст. 18.1 ч. 1). */
export function scanForeignRegion(files: readonly LegalFile[]): LegalCheckOutput {
  const configs = files.filter(isStorageConfig)
  const findings = []
  for (const file of configs) {
    const path = normalizePath(file.path)
    for (const entry of lines(codeOf(file))) {
      const match = new RegExp(FOREIGN_REGION.source, "i").exec(entry.text)
      if (!match) continue
      // A region is a configured string value. An unquoted match is the rule's
      // own alternation or prose, not a deployment setting.
      if (!insideQuotes(entry.text, match.index)) continue
      // A provider capability list is not a data store; the line (or path) must
      // say where PII data lives.
      if (!STORAGE_PATH.test(path) && !STORAGE_LINE.test(entry.text)) continue
      findings.push(
        legalFinding({
          ruleId: LEGAL_RULE_IDS.nonRuDataRegion,
          path,
          line: entry.line,
          symbol: `non-ru-region:${match[0].toLowerCase()}`,
          severity: "warning",
          confidence: "hypothesis",
          detail: excerpt(entry.text),
          evidence: [
            `region ${match[0]} is outside the Russian Federation; ст. 18.1 requires the primary PII database in RF`,
          ],
          message: `storage is configured in region ${match[0]}; confirm it holds no personal data of Russian citizens or move it to an RF region`,
        }),
      )
    }
  }
  return { findings, files: configs.length }
}

const CONNECTION_PREFIX = /(?:[a-z][a-z0-9+.-]*:\/\/|[?&])[^"'`\s]*$/i
const CONNECTION_PARAMETER = /^(?:sslmode|ssl_mode)\s*=\s*disable/i

/** A quoted URL/DSN carrying the TLS option is a value, not prose. */
function isQuotedConnectionString(line: string, matchedIndex: number, matchedText: string): boolean {
  if (!CONNECTION_PARAMETER.test(matchedText)) return false
  return CONNECTION_PREFIX.test(line.slice(0, matchedIndex))
}

const TLS_DISABLED_PATTERNS: readonly RegExp[] = [
  /sslmode\s*=\s*disable/i,
  /ssl_mode\s*=\s*disable/i,
  /(?:\bssl|\buseSSL|\btls)["']?\s*[:=]\s*false\b/i,
  /rejectUnauthorized["']?\s*:\s*false/i,
  /InsecureSkipVerify["']?\s*:\s*true/i,
  /security\.protocol["']?\s*[:=]\s*PLAINTEXT/i,
  /ssl_verify["']?\s*[:=]\s*false/i,
  /tls[_ ]?verify["']?\s*[:=]\s*false/i,
  /allowInsecure["']?\s*[:=]\s*true/i,
]

/** A connection/config option that disables TLS or certificate verification (ст. 19). */
export function scanTlsDisabled(files: readonly LegalFile[]): LegalCheckOutput {
  const findings = []
  let examined = 0
  for (const file of files) {
    if (isDocPath(file.path)) continue
    if (!/ssl|tls|rejectUnauthorized|InsecureSkipVerify|PLAINTEXT|allowInsecure/i.test(file.source)) continue
    const path = normalizePath(file.path)
    let fileExamined = false
    for (const entry of lines(codeOf(file))) {
      let pattern: RegExp | undefined
      let matchedText = ""
      let matchedIndex = -1
      for (const candidate of TLS_DISABLED_PATTERNS) {
        const match = candidate.exec(entry.text)
        if (!match) continue
        pattern = candidate
        matchedText = match[0]
        matchedIndex = match.index
        break
      }
      if (!pattern) continue
      // A match wholly inside one string is prose: a roadmap archive note, a
      // detector's own evidence text, or any quoted option name. The exception
      // is a quoted connection string (`postgres://…?sslmode=disable`), which
      // is a real configuration value. A JSON key/value
      // (`"rejectUnauthorized": false`) leaves the string before the value, and
      // an unquoted env `sslmode=disable` is never inside one.
      if (
        insideQuotes(entry.text, matchedIndex) &&
        insideQuotes(entry.text, matchedIndex + matchedText.length - 1) &&
        !isQuotedConnectionString(entry.text, matchedIndex, matchedText)
      ) {
        continue
      }
      fileExamined = true
      findings.push(
        legalFinding({
          ruleId: LEGAL_RULE_IDS.tlsDisabled,
          path,
          line: entry.line,
          symbol: "tls-disabled",
          severity: "error",
          confidence: "hypothesis",
          detail: excerpt(entry.text),
          evidence: [`matched ${pattern.source}`],
          message: "a transport option disables TLS or certificate verification; confirm whether the path can carry personal data",
        }),
      )
    }
    if (fileExamined) examined++
  }
  return { findings, files: examined }
}
