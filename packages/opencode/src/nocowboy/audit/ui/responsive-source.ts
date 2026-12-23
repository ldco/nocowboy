/**
 * File-kind selectors and viewport lookup for the responsive checks.
 *
 * Pure: no filesystem, no engine.
 */

import {
  findTags,
  isDocumentPath,
  isManifestPath,
  isStylePath,
  lineOf,
  masked,
  parseAttributes,
  type UiFile,
} from "./text"

export function documents(files: readonly UiFile[]): UiFile[] {
  return masked(files.filter((file) => isDocumentPath(file.path)))
}

export function styles(files: readonly UiFile[]): UiFile[] {
  return masked(files.filter((file) => isStylePath(file.path)))
}

export function manifests(files: readonly UiFile[]): UiFile[] {
  return files.filter((file) => isManifestPath(file.path))
}

interface ViewportMeta {
  content: string | undefined
  /** Line of the `content` declaration: that is where the offender sits. */
  contentLine: number
}

export function viewportMeta(file: UiFile): ViewportMeta | undefined {
  for (const tag of findTags(file.source, new Set(["meta"]))) {
    const attrs = parseAttributes(tag.text).attrs
    if (attrs.get("name")?.trim().toLowerCase() !== "viewport") continue
    const declaration = /\bcontent\s*=/i.exec(tag.text)
    return {
      content: attrs.get("content"),
      contentLine: declaration ? lineOf(file.source, tag.index + declaration.index) : tag.line,
    }
  }
  return undefined
}
