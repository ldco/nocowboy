/**
 * Egress policy for audit context.
 *
 * The audit prompt contains real source, repro output and finding evidence.
 * Sending it to a provider is a data-transfer decision, so it is explicit:
 *
 *   - a project in the 152-ФЗ regime may only use providers it lists as
 *     domestic (and their vendors, when an aggregator resells them); every
 *     other provider is foreign egress and is refused;
 *   - an allowlist may narrow the providers usable by any regime;
 *   - a model that may train on prompts is refused when the user asked to hide
 *     such models;
 *   - redaction runs before the payload leaves the process, always in the
 *     152-ФЗ regime. A denial is an `unchecked` domain, never a clean one.
 */

import type { ModelCapability } from "./capability"

export interface AuditEgressSettings {
  /** Data-regime the project is audited under. */
  regime?: "default" | "152-fz"
  /** When non-empty, only these providers/vendors may receive audit context. */
  allow_providers?: string[]
  /** Providers/vendors that may never receive audit context. */
  deny_providers?: string[]
  /** Providers/vendors treated as domestic under the 152-ФЗ regime. */
  domestic_providers?: string[]
  /** Redact secrets before sending (forced on under the 152-ФЗ regime). */
  redact?: boolean
}

/** The identity a provider check needs; `provider/model` is not enough under an aggregator. */
export interface EgressTarget {
  provider: string
  model: string
  /** Aggregator-aware vendor (see `modelVendor`). */
  vendor: string
}

export type EgressDecision = { ok: true } | { ok: false; reason: string }

export interface EgressPolicy {
  regime: "default" | "152-fz"
  allow: readonly string[]
  deny: readonly string[]
  domestic: readonly string[]
  /** True when prompts must be redacted before sending. */
  redact: boolean
  /** True when a model that may train on prompts must never receive audit context. */
  denyPromptTraining: boolean
  /** One-line rule description for the report. */
  describe: string
  check(target: EgressTarget, capability?: ModelCapability): EgressDecision
}

function normalize(list: readonly string[] | undefined): string[] {
  return [...new Set((list ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean))].sort()
}

/** Identities a provider/vendor list can name. */
function identities(target: EgressTarget): string[] {
  return [...new Set([target.provider, target.vendor, target.model].map((item) => item.trim().toLowerCase()).filter(Boolean))]
}

function matches(list: readonly string[], target: EgressTarget): boolean {
  const ids = identities(target)
  return list.some((entry) => ids.includes(entry))
}

/** Resolve the egress rule. Pure; the 152-ФЗ regime forces redaction. */
export function resolveEgress(
  settings: AuditEgressSettings | undefined,
  options: { denyPromptTraining?: boolean } = {},
): EgressPolicy {
  const regime = settings?.regime === "152-fz" ? "152-fz" : "default"
  const allow = normalize(settings?.allow_providers)
  const deny = normalize(settings?.deny_providers)
  const domestic = normalize(settings?.domestic_providers)
  const redact = regime === "152-fz" ? true : settings?.redact !== false
  return {
    regime,
    allow,
    deny,
    domestic,
    redact,
    denyPromptTraining: options.denyPromptTraining === true,
    describe:
      regime === "152-fz"
        ? `152-ФЗ: foreign egress forbidden${domestic.length > 0 ? ` (domestic: ${domestic.join(", ")})` : " (no domestic provider configured)"}${allow.length > 0 ? `; allowlist: ${allow.join(", ")}` : ""}${options.denyPromptTraining ? "; prompt-training models denied" : ""}`
        : `default: any provider${allow.length > 0 ? ` in the allowlist (${allow.join(", ")})` : ""}${deny.length > 0 ? `; denied: ${deny.join(", ")}` : ""}${options.denyPromptTraining ? "; prompt-training models denied" : ""}`,
    check(target, capability) {
      if (matches(deny, target)) return { ok: false, reason: `egress-denied: ${target.provider}/${target.model} is on the deny list` }
      if (allow.length > 0 && !matches(allow, target)) {
        return { ok: false, reason: `egress-denied: ${target.provider}/${target.model} is not on the audit allowlist` }
      }
      if (regime === "152-fz" && !matches(domestic, target)) {
        return {
          ok: false,
          reason: `egress-denied: foreign provider ${target.provider}/${target.model} is forbidden in the 152-ФЗ regime; list it under audit.egress.domestic_providers to allow it`,
        }
      }
      if (options.denyPromptTraining === true && capability?.mayTrainOnPrompts) {
        return { ok: false, reason: `egress-denied: ${target.provider}/${target.model} may train on prompts` }
      }
      return { ok: true }
    },
  }
}

/**
 * Name segments that make a variable a secret by construction. Matching whole
 * segments (not substrings) keeps `TOKENIZERS_PARALLELISM` and `KEYBOARD_LAYOUT`
 * out: redacting their values would replace every `false` or `us` in a prompt.
 */
const SECRET_SEGMENTS = new Set(["key", "apikey", "token", "secret", "password", "passwd", "pwd", "credential", "credentials", "pat"])

function secretName(name: string): boolean {
  return name
    .split(/[^A-Za-z]+/)
    .filter(Boolean)
    .some((segment) => SECRET_SEGMENTS.has(segment.toLowerCase()))
}

/**
 * Literal secret values present in an environment.
 *
 * A value must come from a secret-named variable and be at least 8 characters:
 * a shorter literal is indistinguishable from an ordinary word, and replacing
 * it would corrupt the prompt instead of protecting it. Token *shapes* are
 * redacted by the pattern matcher regardless of the variable name.
 */
export function secretValuesFromEnv(env: Record<string, string | undefined>): string[] {
  const values: string[] = []
  for (const [name, value] of Object.entries(env)) {
    if (typeof value !== "string" || !secretName(name)) continue
    const trimmed = value.trim()
    if (trimmed.length >= 8) values.push(trimmed)
  }
  return values.sort((left, right) => right.length - left.length || left.localeCompare(right))
}
