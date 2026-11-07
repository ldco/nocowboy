/** Infrastructure-as-code, systemd and observability detectors. */

import type { AuditFinding } from "../../../finding"
import { emit, matches, type ScanContext } from "./shared"

const OPEN_INGRESS = /0\.0\.0\.0\/0/g
const PLAINTEXT_SECRET = /\b(password|secret|token|api_key|access_key)\s*[:=]\s*["']([^"']{6,})["']/gi
const PLACEHOLDER = /^(?:null|\$\{|\{\{|<|your[-_ ]|change[-_ ]?me|example|dummy|test(?:ing)?$|placeholder|x{3,}|\*+)/i
const PRIVILEGED = /\b(privileged\s*=\s*true|become\s*:\s*(?:true|yes))/gi

export function scanIac(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const match of matches(context.source, OPEN_INGRESS)) {
    findings.push(emit(context, "asset/infra-iac-open-ingress", match.index, "ingress is open to the whole internet", ["0.0.0.0/0"], "open-ingress"))
  }
  for (const match of matches(context.source, PLAINTEXT_SECRET)) {
    const value = match[2]
    if (/[$<{]/.test(value) || PLACEHOLDER.test(value)) continue
    findings.push(
      emit(context, "asset/infra-iac-plaintext-secret", match.index, `plaintext ${match[1].toLowerCase()} in infrastructure code`, [match[0].replace(value, "***")], match[1].toLowerCase()),
    )
  }
  for (const match of matches(context.source, PRIVILEGED)) {
    findings.push(emit(context, "asset/infra-iac-privileged", match.index, `privileged operation: ${match[1]}`, [match[0]], match[1]))
  }
  return findings
}

export function scanSystemd(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  const users = matches(context.source, /^\s*User\s*=\s*(\S+)/gim)
  const user = users.length > 0 ? users[users.length - 1][1] : undefined
  if (user === undefined || /^(?:root|0)$/.test(user)) {
    findings.push(emit(context, "asset/infra-systemd-root", 0, "systemd unit runs as root", [user ? `User=${user}` : "no User="], "user"))
  }
  const hardened = /NoNewPrivileges\s*=\s*(?:true|yes)/i.test(context.source) && /ProtectSystem\s*=/i.test(context.source)
  if (!hardened) {
    findings.push(emit(context, "asset/infra-systemd-no-hardening", 0, "systemd unit lacks basic hardening", ["no NoNewPrivileges/ProtectSystem"], "hardening"))
  }
  return findings
}

export function scanObservability(context: ScanContext): AuditFinding[] {
  const exposed = /web\.listen-address\s*:\s*["']?0\.0\.0\.0|listen-address\s*:\s*["']?0\.0\.0\.0|--web\.enable-admin-api|admin_password\s*:/i.exec(context.source)
  if (!exposed) return []
  return [
    emit(context, "asset/infra-observability-exposed-admin", exposed.index, "observability endpoint is exposed without a local admin boundary", [exposed[0].trim()], "exposed-admin"),
  ]
}
