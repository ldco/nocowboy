/**
 * Import extraction for the unused-dependency check.
 *
 * Split from `unused.ts` to keep `collectImports` short; each language branch
 * is a small helper. `npmRoot` is re-exported by `unused.ts` for its existing
 * consumers.
 */

import type { SourceFile } from "./types"

export interface ImportReferences {
  npm: Set<string>
  /**
   * Bare package-like strings that appear anywhere in source, not only in an
   * import position. A package invoked as a binary, resolved dynamically or
   * named in a registry string is referenced, not unused; treating a mention
   * as use prevents a false "unused" verdict.
   */
  npmMentions: Set<string>
  pip: Set<string>
  go: Set<string>
  cargo: Set<string>
  gem: Set<string>
}

/** Module root of an npm specifier: `@scope/name/sub` -> `@scope/name`. */
export function npmRoot(specifier: string): string | undefined {
  const value = specifier.trim()
  if (value === "" || value.startsWith(".") || value.startsWith("/") || value.startsWith("node:")) return undefined
  const parts = value.split("/")
  if (value.startsWith("@")) return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : undefined
  return parts[0]
}

const JS_EXTENSIONS = new Set(["ts", "tsx", "js", "jsx", "mjs", "cjs"])

function basename(path: string): string {
  return path.split("/").pop() ?? path
}

function extension(path: string): string {
  const base = basename(path)
  const dot = base.lastIndexOf(".")
  return dot < 0 ? "" : base.slice(dot + 1).toLowerCase()
}

function addPythonRoots(specifier: string, into: Set<string>): void {
  const roots = specifier.split(".")
  if (roots[0]) into.add(roots[0].toLowerCase())
}

function collectMentions(text: string, refs: ImportReferences): void {
  const quoted = /["']([^"'\n]+)["']/g
  let mention = quoted.exec(text)
  while (mention) {
    const root = npmRoot(mention[1])
    if (root) refs.npmMentions.add(root)
    mention = quoted.exec(text)
  }
}

function collectJsImports(text: string, refs: ImportReferences): void {
  const pattern = /(?:from\s*|require\s*\(\s*|import\s*\(\s*)["']([^"']+)["']/g
  let match = pattern.exec(text)
  while (match) {
    const root = npmRoot(match[1])
    if (root) refs.npm.add(root)
    match = pattern.exec(text)
  }
}

function collectPythonImports(text: string, refs: ImportReferences): void {
  for (const line of text.split(/\r?\n/)) {
    const from = /^\s*from\s+([A-Za-z_][\w.]*)\s+import\b/.exec(line)
    if (from) addPythonRoots(from[1], refs.pip)
    const plain = /^\s*import\s+(.+)$/.exec(line)
    if (!plain) continue
    for (const part of plain[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0]
      if (/^[A-Za-z_][\w.]*$/.test(name)) addPythonRoots(name, refs.pip)
    }
  }
}

function collectGoImports(text: string, refs: ImportReferences): void {
  let inBlock = false
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (/^import\s*\($/.test(trimmed)) {
      inBlock = true
      continue
    }
    if (inBlock && trimmed === ")") {
      inBlock = false
      continue
    }
    const single = /^import\s+(?:[._A-Za-z0-9]+\s+)?"([^"]+)"/.exec(trimmed)
    if (single) {
      refs.go.add(single[1])
      continue
    }
    if (inBlock) {
      const block = /^(?:[._A-Za-z0-9]+\s+)?"([^"]+)"/.exec(trimmed)
      if (block) refs.go.add(block[1])
    }
  }
}

function collectRustImports(text: string, refs: ImportReferences): void {
  for (const line of text.split(/\r?\n/)) {
    const use = /^\s*(?:pub\s+(?:\([^)]*\)\s*)?)?use\s+([A-Za-z_][\w]*)/.exec(line)
    if (use) refs.cargo.add(use[1].replace(/_/g, "-"))
    const external = /^\s*extern\s+crate\s+([A-Za-z_][\w]*)/.exec(line)
    if (external) refs.cargo.add(external[1].replace(/_/g, "-"))
  }
}

function collectRubyImports(text: string, refs: ImportReferences): void {
  const pattern = /require\s*(?:\(?\s*)?["']([^"']+)["']/g
  let match = pattern.exec(text)
  while (match) {
    refs.gem.add(match[1].split("/")[0])
    match = pattern.exec(text)
  }
}

export function collectImports(files: readonly SourceFile[]): ImportReferences {
  const refs: ImportReferences = {
    npm: new Set(),
    npmMentions: new Set(),
    pip: new Set(),
    go: new Set(),
    cargo: new Set(),
    gem: new Set(),
  }
  for (const file of files) {
    const ext = extension(file.path)
    const text = file.content
    collectMentions(text, refs)
    if (JS_EXTENSIONS.has(ext)) collectJsImports(text, refs)
    else if (ext === "py") collectPythonImports(text, refs)
    else if (ext === "go") collectGoImports(text, refs)
    else if (ext === "rs") collectRustImports(text, refs)
    else if (ext === "rb") collectRubyImports(text, refs)
  }
  return refs
}
