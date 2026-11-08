/**
 * Compose image-pinning detector.
 *
 * Dockerfile build/runtime checks (base image tag, root user, secrets,
 * healthcheck, `.dockerignore`) now live in the conformance-gated
 * `audit/infra` docker adapter. This detector keeps the one Compose defect the
 * devops adapter does not own: an unpinned service image.
 */

import type { AuditFinding } from "../../../finding"
import { emit, matches, type ScanContext } from "./shared"

function imageTag(reference: string): string | undefined {
  const withoutDigest = reference.split("@")[0]
  const last = withoutDigest.split("/").pop() ?? ""
  const colon = last.lastIndexOf(":")
  return colon === -1 ? undefined : last.slice(colon + 1)
}

function imagePinned(reference: string): boolean {
  if (reference.includes("@sha256:")) return true
  const tag = imageTag(reference)
  return tag !== undefined && tag !== "latest"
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
  return findings
}
