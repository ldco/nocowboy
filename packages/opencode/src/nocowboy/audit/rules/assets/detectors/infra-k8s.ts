/**
 * Kubernetes/Helm host-namespace detector.
 *
 * Workload image, privileged and run-as-root checks now live in the
 * conformance-gated `audit/infra` Kubernetes adapter. This detector keeps the
 * defect the devops adapter does not own: sharing the host network/PID/IPC
 * namespace.
 */

import type { AuditFinding } from "../../../finding"
import { emit, matches, type ScanContext } from "./shared"

const HOST_NAMESPACE = /^\s*(hostNetwork|hostPID|hostIPC)\s*:\s*true\b/gim

export function scanKubernetes(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const match of matches(context.source, HOST_NAMESPACE)) {
    findings.push(
      emit(context, "asset/infra-kubernetes-host-namespace", match.index, `${match[1]} shares the host namespace`, [match[0].trim()], match[1]),
    )
  }
  return findings
}
