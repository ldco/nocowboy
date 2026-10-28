import { readdir } from "node:fs/promises"
import path from "node:path"

/**
 * Project vocabulary for the speech-to-text hint.
 *
 * Names people actually say out loud in this repo (files, directories,
 * camelCase symbols) are the cheapest way to make "parser dot tee ess" land as
 * `parser.ts`. The scan is bounded so a request never walks node_modules.
 */

const IGNORED = new Set([
  ".git",
  ".hg",
  ".svn",
  ".nocowboy",
  ".opencode",
  ".cache",
  ".next",
  ".nuxt",
  ".output",
  ".turbo",
  ".venv",
  ".yarn",
  "node_modules",
  "vendor",
  "dist",
  "build",
  "target",
  "coverage",
  "out",
])

export const VOCABULARY_LIMIT = 160
const MAX_FILES = 300
const MAX_DEPTH = 3
const MAX_WORD = 48
const MIN_WORD = 3
const MAX_HINT = 1200

const cache = new Map<string, { at: number; hint: string | undefined }>()
const CACHE_TTL_MS = 60_000

/**
 * Split snake_case and camelCase while keeping acronym runs intact:
 * `build_vocabulary` → build, vocabulary; `SSEParser` → SSE, Parser;
 * `HTTPServer` → HTTP, Server. Short all-caps identifiers ("ID", "SSE")
 * survive because people say them as words.
 */
export function wordsFromName(name: string): string[] {
  const base = name.replace(/\.[^.]*$/, "")
  const words: string[] = []
  for (const part of base.split(/[^A-Za-z0-9_$]+/)) {
    for (const piece of part.split("_")) {
      words.push(...(piece.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g) ?? []))
    }
  }
  return words.filter(
    (word) => word.length <= MAX_WORD && (word.length >= MIN_WORD || (word.length >= 2 && word === word.toUpperCase())),
  )
}

export function hintFromNames(names: Iterable<string>): string | undefined {
  const words = new Set<string>()
  for (const name of names) {
    for (const word of wordsFromName(name)) {
      words.add(word)
      if (words.size >= VOCABULARY_LIMIT) break
    }
    if (words.size >= VOCABULARY_LIMIT) break
  }
  if (words.size === 0) return undefined
  return [...words].join(", ").slice(0, MAX_HINT)
}

export async function buildVocabulary(directory: string, now = Date.now()): Promise<string | undefined> {
  const cached = cache.get(directory)
  if (cached && now - cached.at < CACHE_TTL_MS) return cached.hint

  const names: string[] = []
  const queue: Array<{ dir: string; depth: number }> = [{ dir: directory, depth: 0 }]
  while (queue.length > 0 && names.length < MAX_FILES) {
    const current = queue.shift()!
    let entries
    try {
      entries = await readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") && entry.name !== ".") continue
      if (IGNORED.has(entry.name)) continue
      if (entry.isDirectory()) {
        names.push(entry.name)
        if (current.depth + 1 < MAX_DEPTH) queue.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 })
        continue
      }
      if (!entry.isFile()) continue
      names.push(entry.name)
      if (names.length >= MAX_FILES) break
    }
  }

  const hint = hintFromNames(names)
  cache.set(directory, { at: now, hint })
  return hint
}

export function clearVocabularyCache() {
  cache.clear()
}
