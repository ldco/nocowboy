import type { SemanticSettings, SemanticTransport } from "@/nocowboy/audit/semantic/live"
import type { AuditPolicy } from "@/nocowboy/audit/policy/types"

/** Output sink, injectable so tests exercise the same code the CLI runs. */
export interface AuditIO {
  out: (text: string) => void
  err: (text: string) => void
}

export interface QualityGateArgs {
  root?: string
  json?: boolean
  /** Block below target or on a regression. Defaults to true; `--no-gate` only informs. */
  gate?: boolean
  /** Threshold overrides JSON; defaults to `.nocowboy/audit-quality.json` when present. */
  targets?: string
  /** Trend artifact path; defaults to `scripts/audit-quality-baseline.json`. */
  baseline?: string
}

export interface ReleaseReportArgs {
  root?: string
  version?: string
  date?: string
  baselineRef?: string
  /** Independent verifier attestations JSON file. */
  attestations?: string
  /** 152-FZ legal attestations JSON file (witness/date/reference per control). */
  legalAttestations?: string
  /** UI/UX manual-control attestations JSON file (witness/date/reference per control). */
  uiAttestations?: string
  /** Fail when a confirmed finding has no recorded verdict. */
  requireVerdicts?: boolean
  /** Artifact path; defaults to docs/releases/<version>-audit.md. */
  output?: string
  /** Print the JSON data instead of writing the markdown artifact. */
  json?: boolean
}

export interface ProjectReportArgs {
  root?: string
  date?: string
  output?: string
  /** Run the agent pass. Off by default: the scan-only run is deterministic. */
  audit?: boolean
  baselineRef?: string
  attestations?: string
  legalAttestations?: string
  uiAttestations?: string
  puppetmaster?: boolean
  nativeGates?: boolean
}

/** Injectable seams for the live semantic pass (tests and embedding). */
export interface FullDeps {
  /** Fake or pre-built transport; production builds the live one from config. */
  semanticTransport?: SemanticTransport
  /** Pre-resolved `audit.semantic`; skips the config load. */
  semanticSettings?: SemanticSettings
  /** Project config loader; defaults to the real config stack. */
  loadSemanticSettings?: (directory: string) => Promise<SemanticSettings | undefined>
  /** Pre-resolved audit model policy; skips the config + catalog load. */
  policy?: AuditPolicy
}
