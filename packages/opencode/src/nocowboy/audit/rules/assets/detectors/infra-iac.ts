/**
 * Infrastructure-as-code and observability detectors.
 *
 * Terraform/Ansible plaintext-secret and systemd root/hardening checks now live
 * in the conformance-gated `audit/infra` adapters. This detector keeps the
 * defects those adapters do not own: an ingress open to the whole internet, a
 * privileged IaC operation, and an observability admin endpoint on every
 * interface.
 */

import type { AuditFinding } from "../../../finding"
import { emit, matches, type ScanContext } from "./shared"

const OPEN_INGRESS = /0\.0\.0\.0\/0/g
const PRIVILEGED = /\b(privileged\s*=\s*true|become\s*:\s*(?:true|yes))/gi

export function scanIac(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const match of matches(context.source, OPEN_INGRESS)) {
    findings.push(emit(context, "asset/infra-iac-open-ingress", match.index, "ingress is open to the whole internet", ["0.0.0.0/0"], "open-ingress"))
  }
  for (const match of matches(context.source, PRIVILEGED)) {
    findings.push(emit(context, "asset/infra-iac-privileged", match.index, `privileged operation: ${match[1]}`, [match[0]], match[1]))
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
