/** Container build/runtime detectors: Dockerfile and Docker Compose. */

import type { AuditFinding } from "../../../finding"
import { emit, matches, type ScanContext } from "./shared"

const FROM = /^\s*FROM\s+(\S+)(?:\s+AS\s+(\S+))?/gim
const USER = /^\s*USER\s+(\S+)/gim

function imageTag(reference: string): string | undefined {
  const withoutDigest = reference.split("@")[0]
  const last = withoutDigest.split("/").pop() ?? ""
  const colon = last.lastIndexOf(":")
  return colon === -1 ? undefined : last.slice(colon + 1)
}

export function imagePinned(reference: string): boolean {
  if (reference.includes("@sha256:")) return true
  const tag = imageTag(reference)
  return tag !== undefined && tag !== "latest"
}

export function scanDockerfile(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  const stages = new Set<string>()
  for (const match of matches(context.source, FROM)) if (match[2]) stages.add(match[2].toLowerCase())
  for (const match of matches(context.source, FROM)) {
    const reference = match[1]
    if (reference.includes("$") || stages.has(reference.toLowerCase()) || imagePinned(reference)) continue
    findings.push(
      emit(context, "asset/infra-base-image-unpinned", match.index, `base image ${reference} is not pinned to a tag or digest`, [match[0].trim()], reference),
    )
  }
  const users = matches(context.source, USER)
  const user = users.length > 0 ? users[users.length - 1][1] : undefined
  if (user === undefined || /^(?:root|0)$/.test(user)) {
    findings.push(
      emit(context, "asset/infra-container-root", 0, "container runs as root (no non-root USER)", [user ? `USER ${user}` : "no USER instruction"], "user"),
    )
  }
  return findings
}

export function scanCompose(context: ScanContext): AuditFinding[] {
  const findings: AuditFinding[] = []
  for (const match of matches(context.source, /^\s*image\s*:\s*["']?([^"'\s#]+)/gim)) {
    const reference = match[1]
    if (reference.includes("$") || imagePinned(reference)) continue
    findings.push(
      emit(context, "asset/infra-compose-unpinned-image", match.index, `service image ${reference} is not pinned`, [match[0].trim()], reference),
    )
  }
  for (const match of matches(context.source, /^\s*privileged\s*:\s*true\b/gim)) {
    findings.push(emit(context, "asset/infra-compose-privileged", match.index, "compose service is privileged", [match[0].trim()], "privileged"))
  }
  for (const match of matches(context.source, /^\s*network_mode\s*:\s*["']?host/gim)) {
    findings.push(emit(context, "asset/infra-compose-host-network", match.index, "compose service uses the host network", [match[0].trim()], "host-network"))
  }
  for (const match of matches(context.source, /docker\.sock:/g)) {
    findings.push(emit(context, "asset/infra-compose-privileged", match.index, "compose service mounts the Docker socket", [match[0]], "docker-socket"))
  }
  return findings
}
