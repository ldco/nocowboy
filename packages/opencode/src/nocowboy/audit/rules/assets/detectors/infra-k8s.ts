/** Kubernetes and Helm workload detectors. */

import type { AuditFinding } from "../../../finding"
import { imagePinned } from "./infra-docker"
import { emit, matches, type ScanContext } from "./shared"

const IMAGE = /^\s*image\s*:\s*["']?([^"'\s#]+)/gim
const PRIVILEGED = /^\s*privileged\s*:\s*true\b/gim
const HOST_NAMESPACE = /^\s*(hostNetwork|hostPID|hostIPC)\s*:\s*true\b/gim
const WORKLOAD = /\bkind\s*:\s*(?:Pod|Deployment|StatefulSet|DaemonSet|Job|CronJob|ReplicaSet)\b/i

export function scanKubernetes(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const match of matches(context.source, IMAGE)) {
    const reference = match[1]
    if (reference.includes("$") || imagePinned(reference)) continue
    findings.push(
      emit(context, "asset/infra-kubernetes-unpinned-image", match.index, `container image ${reference} is not pinned`, [match[0].trim()], reference),
    )
  }
  for (const match of matches(context.source, PRIVILEGED)) {
    findings.push(emit(context, "asset/infra-kubernetes-privileged", match.index, "container is privileged", [match[0].trim()], "privileged"))
  }
  for (const match of matches(context.source, HOST_NAMESPACE)) {
    findings.push(
      emit(context, "asset/infra-kubernetes-host-namespace", match.index, `${match[1]} shares the host namespace`, [match[0].trim()], match[1]),
    )
  }
  const nonRoot = /runAsNonRoot\s*:\s*true/i.test(context.source) || /runAsUser\s*:\s*[1-9]\d*/i.test(context.source)
  if (WORKLOAD.test(context.source) && !nonRoot) {
    findings.push(
      emit(context, "asset/infra-kubernetes-run-as-root", 0, "workload does not require a non-root user", ["no runAsNonRoot: true and no non-zero runAsUser"], "runAsNonRoot"),
    )
  }
  return findings
}
