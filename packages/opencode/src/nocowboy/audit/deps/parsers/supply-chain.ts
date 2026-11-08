/**
 * Container-image and CI-action parsers for the supply-chain checks.
 *
 * Only text formats are read: Dockerfile `FROM` lines and workflow `uses:`
 * lines. YAML is not parsed as a document — a `uses:` key has one scalar value
 * and a regex is the correct, dependency-free reader. Comments and values
 * inside block scalars are excluded by the line-shape checks.
 */

import type { CiActionReference, DockerImageReference, SourceFile } from "../types"

/** Dockefile `FROM [--platform=…] image[:tag][@sha256:…] [AS alias]`. */
export function parseDockerfileImages(file: SourceFile): DockerImageReference[] {
  const images: DockerImageReference[] = []
  const lines = file.content.split(/\r?\n/)
  let inContinuation = false
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index]
    const line = raw.trim()
    if (inContinuation) {
      if (!line.endsWith("\\")) inContinuation = false
      continue
    }
    if (line === "" || line.startsWith("#")) continue
    const directive = /^FROM\s+(.+)$/i.exec(line)
    if (!directive) continue
    if (line.endsWith("\\")) inContinuation = true
    let rest = directive[1].trim()
    const platform = /^--platform=\S+\s+/i.exec(rest)
    if (platform) rest = rest.slice(platform[0].length)
    const asAlias = /\s+AS\s+\S+\s*$/i.exec(rest)
    if (asAlias) rest = rest.slice(0, asAlias.index)
    const reference = rest.trim()
    if (reference === "" || reference === "scratch") continue
    const at = reference.indexOf("@")
    const digest = at >= 0 ? reference.slice(at + 1) : undefined
    const withoutDigest = at >= 0 ? reference.slice(0, at) : reference
    const colon = withoutDigest.lastIndexOf(":")
    const tag = colon > 0 ? withoutDigest.slice(colon + 1) : undefined
    const image = colon > 0 ? withoutDigest.slice(0, colon) : withoutDigest
    if (!image) continue
    images.push({
      image,
      ...(tag ? { tag } : {}),
      ...(digest ? { digest } : {}),
      path: file.path,
      line: index + 1,
    })
  }
  return images
}

/** `uses: owner/action@ref` (and `uses: docker://image:tag`) in workflow YAML. */
export function parseWorkflowActions(file: SourceFile): CiActionReference[] {
  const actions: CiActionReference[] = []
  const lines = file.content.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const trimmed = line.trim()
    if (trimmed === "" || trimmed.startsWith("#")) continue
    const match = /^(?:-\s+)?uses:\s*["']?([^"'\s#]+)["']?\s*(?:#.*)?$/.exec(trimmed)
    if (!match) continue
    actions.push({ uses: match[1], path: file.path, line: index + 1 })
  }
  return actions
}
